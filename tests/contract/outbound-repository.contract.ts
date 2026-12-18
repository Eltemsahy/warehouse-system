import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { InMemoryUnitOfWork, type UnitOfWork } from "../../shared/database/index.js";
import type { OutboundRepository } from "../../modules/outbound/application/ports.js";
import {
  ConflictError,
  NotFoundError,
  RuleViolationError,
} from "../../modules/outbound/domain/errors.js";
import type {
  OrderHold,
  OutboundOrder,
  OutboundOrderLine,
  PickTask,
  PickWave,
} from "../../modules/outbound/domain/model.js";

type RepoFactory = () => OutboundRepository | Promise<OutboundRepository>;
const unique = () => randomUUID().replace(/-/g, "").slice(0, 12);

/** Every outbound repository adapter must pass this same suite. */
export function outboundRepositoryContract(
  name: string,
  factory: RepoFactory,
  options: { skip?: boolean; unitOfWork?: UnitOfWork } = {},
) {
  const suite = options.skip ? describe.skip : describe;
  const unitOfWork = options.unitOfWork ?? new InMemoryUnitOfWork();

  suite(`OutboundRepository contract: ${name}`, () => {
    it("serializes allocation workflows for the same order", async () => {
      const repository = await factory();
      const orderId = randomUUID();
      const steps: string[] = [];
      const run = (label: string) =>
        repository.withAllocationLock(orderId, async () => {
          steps.push(`${label}-start`);
          await new Promise((resolve) => setTimeout(resolve, 10));
          steps.push(`${label}-end`);
        });
      await Promise.all([run("first"), run("second")]);
      expect([
        ["first-start", "first-end", "second-start", "second-end"],
        ["second-start", "second-end", "first-start", "first-end"],
      ]).toContainEqual(steps);
    });

    const audit = () => {
      const now = new Date();
      return {
        createdAt: now,
        updatedAt: now,
        createdBy: null,
        updatedBy: null,
        version: 1,
      };
    };

    async function order(
      repository: OutboundRepository,
      overrides: Partial<OutboundOrder> = {},
    ): Promise<OutboundOrder> {
      return {
        id: randomUUID(),
        warehouseId: randomUUID(),
        number: await repository.nextOrderNumber(),
        customerCode: `CUS-${unique()}`,
        externalRef: null,
        status: "OPEN",
        statusBeforeHold: null,
        shipTo: {
          lines: ["12 Test Street"],
          city: "Cairo",
          region: null,
          postal: null,
          country: "EG",
        },
        billTo: null,
        requiredShipDate: null,
        ...audit(),
        ...overrides,
      };
    }

    const line = (
      orderId: string,
      lineNo: number,
      overrides: Partial<OutboundOrderLine> = {},
    ): OutboundOrderLine => ({
      id: randomUUID(),
      orderId,
      lineNo,
      sku: `SKU-${unique()}`,
      uom: "EA",
      orderedQty: 3,
      orderedBaseQty: 3,
      pickedBaseQty: 0,
      createdAt: new Date(),
      createdBy: null,
      ...overrides,
    });

    const hold = (orderId: string, reason: string): OrderHold => ({
      id: randomUUID(),
      orderId,
      reason,
      createdAt: new Date(),
      createdBy: null,
      releasedAt: null,
      releasedBy: null,
    });

    async function stored(
      repository: OutboundRepository,
      overrides: Partial<OutboundOrder> = {},
      lineCount = 2,
    ) {
      const created = await order(repository, overrides);
      return repository.insertOrder(
        created,
        Array.from({ length: lineCount }, (_, index) => line(created.id, index + 1)),
      );
    }

    it("generates increasing outbound order numbers", async () => {
      const repository = await factory();
      const numbers = [
        await repository.nextOrderNumber(),
        await repository.nextOrderNumber(),
        await repository.nextOrderNumber(),
      ];
      for (const number of numbers) expect(/^OB-\d{8,}$/.test(number)).toBe(true);
      expect(Number(numbers[1]?.slice(3))).toBeGreaterThan(Number(numbers[0]?.slice(3)));
      expect(Number(numbers[2]?.slice(3))).toBeGreaterThan(Number(numbers[1]?.slice(3)));
    });

    it("stores order details, lines, snapshots and initial status history", async () => {
      const repository = await factory();
      const created = await order(repository, {
        customerCode: "ACME",
        externalRef: "WEB-4711",
        requiredShipDate: "2026-12-31",
        shipTo: {
          lines: ["Warehouse Road"],
          city: "Cairo",
          region: "Cairo",
          postal: "11511",
          country: "EG",
        },
        billTo: {
          lines: ["Accounts Road"],
          city: "Giza",
          region: null,
          postal: null,
          country: "EG",
        },
      });
      const saved = await repository.insertOrder(created, [
        line(created.id, 1, {
          sku: "WIDGET-1",
          uom: "CS",
          orderedQty: 2,
          orderedBaseQty: 24,
        }),
        line(created.id, 2, { sku: "WIDGET-2" }),
      ]);

      expect(saved).toMatchObject({
        id: created.id,
        warehouseId: created.warehouseId,
        number: created.number,
        customerCode: "ACME",
        externalRef: "WEB-4711",
        status: "OPEN",
        version: 1,
        shipTo: created.shipTo,
        billTo: created.billTo,
        requiredShipDate: "2026-12-31",
        statusHistory: [{ fromStatus: null, toStatus: "OPEN", reason: "Order created" }],
      });
      expect(
        saved.lines.map(({ lineNo, sku, uom, orderedQty, orderedBaseQty }) => [
          lineNo,
          sku,
          uom,
          orderedQty,
          orderedBaseQty,
        ]),
      ).toEqual([
        [1, "WIDGET-1", "CS", 2, 24],
        [2, "WIDGET-2", "EA", 3, 3],
      ]);
      expect((await repository.getOrder(created.warehouseId, created.number))?.id).toBe(created.id);
    });

    it("looks up by warehouse and lists by status/customer with stable keyset pages", async () => {
      const repository = await factory();
      const warehouseId = randomUUID();
      const customerCode = `CUS-${unique()}`;
      const first = await stored(repository, { warehouseId, customerCode });
      const second = await stored(repository, { warehouseId, customerCode: `CUS-${unique()}` });
      const third = await stored(repository, { warehouseId, customerCode });
      await repository.cancelOrder(third.id, 1, null);
      await stored(repository); // another warehouse

      expect(await repository.getOrder(randomUUID(), first.number)).toBeNull();
      expect(await repository.getOrder(warehouseId, "OB-99999999")).toBeNull();
      const page = await repository.listOrders({ warehouseId, limit: 2 });
      expect(page.items.map((row) => row.number)).toEqual([first.number, second.number]);
      expect(page.nextAfter).toBe(second.number);
      const remainder = await repository.listOrders({
        warehouseId,
        limit: 2,
        after: second.number,
        customerCode,
        status: "CANCELLED",
      });
      expect(remainder.items.map((row) => row.number)).toEqual([third.number]);
      expect(remainder.nextAfter).toBeNull();
    });

    it("enforces external-reference uniqueness within a warehouse and customer, freeing it on cancellation", async () => {
      const repository = await factory();
      const warehouseId = randomUUID();
      const customerCode = `CUS-${unique()}`;
      const externalRef = `WEB-${unique()}`;
      const first = await stored(repository, { warehouseId, customerCode, externalRef });
      const duplicate = await order(repository, { warehouseId, customerCode, externalRef });
      await expect(
        repository.insertOrder(duplicate, [line(duplicate.id, 1)]),
      ).rejects.toBeInstanceOf(ConflictError);
      expect(await repository.getOrder(warehouseId, duplicate.number)).toBeNull();

      await stored(repository, { warehouseId, customerCode: `CUS-${unique()}`, externalRef });
      await stored(repository, { warehouseId: randomUUID(), customerCode, externalRef });
      await stored(repository, { warehouseId, customerCode, externalRef: null });
      await stored(repository, { warehouseId, customerCode, externalRef: null });

      await repository.cancelOrder(first.id, first.version, null);
      await stored(repository, { warehouseId, customerCode, externalRef });
    });

    it("adds multiple holds, restores the prior fulfillment status, and enforces versions", async () => {
      const repository = await factory();
      const created = await stored(repository, { status: "ALLOCATED" });
      const firstHold = hold(created.id, "Address review");
      const held = await repository.addHold(created.id, firstHold, created.version);
      expect(held).toMatchObject({
        status: "ON_HOLD",
        statusBeforeHold: "ALLOCATED",
        version: 2,
      });
      const secondHold = hold(created.id, "Payment review");
      const twiceHeld = await repository.addHold(created.id, secondHold, held.version);
      expect(twiceHeld.version).toBe(3);

      await expect(
        repository.releaseHold(created.id, firstHold.id, held.version, null),
      ).rejects.toBeInstanceOf(ConflictError);
      const partlyReleased = await repository.releaseHold(
        created.id,
        firstHold.id,
        twiceHeld.version,
        null,
      );
      expect(partlyReleased).toMatchObject({ status: "ON_HOLD", version: 4 });
      const released = await repository.releaseHold(
        created.id,
        secondHold.id,
        partlyReleased.version,
        null,
      );
      expect(released).toMatchObject({
        status: "ALLOCATED",
        statusBeforeHold: null,
        version: 5,
      });
      expect(released.statusHistory.map((change) => change.toStatus)).toEqual([
        "ALLOCATED",
        "ON_HOLD",
        "ALLOCATED",
      ]);
      await expect(
        repository.releaseHold(created.id, secondHold.id, released.version, null),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it("cancels an open order, releases active holds, and appends the status change", async () => {
      const repository = await factory();
      const created = await stored(repository);
      const held = await repository.addHold(created.id, hold(created.id, "Review"), 1);
      const cancelled = await repository.cancelOrder(created.id, held.version, null);
      expect(cancelled).toMatchObject({
        status: "CANCELLED",
        statusBeforeHold: null,
        version: 3,
      });
      expect(cancelled.holds[0]?.releasedAt).toBeInstanceOf(Date);
      expect(cancelled.statusHistory.map((change) => change.toStatus)).toEqual([
        "OPEN",
        "ON_HOLD",
        "CANCELLED",
      ]);
      expect(await repository.cancelOrder(created.id, cancelled.version, null)).toMatchObject({
        status: "CANCELLED",
        version: cancelled.version,
      });
    });

    it("packs only picked orders and appends the packed status", async () => {
      const repository = await factory();
      const open = await stored(repository);
      await expect(repository.packOrder(open.id, open.version, null)).rejects.toBeInstanceOf(
        RuleViolationError,
      );

      const picked = await stored(repository, { status: "PICKED" }, 1);
      const packed = await repository.packOrder(picked.id, picked.version, null);
      expect(packed).toMatchObject({
        status: "PACKED",
        version: picked.version + 1,
        statusHistory: [
          { fromStatus: null, toStatus: "PICKED" },
          { fromStatus: "PICKED", toStatus: "PACKED", reason: "Order packed" },
        ],
      });
      await expect(repository.packOrder(packed.id, packed.version, null)).rejects.toBeInstanceOf(
        RuleViolationError,
      );
    });

    it("allocates through backorder with version checks and status history", async () => {
      const repository = await factory();
      const created = await stored(repository);
      const backordered = await repository.changeFulfillmentStatus(
        created.id,
        created.version,
        "BACKORDERED",
        null,
      );
      expect(backordered).toMatchObject({
        status: "BACKORDERED",
        version: 2,
        statusHistory: [
          { toStatus: "OPEN", reason: "Order created" },
          { fromStatus: "OPEN", toStatus: "BACKORDERED", reason: "Order backordered" },
        ],
      });
      const allocated = await repository.changeFulfillmentStatus(
        created.id,
        backordered.version,
        "ALLOCATED",
        null,
      );
      expect(allocated).toMatchObject({
        status: "ALLOCATED",
        version: 3,
        statusHistory: [
          { toStatus: "OPEN" },
          { toStatus: "BACKORDERED" },
          { fromStatus: "BACKORDERED", toStatus: "ALLOCATED", reason: "Stock allocated" },
        ],
      });
      await expect(
        repository.changeFulfillmentStatus(created.id, backordered.version, "ALLOCATED", null),
      ).rejects.toBeInstanceOf(ConflictError);
    });

    it("cancels allocated orders idempotently", async () => {
      const repository = await factory();
      const created = await stored(repository);
      const allocated = await repository.changeFulfillmentStatus(
        created.id,
        created.version,
        "ALLOCATED",
        null,
      );
      const cancelled = await repository.cancelOrder(allocated.id, allocated.version, null);
      expect(cancelled).toMatchObject({
        status: "CANCELLED",
        version: allocated.version + 1,
      });
      expect(cancelled.statusHistory.map((change) => change.toStatus)).toEqual([
        "OPEN",
        "ALLOCATED",
        "CANCELLED",
      ]);
      expect(await repository.cancelOrder(cancelled.id, cancelled.version, null)).toMatchObject({
        status: "CANCELLED",
        version: cancelled.version,
      });
    });

    it("releases a pick wave atomically and persists a stable pick list", async () => {
      const repository = await factory();
      const created = await stored(repository, { warehouseId: randomUUID() }, 1);
      const allocated = await repository.changeFulfillmentStatus(
        created.id,
        created.version,
        "ALLOCATED",
        null,
      );
      const wave: PickWave = {
        id: randomUUID(),
        number: await repository.nextPickWaveNumber(),
        warehouseId: allocated.warehouseId,
        status: "RELEASED",
        createdAt: new Date(),
        createdBy: null,
      };
      const task: PickTask = {
        id: randomUUID(),
        waveId: wave.id,
        orderId: allocated.id,
        orderNumber: allocated.number,
        orderLineId: allocated.lines[0]!.id,
        lineNo: 1,
        reservationId: randomUUID(),
        sku: allocated.lines[0]!.sku,
        locationId: "A-01",
        quantity: allocated.lines[0]!.orderedBaseQty,
        pickedQuantity: 0,
        status: "OPEN",
        version: 1,
      };
      const released = await repository.createPickWave(
        wave,
        [
          {
            orderId: allocated.id,
            orderNumber: allocated.number,
            expectedVersion: allocated.version,
          },
        ],
        [task],
      );

      expect(released).toMatchObject({
        id: wave.id,
        number: wave.number,
        status: "RELEASED",
        orders: [{ id: allocated.id, number: allocated.number }],
        pickList: [task],
      });
      expect(
        (await repository.getOrder(allocated.warehouseId, allocated.number))?.statusHistory,
      ).toMatchObject([
        { toStatus: "OPEN" },
        { toStatus: "ALLOCATED" },
        { fromStatus: "ALLOCATED", toStatus: "PICKING", reason: "Pick wave released" },
      ]);
      expect(await repository.getPickWave(allocated.warehouseId, wave.number)).toMatchObject({
        id: wave.id,
        pickList: [task],
      });
      const completed = await unitOfWork.execute((transaction) =>
        repository.confirmPickTask(task.id, 1, task.quantity, null, transaction),
      );
      expect(completed).toMatchObject({
        status: "COMPLETED",
        pickList: [{ id: task.id, status: "COMPLETE", pickedQuantity: task.quantity, version: 2 }],
      });
      const pickedOrder = await repository.getOrder(allocated.warehouseId, allocated.number);
      expect(pickedOrder?.statusHistory).toMatchObject([
        { toStatus: "OPEN" },
        { toStatus: "ALLOCATED" },
        { fromStatus: "ALLOCATED", toStatus: "PICKING", reason: "Pick wave released" },
        { fromStatus: "PICKING", toStatus: "PICKED", reason: "All items picked" },
      ]);
      expect(pickedOrder?.lines).toMatchObject([
        { pickedBaseQty: allocated.lines[0]!.orderedBaseQty },
      ]);
      expect(
        await repository.listPickWaves({ warehouseId: allocated.warehouseId, limit: 1 }),
      ).toMatchObject({ items: [{ id: wave.id, status: "COMPLETED" }], nextAfter: null });
      await expect(
        repository.createPickWave(
          { ...wave, id: randomUUID(), number: await repository.nextPickWaveNumber() },
          [
            {
              orderId: allocated.id,
              orderNumber: allocated.number,
              expectedVersion: allocated.version + 2,
            },
          ],
          [{ ...task, id: randomUUID(), waveId: randomUUID() }],
        ),
      ).rejects.toBeInstanceOf(RuleViolationError);
    });

    it("records carrier details when shipping a packed order", async () => {
      const repository = await factory();
      const open = await stored(repository);
      const shipment = {
        id: randomUUID(),
        orderId: open.id,
        carrier: "Local Courier",
        tracking: "LC-123456",
        shippedAt: new Date(),
        shippedBy: null,
      };
      await expect(repository.shipOrder(open.id, open.version, shipment)).rejects.toBeInstanceOf(
        RuleViolationError,
      );

      const packed = await stored(repository, { status: "PACKED" }, 1);
      const shipped = await repository.shipOrder(packed.id, packed.version, {
        ...shipment,
        orderId: packed.id,
      });
      expect(shipped).toMatchObject({
        status: "SHIPPED",
        version: packed.version + 1,
        shipment: {
          orderId: packed.id,
          carrier: "Local Courier",
          tracking: "LC-123456",
        },
        statusHistory: [
          { fromStatus: null, toStatus: "PACKED" },
          { fromStatus: "PACKED", toStatus: "SHIPPED", reason: "Order shipped" },
        ],
      });
      await expect(
        repository.shipOrder(shipped.id, shipped.version, {
          ...shipment,
          id: randomUUID(),
          orderId: packed.id,
        }),
      ).rejects.toBeInstanceOf(RuleViolationError);
    });

    it("reports missing orders and refuses holds on shipped or cancelled orders", async () => {
      const repository = await factory();
      await expect(repository.cancelOrder(randomUUID(), 1, null)).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(
        repository.releaseHold(randomUUID(), randomUUID(), 1, null),
      ).rejects.toBeInstanceOf(NotFoundError);
      const shipped = await stored(repository, { status: "SHIPPED" });
      await expect(
        repository.addHold(shipped.id, hold(shipped.id, "Review"), shipped.version),
      ).rejects.toBeInstanceOf(RuleViolationError);
    });
  });
}
