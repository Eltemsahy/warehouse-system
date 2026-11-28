import { describe, expect, it } from "vitest";
import {
  asActor,
  currentActor,
  currentCorrelationId,
  runInContext,
  type RequestContext,
} from "../../shared/context/index.js";

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("request context", () => {
  it("is empty outside a request", () => {
    expect(currentActor()).toBeNull();
    expect(currentCorrelationId()).toBeNull();
  });

  it("carries the actor and the request id through awaits and timers", async () => {
    await runInContext({ actorId: "user-1", correlationId: "req-1" }, async () => {
      expect(currentActor()).toBe("user-1");
      await Promise.resolve();
      await pause(5);
      await Promise.all([pause(1), pause(2)]);
      expect(currentActor()).toBe("user-1");
      expect(currentCorrelationId()).toBe("req-1");
    });
  });

  it("keeps concurrent requests apart", async () => {
    const seen: string[] = [];
    const run = (actorId: string, delay: number) =>
      runInContext({ actorId, correlationId: `req-${actorId}` }, async () => {
        await pause(delay);
        seen.push(`${actorId}:${currentActor()}:${currentCorrelationId()}`);
      });
    await Promise.all([run("a", 15), run("b", 1), run("c", 8)]);
    expect([...seen].sort()).toEqual(["a:a:req-a", "b:b:req-b", "c:c:req-c"]);
  });

  it("does not leak out once the run is over", async () => {
    await runInContext({ actorId: "user-1", correlationId: "req-1" }, async () => {
      await pause(1);
    });
    expect(currentActor()).toBeNull();
  });

  it("can say that nobody is acting", async () => {
    await runInContext({ actorId: null, correlationId: "req-1" }, async () => {
      expect(currentActor()).toBeNull();
      expect(currentCorrelationId()).toBe("req-1");
    });
  });

  it("works on a copy, so changing the original afterwards changes nothing", async () => {
    const context: RequestContext = { actorId: "user-1", correlationId: "req-1" };
    await runInContext(context, async () => {
      context.actorId = "someone-else";
      await pause(1);
      expect(currentActor()).toBe("user-1");
    });
  });

  it("lets a script act as a user, with a request id of its own", async () => {
    await asActor("user-9", async () => {
      expect(currentActor()).toBe("user-9");
      expect((currentCorrelationId() ?? "").length).toBeGreaterThan(8);
    });
    await asActor("user-9", async () => expect(currentCorrelationId()).toBe("fixed"), "fixed");
  });

  it("nests: the inner context wins inside it, the outer one is back after", async () => {
    await runInContext({ actorId: "outer", correlationId: "o" }, async () => {
      await runInContext({ actorId: "inner", correlationId: "i" }, async () => {
        expect(currentActor()).toBe("inner");
      });
      expect(currentActor()).toBe("outer");
    });
  });
});
