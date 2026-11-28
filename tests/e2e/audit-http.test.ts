import express, { Router } from "express";
import { afterAll, describe, expect, it } from "vitest";
import { accessRules } from "../../apps/api/src/access-rules.js";
import { auditMutations } from "../../apps/api/src/audit.js";
import { auditRoutes } from "../../apps/api/src/audit-routes.js";
import { errorHandler } from "../../apps/api/src/http.js";
import { assignRequestId, enterContext } from "../../apps/api/src/request-context.js";
import { protect } from "../../apps/api/src/security.js";
import { InMemoryAuditTrail } from "../../shared/audit/index.js";
import { currentActor, currentCorrelationId } from "../../shared/context/index.js";
import { createIdentityModule, ScryptPasswordHasher } from "../../modules/identity/index.js";
import { closeServers, serve } from "../helpers/serve.js";

afterAll(closeServers);

type ApiBody = Record<string, unknown> & {
  items?: unknown[];
  nextBefore?: string | null;
};

const WH = "11111111-1111-4111-8111-111111111111";
const PASSWORD = "a long enough passphrase";

/** The real middleware in the real order, with a stand-in handler where inventory would be. */
async function start() {
  const trail = new InMemoryAuditTrail();
  const identity = createIdentityModule({
    hasher: new ScryptPasswordHasher({ N: 2 ** 10, r: 8, p: 1 }),
    warehouses: { exists: async () => true },
  });
  const inventory = Router();
  inventory.post("/warehouses/:warehouseId/adjustments", (_req, res) =>
    res.status(201).json({ actor: currentActor(), correlationId: currentCorrelationId() }),
  );
  const app = express();
  app.use(assignRequestId);
  app.use(protect({ rules: accessRules, authenticate: identity.authenticate }));
  app.use(express.json());
  app.use(enterContext);
  app.use(auditMutations(trail));
  app.use("/inventory", inventory);
  app.use("/identity", identity.router);
  app.use("/audit", auditRoutes(trail));
  app.use(errorHandler);
  return { base: await serve(app), identity, trail };
}
type World = Awaited<ReturnType<typeof start>>;

async function member(w: World, username: string, roles: string[]) {
  const created = await w.identity.users.create({
    username,
    displayName: username,
    password: PASSWORD,
  });
  if (!created.ok) throw created.error;
  for (const role of roles) await w.identity.access.assignRole(created.value.id, role);
  const login = await w.identity.auth.login({ username, password: PASSWORD });
  if (!login.ok) throw login.error;
  return { id: created.value.id, token: login.value.token };
}

