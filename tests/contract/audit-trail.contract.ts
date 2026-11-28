import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AuditTrail } from "../../shared/audit/index.js";
import { runInContext } from "../../shared/context/index.js";

type Factory = () => AuditTrail | Promise<AuditTrail>;
const uniq = () => randomUUID().slice(0, 8);
const at = (minutes: number) => new Date(Date.UTC(2026, 2, 1, 8, minutes));

/** The AuditTrail contract (ADR 0008). Every adapter must pass this exact suite. */
export function auditTrailContract(name: string, factory: Factory, opts: { skip?: boolean } = {}) {
  const suite = opts.skip ? describe.skip : describe;

  suite(`AuditTrail contract: ${name}`, () => {
    it("records an entry and reads back every field", async () => {
      const trail = await factory();
      const entity = `thing.${uniq()}`;
      const actorId = randomUUID();
      await trail.record({
        actorId,
        correlationId: "req-12345678",
        action: "PATCH /things/:id",
        entity,
        entityId: "T-1",
        before: { name: "old", tags: ["a"] },
        after: { name: "new", tags: ["a", "b"] },
        details: { status: 200, params: { id: "T-1" } },
        occurredAt: at(3),
      });
      const { items, nextBefore } = await trail.list({ entity, limit: 10 });
      expect(nextBefore).toBeNull();
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        actorId,
        correlationId: "req-12345678",
        action: "PATCH /things/:id",
        entity,
        entityId: "T-1",
        before: { name: "old", tags: ["a"] },
        after: { name: "new", tags: ["a", "b"] },
        details: { status: 200, params: { id: "T-1" } },
        occurredAt: at(3),
      });
      expect(/^\d+$/.test(items[0]?.id ?? "")).toBe(true);
    });

    it("stores nothing for the parts it was not given", async () => {
      const trail = await factory();
      const entity = `thing.${uniq()}`;
      await trail.record({ actorId: null, action: "POST /things", entity, correlationId: null });
      const [entry] = (await trail.list({ entity, limit: 10 })).items;
      expect(entry).toMatchObject({
        actorId: null,
        entityId: null,
        before: null,
        after: null,
        details: null,
        correlationId: null,
      });
    });

    it("takes the actor and request id from the current request when not told", async () => {
      const trail = await factory();
      const entity = `thing.${uniq()}`;
      const actorId = randomUUID();
      await runInContext({ actorId, correlationId: "req-from-context" }, () =>
        trail.record({ action: "POST /things", entity }),
      );
      await runInContext(
        { actorId, correlationId: "req-from-context" },
        () => trail.record({ action: "POST /things", entity, actorId: null }), // explicit "nobody" wins
      );
      const items = (await trail.list({ entity, limit: 10 })).items;
      expect(items.map((e) => e.actorId)).toEqual([null, actorId]); // newest first
      expect(items.map((e) => e.correlationId)).toEqual(["req-from-context", "req-from-context"]);
    });

    it("lists newest first and filters by actor, entity, entity id, action and time", async () => {
      const trail = await factory();
      const [entity, other] = [`thing.${uniq()}`, `thing.${uniq()}`];
      const [ann, bob] = [randomUUID(), randomUUID()];
      const rec = (actorId: string, e: string, entityId: string, action: string, minutes: number) =>
        trail.record({
          actorId,
          entity: e,
          entityId,
          action,
          correlationId: null,
          occurredAt: at(minutes),
        });
      await rec(ann, entity, "1", "POST /x", 1);
      await rec(bob, entity, "2", "PATCH /x/:id", 2);
      await rec(ann, entity, "2", "PATCH /x/:id", 3);
      await rec(ann, other, "9", "POST /y", 4);

      const ids = async (f: Parameters<AuditTrail["list"]>[0]) =>
        (await trail.list(f)).items.map((e) => `${e.entityId}@${e.occurredAt.getUTCMinutes()}`);
      expect(await ids({ entity, limit: 10 })).toEqual(["2@3", "2@2", "1@1"]);
      expect(await ids({ entity, actorId: ann, limit: 10 })).toEqual(["2@3", "1@1"]);
      expect(await ids({ entity, entityId: "2", limit: 10 })).toEqual(["2@3", "2@2"]);
      expect(await ids({ entity, action: "POST /x", limit: 10 })).toEqual(["1@1"]);
      expect(await ids({ entity, since: at(2), limit: 10 })).toEqual(["2@3", "2@2"]);
      expect(await ids({ entity: other, limit: 10 })).toEqual(["9@4"]);
      expect(await ids({ entity: `thing.${uniq()}`, limit: 10 })).toEqual([]);
    });

    it("pages through the entries with a cursor, without gaps or repeats", async () => {
      const trail = await factory();
      const entity = `thing.${uniq()}`;
      for (let i = 1; i <= 5; i++) {
        await trail.record({
          actorId: null,
          entity,
          entityId: String(i),
          action: "POST /x",
          correlationId: null,
        });
      }
      const seen: string[] = [];
      let before: string | undefined;
      let pages = 0;
      for (;;) {
        const page = await trail.list({ entity, limit: 2, ...(before ? { before } : {}) });
        seen.push(...page.items.map((e) => e.entityId ?? ""));
        pages++;
        if (page.nextBefore === null) break;
        before = page.nextBefore;
      }
      expect(seen).toEqual(["5", "4", "3", "2", "1"]);
      expect(pages).toBe(3);
    });

    it("has no way to change or remove an entry", async () => {
      const trail = await factory();
      expect(
        Object.keys(Object.getPrototypeOf(trail)).filter((k) =>
          /update|delete|remove|clear/i.test(k),
        ),
      ).toEqual([]);
      expect(typeof (trail as unknown as Record<string, unknown>).update).toBe("undefined");
    });
  });
}
