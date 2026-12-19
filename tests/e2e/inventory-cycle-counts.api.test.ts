import { randomUUID } from "node:crypto";
import express from "express";
import { afterAll, describe, expect, it } from "vitest";
import { accessRules } from "../../apps/api/src/access-rules.js";
import { errorHandler } from "../../apps/api/src/http.js";
import { enterContext } from "../../apps/api/src/request-context.js";
import { protect } from "../../apps/api/src/security.js";
import { createIdentityModule, ScryptPasswordHasher } from "../../modules/identity/index.js";
import { createInventoryModule } from "../../modules/inventory/index.js";
import { closeServers, serve } from "../helpers/serve.js";

afterAll(closeServers);

const PASSWORD = "a long enough passphrase";
const cheapHasher = new ScryptPasswordHasher({ N: 2 ** 10, r: 8, p: 1 });

async function setup() {
  const warehouseId = randomUUID();
  const identity = createIdentityModule({
    hasher: cheapHasher,
    warehouses: { exists: async (id) => id === warehouseId },
  });
  const inventory = createInventoryModule();
  const app = express();
  app.use(protect({ rules: accessRules, authenticate: identity.authenticate }));
  app.use(express.json());
  app.use(enterContext);
  app.use("/inventory", inventory.router);
  app.use("/identity", identity.router);
  app.use(errorHandler);
  return { warehouseId, identity, inventory, base: await serve(app) };
}

async function member(
  world: Awaited<ReturnType<typeof setup>>,
  username: string,
  warehouseId: string,
) {
  const created = await world.identity.users.create({
    username,
    displayName: username,
    password: PASSWORD,
  });
  if (!created.ok) throw created.error;
  const role = await world.identity.access.assignRole(created.value.id, "INVENTORY_CONTROLLER");
  if (!role.ok) throw role.error;
  const grant = await world.identity.access.grantWarehouse(created.value.id, warehouseId);
  if (!grant.ok) throw grant.error;
  const login = await world.identity.auth.login({ username, password: PASSWORD });
  if (!login.ok) throw login.error;
  return login.value.token;
}

async function call(base: string, method: string, path: string, token: string, body?: unknown) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

describe("inventory cycle count API", () => {
  it("supports blind count submission and independent approval", async () => {
    const world = await setup();
    const counter = await member(world, `counter-${randomUUID()}`, world.warehouseId);
    const approver = await member(world, `approver-${randomUUID()}`, world.warehouseId);
    const sku = `SKU-${randomUUID()}`;
    await world.inventory.adjust.execute({
      warehouseId: world.warehouseId,
      sku,
      locationId: "A-01",
      delta: 6,
      reason: "seed",
    });
    const root = `/inventory/warehouses/${world.warehouseId}/cycle-counts`;

    const started = await call(world.base, "POST", root, counter, {
      locationId: "A-01",
      skus: [sku],
    });
    expect(started.status).toBe(201);
    expect(started.body.status).toBe("COUNTING");
    const startedLine = (started.body.lines as Array<Record<string, unknown>>)[0];
    expect(startedLine).toEqual({ sku, countedQuantity: null });
    const countId = started.body.id as string;
    const version = started.body.version as number;

    const submitted = await call(world.base, "POST", `${root}/${countId}/submit`, counter, {
      version,
      lines: [{ sku, countedQuantity: 5 }],
    });
    expect(submitted.status).toBe(200);
    expect(submitted.body.status).toBe("PENDING_APPROVAL");
    const pendingVersion = submitted.body.version as number;

    const selfApproval = await call(world.base, "POST", `${root}/${countId}/approve`, counter, {
      version: pendingVersion,
    });
    expect(selfApproval.status).toBe(422);
    expect(selfApproval.body.error).toContain("different signed-in user");

    const approved = await call(world.base, "POST", `${root}/${countId}/approve`, approver, {
      version: pendingVersion,
    });
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe("APPROVED");
    expect(await world.inventory.getBalance(world.warehouseId, sku, "A-01")).toBe(5);
  });
});