async function call(
  w: World,
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const res = await fetch(`${w.base}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    body: text ? (JSON.parse(text) as ApiBody) : null,
  };
}

/** Entries are written just after the response, so wait for them instead of racing. */
async function entries(w: World, expected: number, filter: Record<string, string> = {}) {
  for (let i = 0; i < 50; i++) {
    const { items } = await w.trail.list({ limit: 100, ...filter });
    if (items.length >= expected) return items;
    await new Promise((r) => setTimeout(r, 20));
  }
  return (await w.trail.list({ limit: 100, ...filter })).items;
}
const settle = () => new Promise((r) => setTimeout(r, 120));

describe("request id and actor", () => {
  it("gives every response a request id, keeping a sensible one the caller sent", async () => {
    const w = await start();
    const generated = await call(w, "GET", "/identity/me");
    expect(generated.status).toBe(401); // even a refusal carries an id
    expect((generated.headers.get("x-request-id") ?? "").length).toBeGreaterThanOrEqual(8);
    expect(
      (
        await call(w, "GET", "/identity/me", undefined, undefined, {
          "x-request-id": "proxy-id-12345",
        })
      ).headers.get("x-request-id"),
    ).toBe("proxy-id-12345");
    const silly = await call(w, "GET", "/identity/me", undefined, undefined, {
      "x-request-id": "no spaces allowed!",
    });
    expect(silly.headers.get("x-request-id")).not.toBe("no spaces allowed!");
  });

  it("lets code below the middleware see who is acting, after the body has been parsed", async () => {
    const w = await start();
    const admin = await member(w, "ada.admin", ["ADMIN"]);
    const res = await call(w, "POST", `/inventory/warehouses/${WH}/adjustments`, admin.token, {
      sku: "S",
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ actor: admin.id, correlationId: res.headers.get("x-request-id") });
  });
});

describe("the audit trail", () => {
  it("records a successful change: who, what, where and under which request", async () => {
    const w = await start();
    const admin = await member(w, "ada.admin", ["ADMIN"]);
    const res = await call(w, "POST", `/inventory/warehouses/${WH}/adjustments`, admin.token, {
      sku: "S",
    });
    const [entry] = await entries(w, 1, { entity: "adjustments" });
    expect(entry).toMatchObject({
      actorId: admin.id,
      action: "POST /inventory/warehouses/:warehouseId/adjustments",
      entity: "adjustments",
      entityId: null,
      correlationId: res.headers.get("x-request-id"),
      details: { status: 201, params: { warehouseId: WH } },
    });
  });

  it("names the thing that was changed when the route ends in an id", async () => {
    const w = await start();
    const admin = await member(w, "ada.admin", ["ADMIN"]);
    const clerk = await member(w, "pat.clerk", []);
    expect(
      (await call(w, "PUT", `/identity/users/${clerk.id}/roles/PICKER`, admin.token)).status,
    ).toBe(204);
    const [entry] = await entries(w, 1, { entity: "roles" });
    expect(entry).toMatchObject({
      actorId: admin.id,
      action: "PUT /identity/users/:id/roles/:role",
      entity: "roles",
      entityId: "PICKER",
      details: { params: { id: clerk.id, role: "PICKER" } },
    });
  });

  it("does not record reads, refusals, failures or logins", async () => {
    const w = await start();
    const admin = await member(w, "ada.admin", ["ADMIN"]);
    const picker = await member(w, "pat.picker", ["PICKER"]);
    const before = (await w.trail.list({ limit: 100 })).items.length;

    expect((await call(w, "GET", "/identity/users", admin.token)).status).toBe(200); // a read
    expect(
      (await call(w, "POST", `/inventory/warehouses/${WH}/adjustments`, picker.token, {})).status,
    ).toBe(403); // refused
    expect((await call(w, "POST", "/identity/users", admin.token, {})).status).toBe(400); // invalid
    expect(
      (
        await call(w, "POST", "/identity/login", undefined, {
          username: "ada.admin",
          password: PASSWORD,
        })
      ).status,
    ).toBe(200); // login
    expect(
      (
        await call(w, "POST", "/identity/login", undefined, {
          username: "ada.admin",
          password: "wrong password",
        })
      ).status,
    ).toBe(401);
    await settle();
    expect((await w.trail.list({ limit: 100 })).items).toHaveLength(before);
  });

  it("never stores what was sent, so a password cannot end up in it", async () => {
    const w = await start();
    const admin = await member(w, "ada.admin", ["ADMIN"]);
    const secret = "my very secret passphrase";
    expect(
      (
        await call(w, "POST", "/identity/users", admin.token, {
          username: "new.person",
          displayName: "N",
          password: secret,
        })
      ).status,
    ).toBe(201);
    const items = await entries(w, 1, { entity: "users" });
    expect(items).toHaveLength(1);
    expect(JSON.stringify(items)).not.toContain(secret);
    expect(JSON.stringify(items)).not.toContain("new.person");
  });
});

describe("reading the audit trail", () => {
  it("is for administrators only", async () => {
    const w = await start();
    const admin = await member(w, "ada.admin", ["ADMIN"]);
    const manager = await member(w, "max.manager", ["WAREHOUSE_MANAGER"]);
    expect((await call(w, "GET", "/audit/entries")).status).toBe(401);
    expect((await call(w, "GET", "/audit/entries", manager.token)).status).toBe(403);
    expect((await call(w, "GET", "/audit/entries", admin.token)).status).toBe(200);
  });

  it("filters and pages, newest first, and refuses bad queries", async () => {
    const w = await start();
    const admin = await member(w, "ada.admin", ["ADMIN"]);
    for (let i = 0; i < 3; i++)
      await call(w, "POST", `/inventory/warehouses/${WH}/adjustments`, admin.token, {});
    await entries(w, 3, { entity: "adjustments" });

    const first = await call(
      w,
      "GET",
      `/audit/entries?actorId=${admin.id}&entity=adjustments&limit=2`,
      admin.token,
    );
    expect(first.status).toBe(200);
    expect(first.body?.items).toHaveLength(2);
    expect(first.body?.nextBefore).not.toBeNull();
    const second = await call(
      w,
      "GET",
      `/audit/entries?entity=adjustments&limit=2&before=${first.body?.nextBefore}`,
      admin.token,
    );
    expect(second.body?.items).toHaveLength(1);
    expect(second.body?.nextBefore).toBeNull();

    expect((await call(w, "GET", "/audit/entries?limit=0", admin.token)).status).toBe(400);
    expect((await call(w, "GET", "/audit/entries?actorId=nope", admin.token)).status).toBe(400);
    expect((await call(w, "GET", "/audit/entries?surprise=1", admin.token)).status).toBe(400);
    expect((await call(w, "POST", "/audit/entries", admin.token, {})).status).toBe(404); // read-only: no rule, no route
  });
});
