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
const locationPolicies = new Map([
  ["PICK", { isActive: true, status: "AVAILABLE" as const, isPickable: true, isStorable: true }],
  ["BULK", { isActive: true, status: "AVAILABLE" as const, isPickable: false, isStorable: true }],
]);

async function setup() {
  const warehouseId = randomUUID();
  const identity = createIdentityModule({
    hasher: cheapHasher,
    warehouses: { exists: async (id) => id === warehouseId },
  });
  const inventory = createInventoryModule({
    replenishmentReferences: {
      getLocation: async (_warehouseId, locationId) => locationPolicies.get(locationId) ?? null,
      getItem: async () => ({ isActive: true }),
    },
  });
  const app = express();
  app.use(protect({ rules: accessRules, authenticate: identity.authenticate }));
  app.use(express.json());
  app.use(enterContext);
  app.use("/inventory", inventory.router);
  app.use("/identity", identity.router);
  app.use(errorHandler);
  return { warehouseId, identity, inventory, base: await serve(app) };
}

async function member(world: Awaited<ReturnType<typeof setup>>) {
  const username = `inventory-${randomUUID()}`;
  const created = await world.identity.users.create({
    username,
    displayName: username,
    password: PASSWORD,
  });
  if (!created.ok) throw created.error;
  const role = await world.identity.access.assignRole(created.value.id, "INVENTORY_CONTROLLER");
  if (!role.ok) throw role.error;
  const grant = await world.identity.access.grantWarehouse(created.value.id, world.warehouseId);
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

describe("inventory replenishment API", () => {
  it("evaluates min/max rules once, reserves source stock, and completes or cancels tasks", async () => {
    const world = await setup();
    const token = await member(world);
    const sku = `SKU-${randomUUID()}`;
    const noSourceSku = `SKU-${randomUUID()}`;
    const rules = `/inventory/warehouses/${world.warehouseId}/replenishment-rules`;
    const tasks = `/inventory/warehouses/${world.warehouseId}/replenishment-tasks`;
    await world.inventory.adjust.execute({
      warehouseId: world.warehouseId,
      sku,
      locationId: "PICK",
      delta: 2,
      reason: "seed pick face",
    });
    await world.inventory.adjust.execute({
      warehouseId: world.warehouseId,
      sku,
      locationId: "BULK",
      delta: 20,
      reason: "seed storage",
    });

    const createdRule = await call(world.base, "POST", rules, token, {
      sku,
      destinationLocationId: "PICK",
      minimumQuantity: 5,
      maximumQuantity: 15,
    });
    expect(createdRule.status).toBe(201);
    expect(createdRule.body.isActive).toBe(true);
    const ruleId = createdRule.body.id as string;
    const disabledRule = await call(world.base, "PATCH", `${rules}/${ruleId}`, token, {
      version: createdRule.body.version,
      minimumQuantity: 5,
      maximumQuantity: 15,
      isActive: false,
    });
    expect(disabledRule.status).toBe(200);
    expect(disabledRule.body.isActive).toBe(false);
    const enabledRule = await call(world.base, "PATCH", `${rules}/${ruleId}`, token, {
      version: disabledRule.body.version,
      minimumQuantity: 5,
      maximumQuantity: 15,
      isActive: true,
    });
    expect(enabledRule.status).toBe(200);
    expect(enabledRule.body.isActive).toBe(true);

    const emptyRule = await call(world.base, "POST", rules, token, {
      sku: noSourceSku,
      destinationLocationId: "PICK",
      minimumQuantity: 5,
      maximumQuantity: 15,
    });
    expect(emptyRule.status).toBe(201);

    const [firstEvaluation, concurrentEvaluation] = await Promise.all([
      call(world.base, "POST", `${rules}/evaluate`, token),
      call(world.base, "POST", `${rules}/evaluate`, token),
    ]);
    expect(firstEvaluation.status).toBe(200);
    expect(concurrentEvaluation.status).toBe(200);
    const createdTasks = [
      ...(firstEvaluation.body.created as Array<Record<string, unknown>>),
      ...(concurrentEvaluation.body.created as Array<Record<string, unknown>>),
    ];
    expect(createdTasks).toHaveLength(1);
    const [task] = createdTasks;
    if (!task) throw new Error("expected a replenishment task");
    expect(task).toMatchObject({
      sku,
      sourceLocationId: "BULK",
      destinationLocationId: "PICK",
      quantity: 13,
      status: "OPEN",
    });
    expect(
      [
        ...(firstEvaluation.body.skipped as Array<Record<string, unknown>>),
        ...(concurrentEvaluation.body.skipped as Array<Record<string, unknown>>),
      ].some((entry) => entry.reason === "no eligible storage location has available stock"),
    ).toBe(true);
    expect(await world.inventory.getAvailable(world.warehouseId, sku, "BULK")).toBe(7);

    const taskId = task.id as string;
    const cancelled = await call(world.base, "POST", `${tasks}/${taskId}/cancel`, token, {
      version: task.version,
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("CANCELLED");
    expect(await world.inventory.getAvailable(world.warehouseId, sku, "BULK")).toBe(20);

    const reevaluated = await call(world.base, "POST", `${rules}/evaluate`, token);
    const replacement = (reevaluated.body.created as Array<Record<string, unknown>>).find(
      (entry) => entry.sku === sku,
    );
    expect(replacement).toBeDefined();
    if (!replacement) throw new Error("expected a replacement replenishment task");
    await world.inventory.adjust.execute({
      warehouseId: world.warehouseId,
      sku,
      locationId: "PICK",
      delta: 1,
      reason: "receipt before replenishment task completion",
    });
    const staleTask = await call(world.base, "POST", `${tasks}/${replacement.id}/complete`, token, {
      version: replacement.version,
    });
    expect(staleTask.status).toBe(409);
    expect(await world.inventory.getBalance(world.warehouseId, sku, "BULK")).toBe(20);

    const cancelledReplacement = await call(
      world.base,
      "POST",
      `${tasks}/${replacement.id}/cancel`,
      token,
      { version: replacement.version },
    );
    expect(cancelledReplacement.status).toBe(200);
    const finalEvaluation = await call(world.base, "POST", `${rules}/evaluate`, token);
    const finalTask = (finalEvaluation.body.created as Array<Record<string, unknown>>).find(
      (entry) => entry.sku === sku,
    );
    expect(finalTask).toBeDefined();
    if (!finalTask) throw new Error("expected a final replenishment task");
    const completed = await call(world.base, "POST", `${tasks}/${finalTask.id}/complete`, token, {
      version: finalTask.version,
    });
    expect(completed.status).toBe(200);
    expect(completed.body.status).toBe("COMPLETED");
    expect(await world.inventory.getBalance(world.warehouseId, sku, "BULK")).toBe(8);
    expect(await world.inventory.getBalance(world.warehouseId, sku, "PICK")).toBe(15);

    const taskList = await call(world.base, "GET", tasks, token);
    expect(taskList.status).toBe(200);
    expect(taskList.body).toHaveLength(3);
  });
});
