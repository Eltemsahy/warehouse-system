import { afterAll, describe, expect, it } from "vitest";
import vercelApp from "../../api/index.js";
import { closeServers, serve } from "../helpers/serve.js";

afterAll(closeServers);

describe("Vercel /api adapter", () => {
  it("strips the /api prefix for health and protected API routes", async () => {
    const base = await serve(vercelApp);

    const health = await fetch(`${base}/api/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });

    const me = await fetch(`${base}/api/identity/me`);
    expect(me.status).toBe(401);
    expect(await me.json()).toEqual({ error: "authentication required" });
  });
});
