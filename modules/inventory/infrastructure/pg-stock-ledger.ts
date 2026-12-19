import type { Pool, PoolClient } from "pg";
import { insertOutboxEvents } from "../../../shared/events/index.js";
import { newId, type DomainEvent } from "../../../shared/kernel/index.js";
import type { DatabaseTransaction } from "../../../shared/database/index.js";
import type { StockLedger } from "../application/ports.js";
import { createMovement, type StockMovement } from "../domain/stock-movement.js";
import { stockAdjusted, stockTransferred } from "../domain/events.js";
import {
  InsufficientAvailableStockError,
  InsufficientStockError,
  ReservationConflictError,
  ReservationNotFoundError,
  StaleStockSnapshotError,
} from "../domain/errors.js";
import {
  validateReserveStockInput,
  type ReserveStockInput,
  type StockReservation,
} from "../domain/stock-reservation.js";

const CHECK_VIOLATION = "23514";

interface ReservationRow {
  id: string;
  status: StockReservation["status"];
  reservation_key: string;
  warehouse_id: string;
  sku: string;
  location_id: string;
  quantity: number;
  consumed_quantity: number;
  reference_type: string;
  reference_id: string;
  created_at: Date;
  created_by: string | null;
  expires_at: Date | null;
  released_at: Date | null;
  released_by: string | null;
  consumed_at: Date | null;
}

const toReservation = (row: ReservationRow): StockReservation => ({
  id: row.id,
  status: row.status,
  reservationKey: row.reservation_key,
  warehouseId: row.warehouse_id,
  sku: row.sku,
  locationId: row.location_id,
  quantity: row.quantity,
  consumedQuantity: row.consumed_quantity,
  referenceType: row.reference_type,
  referenceId: row.reference_id,
  createdAt: row.created_at,
  createdBy: row.created_by,
  expiresAt: row.expires_at,
  releasedAt: row.released_at,
  releasedBy: row.released_by,
  consumedAt: row.consumed_at,
});

const RESERVATION_COLUMNS = `id, status, reservation_key, warehouse_id, sku, location_id, quantity,
  consumed_quantity, reference_type, reference_id, created_at, created_by, expires_at,
  released_at, released_by, consumed_at`;

export class PgStockLedger implements StockLedger {
  constructor(private pool: Pool) {}

  async append(movements: StockMovement[], events: readonly DomainEvent[] = []): Promise<void> {
    if (movements.length === 0 && events.length === 0) return;

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.appendInTransaction(client, movements, events);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      if ((e as { code?: string }).code === CHECK_VIOLATION) throw new InsufficientStockError();
      throw e;
    } finally {
      client.release();
    }
  }

  private async appendInTransaction(
    client: PoolClient,
    movements: StockMovement[],
    events: readonly DomainEvent[],
  ): Promise<void> {
    const ordered = [...movements].sort(
      (a, b) =>
        a.warehouseId.localeCompare(b.warehouseId) ||
        a.sku.localeCompare(b.sku) ||
        a.locationId.localeCompare(b.locationId),
    );
    await this.lockStockKeys(
      client,
      ordered.map((movement) => ({
        warehouseId: movement.warehouseId,
        sku: movement.sku,
        locationId: movement.locationId,
      })),
    );
    await insertOutboxEvents(client, events);
    for (const movement of ordered) {
      await client.query(
        `INSERT INTO inventory.stock_movements
           (id, warehouse_id, sku, location_id, quantity_delta, type, reason, reference_id,
            occurred_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          movement.id,
          movement.warehouseId,
          movement.sku,
          movement.locationId,
          movement.quantityDelta,
          movement.type,
          movement.reason ?? null,
          movement.referenceId ?? null,
          movement.occurredAt,
          movement.createdBy ?? null,
        ],
      );
      const updated = await client.query<{ quantity: number }>(
        `UPDATE inventory.stock_levels
            SET quantity = quantity + $4, version = version + 1
          WHERE warehouse_id = $1 AND sku = $2 AND location_id = $3
          RETURNING quantity`,
        [movement.warehouseId, movement.sku, movement.locationId, movement.quantityDelta],
      );
      let quantity: number;
      if (updated.rowCount === 0) {
        if (movement.quantityDelta < 0) throw new InsufficientStockError();
        const inserted = await client.query<{ quantity: number }>(
          `INSERT INTO inventory.stock_levels (warehouse_id, sku, location_id, quantity, version)
           VALUES ($1,$2,$3,$4,1)
           ON CONFLICT (warehouse_id, sku, location_id) DO UPDATE
             SET quantity = inventory.stock_levels.quantity + EXCLUDED.quantity,
                 version  = inventory.stock_levels.version + 1
           RETURNING quantity`,
          [movement.warehouseId, movement.sku, movement.locationId, movement.quantityDelta],
        );
        quantity = inserted.rows[0]!.quantity;
      } else {
        quantity = updated.rows[0]!.quantity;
      }
      if (movement.quantityDelta < 0)
        await this.assertAvailable(
          client,
          movement.warehouseId,
          movement.sku,
          movement.locationId,
          quantity,
        );
    }
  }

  async balance(warehouseId: string, sku: string, locationId: string): Promise<number> {
    const { rows } = await this.pool.query<{ quantity: number }>(
      `SELECT quantity FROM inventory.stock_levels
        WHERE warehouse_id = $1 AND sku = $2 AND location_id = $3`,
      [warehouseId, sku, locationId],
    );
    return rows[0]?.quantity ?? 0;
  }

  async captureCountSnapshots(
    warehouseId: string,
    locationId: string,
    skus: string[],
    transaction: DatabaseTransaction,
  ) {
    return this.withTransaction(transaction, async (client) => {
      const uniqueSkus = [...new Set(skus)].sort();
      await this.lockStockKeys(
        client,
        uniqueSkus.map((sku) => ({ warehouseId, sku, locationId })),
      );
      const { rows } = await client.query<{
        sku: string;
        quantity: number;
        version: number;
      }>(
        `SELECT sku, quantity, version FROM inventory.stock_levels
          WHERE warehouse_id = $1 AND location_id = $2 AND sku = ANY($3::text[])
          ORDER BY sku FOR UPDATE`,
        [warehouseId, locationId, uniqueSkus],
      );
      const levels = new Map(rows.map((row) => [row.sku, row]));
      return uniqueSkus.map((sku) => ({
        sku,
        locationId,
        quantity: levels.get(sku)?.quantity ?? 0,
        version: levels.get(sku)?.version ?? 0,
      }));
    });
  }

  async applyCountVariances(
    input: {
      warehouseId: string;
      locationId: string;
      countId: string;
      by: string | null;
      lines: Array<{ sku: string; expectedVersion: number; delta: number }>;
    },
    transaction: DatabaseTransaction,
  ) {
    return this.withTransaction(transaction, async (client) => {
      const lines = [...input.lines].sort((a, b) => a.sku.localeCompare(b.sku));
      await this.lockStockKeys(
        client,
        lines.map((line) => ({
          warehouseId: input.warehouseId,
          sku: line.sku,
          locationId: input.locationId,
        })),
      );
      for (const line of lines) {
        if (
          !Number.isSafeInteger(line.expectedVersion) ||
          line.expectedVersion < 0 ||
          !Number.isSafeInteger(line.delta)
        )
          throw new Error("invalid cycle count stock snapshot");
      }
      const { rows } = await client.query<{ sku: string; version: number }>(
        `SELECT sku, version FROM inventory.stock_levels
          WHERE warehouse_id = $1 AND location_id = $2 AND sku = ANY($3::text[])
          ORDER BY sku FOR UPDATE`,
        [input.warehouseId, input.locationId, lines.map((line) => line.sku)],
      );
      const versions = new Map(rows.map((row) => [row.sku, row.version]));
      if (lines.some((line) => (versions.get(line.sku) ?? 0) !== line.expectedVersion))
        throw new StaleStockSnapshotError();
      const movements = lines
        .filter((line) => line.delta !== 0)
        .map((line) =>
          createMovement({
            createdBy: input.by,
            warehouseId: input.warehouseId,
            sku: line.sku,
            locationId: input.locationId,
            quantityDelta: line.delta,
            type: "ADJUSTMENT",
            reason: `Approved cycle count ${input.countId}`,
            referenceId: input.countId,
          }),
        );
      if (movements.length > 0) {
        try {
          await this.appendInTransaction(client, movements, movements.map(stockAdjusted));
        } catch (error) {
          if ((error as { code?: string }).code === CHECK_VIOLATION)
            throw new InsufficientStockError();
          throw error;
        }
      }
      return movements;
    });
  }

  async available(warehouseId: string, sku: string, locationId: string): Promise<number> {
    const { rows } = await this.pool.query<{ available: number }>(
      `SELECT GREATEST(
                COALESCE(l.quantity, 0) - COALESCE(r.quantity, 0),
                0
              ) AS available
         FROM (SELECT $1::uuid AS warehouse_id, $2::text AS sku, $3::text AS location_id) k
         LEFT JOIN inventory.stock_levels l USING (warehouse_id, sku, location_id)
         LEFT JOIN LATERAL (
           SELECT SUM(quantity)::integer AS quantity
             FROM inventory.stock_reservations
            WHERE warehouse_id = k.warehouse_id AND sku = k.sku AND location_id = k.location_id
              AND status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > now())
         ) r ON true`,
      [warehouseId, sku, locationId],
    );
    return rows[0]?.available ?? 0;
  }

  async availabilityForSku(warehouseId: string, sku: string) {
    const { rows } = await this.pool.query<{
      location_id: string;
      on_hand: number;
      available: number;
    }>(
      `SELECT l.location_id,
              l.quantity AS on_hand,
              GREATEST(l.quantity - COALESCE(r.quantity, 0), 0) AS available
         FROM inventory.stock_levels l
         LEFT JOIN LATERAL (
           SELECT SUM(quantity)::integer AS quantity
             FROM inventory.stock_reservations
            WHERE warehouse_id = l.warehouse_id AND sku = l.sku
              AND location_id = l.location_id AND status = 'ACTIVE'
              AND (expires_at IS NULL OR expires_at > now())
         ) r ON true
        WHERE l.warehouse_id = $1 AND l.sku = $2
        ORDER BY l.location_id`,
      [warehouseId, sku],
    );
    return rows.map((row) => ({
      locationId: row.location_id,
      onHand: row.on_hand,
      available: row.available,
    }));
  }

  async reserve(
    input: ReserveStockInput,
    transaction?: DatabaseTransaction,
  ): Promise<StockReservation> {
    validateReserveStockInput(input);
    return this.withTransaction(transaction ?? null, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        input.reservationKey,
      ]);
      const { rows: existingRows } = await client.query<ReservationRow>(
        `SELECT ${RESERVATION_COLUMNS} FROM inventory.stock_reservations
          WHERE reservation_key = $1 FOR UPDATE`,
        [input.reservationKey],
      );
      const existing = existingRows[0];
      if (existing) {
        if (!this.matches(toReservation(existing), input)) throw new ReservationConflictError();
        const active =
          existing.released_at === null &&
          existing.consumed_at === null &&
          (existing.expires_at === null || existing.expires_at > new Date());
        if (!active) throw new ReservationConflictError("reservation is no longer active");
        return toReservation(existing);
      }

      const { rows: levelRows } = await client.query<{ quantity: number }>(
        `SELECT quantity FROM inventory.stock_levels
          WHERE warehouse_id = $1 AND sku = $2 AND location_id = $3 FOR UPDATE`,
        [input.warehouseId, input.sku, input.locationId],
      );
      const onHand = levelRows[0]?.quantity ?? 0;
      const { rows: reservedRows } = await client.query<{ quantity: number }>(
        `SELECT COALESCE(SUM(quantity), 0)::integer AS quantity
           FROM inventory.stock_reservations
          WHERE warehouse_id = $1 AND sku = $2 AND location_id = $3
            AND status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > now())`,
        [input.warehouseId, input.sku, input.locationId],
      );
      if (onHand - (reservedRows[0]?.quantity ?? 0) < input.quantity)
        throw new InsufficientAvailableStockError();

      const { rows } = await client.query<ReservationRow>(
        `INSERT INTO inventory.stock_reservations
           (id, status, reservation_key, warehouse_id, sku, location_id, quantity,
            reference_type, reference_id, created_by, expires_at)
         VALUES ($1,'ACTIVE',$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING ${RESERVATION_COLUMNS}`,
        [
          newId(),
          input.reservationKey,
          input.warehouseId,
          input.sku,
          input.locationId,
          input.quantity,
          input.referenceType,
          input.referenceId,
          input.createdBy ?? null,
          input.expiresAt ?? null,
        ],
      );
      return toReservation(rows[0]!);
    });
  }

  async reserveForReplenishment(
    input: {
      reservation: ReserveStockInput;
      destinationLocationId: string;
      minimumQuantity: number;
    },
    transaction: DatabaseTransaction,
  ): Promise<StockReservation | null> {
    if (
      input.reservation.locationId === input.destinationLocationId ||
      !Number.isSafeInteger(input.minimumQuantity) ||
      input.minimumQuantity < 0
    )
      throw new ReservationConflictError("invalid replenishment rule");
    return this.withTransaction(transaction, async (client) => {
      await this.lockStockKeys(client, [
        {
          warehouseId: input.reservation.warehouseId,
          sku: input.reservation.sku,
          locationId: input.reservation.locationId,
        },
        {
          warehouseId: input.reservation.warehouseId,
          sku: input.reservation.sku,
          locationId: input.destinationLocationId,
        },
      ]);
      const destinationAvailable = await this.availableInTransaction(
        client,
        input.reservation.warehouseId,
        input.reservation.sku,
        input.destinationLocationId,
      );
      if (destinationAvailable > input.minimumQuantity) return null;
      return this.reserve(input.reservation, client);
    });
  }

  async releaseReservation(
    id: string,
    by: string | null = null,
    transaction?: DatabaseTransaction,
  ): Promise<StockReservation> {
    return this.withTransaction(transaction ?? null, async (client) => {
      const { rows } = await client.query<ReservationRow>(
        `SELECT ${RESERVATION_COLUMNS}
           FROM inventory.stock_reservations WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const row = rows[0];
      if (!row) throw new ReservationNotFoundError();
      if (row.status === "ACTIVE") {
        const { rows: updated } = await client.query<ReservationRow>(
          `UPDATE inventory.stock_reservations
              SET status = 'RELEASED', released_at = now(), released_by = $2
            WHERE id = $1
            RETURNING ${RESERVATION_COLUMNS}`,
          [id, by],
        );
        return toReservation(updated[0]!);
      }
      return toReservation(row);
    });
  }

  async completeReplenishmentTransfer(
    input: {
      reservationId: string;
      warehouseId: string;
      sku: string;
      sourceLocationId: string;
      destinationLocationId: string;
      quantity: number;
      maximumQuantity: number;
      taskId: string;
      by: string | null;
    },
    transaction: DatabaseTransaction,
  ): Promise<void> {
    try {
      await this.withTransaction(transaction, async (client) => {
        if (
          !Number.isSafeInteger(input.quantity) ||
          input.quantity < 1 ||
          !Number.isSafeInteger(input.maximumQuantity) ||
          input.maximumQuantity < input.quantity ||
          input.sourceLocationId === input.destinationLocationId
        )
          throw new ReservationConflictError("invalid replenishment transfer");
        const { rows } = await client.query<ReservationRow>(
          `SELECT ${RESERVATION_COLUMNS} FROM inventory.stock_reservations
            WHERE id = $1 FOR UPDATE`,
          [input.reservationId],
        );
        const reservation = rows[0];
        if (
          !reservation ||
          reservation.status !== "ACTIVE" ||
          reservation.released_at !== null ||
          reservation.consumed_at !== null ||
          (reservation.expires_at !== null && reservation.expires_at <= new Date()) ||
          reservation.reference_type !== "REPLENISHMENT_TASK" ||
          reservation.reference_id !== input.taskId ||
          reservation.warehouse_id !== input.warehouseId ||
          reservation.sku !== input.sku ||
          reservation.location_id !== input.sourceLocationId ||
          reservation.quantity !== input.quantity
        )
          throw new ReservationConflictError("reservation does not match the replenishment task");

        await this.lockStockKeys(client, [
          {
            warehouseId: input.warehouseId,
            sku: input.sku,
            locationId: input.sourceLocationId,
          },
          {
            warehouseId: input.warehouseId,
            sku: input.sku,
            locationId: input.destinationLocationId,
          },
        ]);
        if (
          (await this.availableInTransaction(
            client,
            input.warehouseId,
            input.sku,
            input.destinationLocationId,
          )) +
            input.quantity >
          input.maximumQuantity
        )
          throw new ReservationConflictError(
            "destination stock changed; cancel the task and evaluate the rule again",
          );
        await client.query(
          `UPDATE inventory.stock_reservations
              SET status = 'CONSUMED', consumed_quantity = quantity, consumed_at = now()
            WHERE id = $1`,
          [input.reservationId],
        );
        const movements = [
          createMovement({
            createdBy: input.by,
            warehouseId: input.warehouseId,
            sku: input.sku,
            locationId: input.sourceLocationId,
            quantityDelta: -input.quantity,
            type: "TRANSFER_OUT",
            reason: "Replenishment task completed",
            referenceId: input.taskId,
          }),
          createMovement({
            createdBy: input.by,
            warehouseId: input.warehouseId,
            sku: input.sku,
            locationId: input.destinationLocationId,
            quantityDelta: input.quantity,
            type: "TRANSFER_IN",
            reason: "Replenishment task completed",
            referenceId: input.taskId,
          }),
        ];
        await this.appendInTransaction(client, movements, [
          stockTransferred({
            warehouseId: input.warehouseId,
            sku: input.sku,
            from: input.sourceLocationId,
            to: input.destinationLocationId,
            quantity: input.quantity,
            transferId: input.taskId,
          }),
        ]);
      });
    } catch (error) {
      if ((error as { code?: string }).code === CHECK_VIOLATION) throw new InsufficientStockError();
      throw error;
    }
  }

  async retainReservationForPick(
    input: {
      id: string;
      warehouseId: string;
      sku: string;
      locationId: string;
      allocatedQuantity: number;
      pickedQuantity: number;
      orderLineId: string;
      createdBy: string | null;
    },
    transaction: DatabaseTransaction,
  ): Promise<StockReservation> {
    const retain = async (client: PoolClient) => {
      if (
        !Number.isSafeInteger(input.allocatedQuantity) ||
        input.allocatedQuantity < 1 ||
        !Number.isSafeInteger(input.pickedQuantity) ||
        input.pickedQuantity < 0 ||
        input.pickedQuantity > input.allocatedQuantity
      )
        throw new ReservationConflictError("invalid pick quantity");
      const { rows } = await client.query<ReservationRow>(
        `SELECT ${RESERVATION_COLUMNS}
           FROM inventory.stock_reservations WHERE id = $1 FOR UPDATE`,
        [input.id],
      );
      const row = rows[0];
      if (!row) throw new ReservationNotFoundError();
      if (
        row.status !== "ACTIVE" ||
        row.released_at !== null ||
        row.consumed_at !== null ||
        (row.expires_at !== null && row.expires_at <= new Date()) ||
        row.warehouse_id !== input.warehouseId ||
        row.sku !== input.sku ||
        row.location_id !== input.locationId ||
        row.quantity !== input.allocatedQuantity ||
        row.reference_type !== "OUTBOUND_ORDER_LINE" ||
        row.reference_id !== input.orderLineId
      )
        throw new ReservationConflictError("reservation does not match the pick task");

      const { rows: updated } =
        input.pickedQuantity === 0
          ? await client.query<ReservationRow>(
              `UPDATE inventory.stock_reservations
                SET status = 'RELEASED', released_at = now(), released_by = $2
              WHERE id = $1
              RETURNING ${RESERVATION_COLUMNS}`,
              [input.id, input.createdBy],
            )
          : await client.query<ReservationRow>(
              `UPDATE inventory.stock_reservations SET quantity = $2
              WHERE id = $1
              RETURNING ${RESERVATION_COLUMNS}`,
              [input.id, input.pickedQuantity],
            );
      const result = updated[0];
      if (!result) throw new ReservationNotFoundError();
      return toReservation(result);
    };

    if (transaction) return retain(transaction);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const reservation = await retain(client);
      await client.query("COMMIT");
      return reservation;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async settleReservation(
    input: {
      id: string;
      warehouseId: string;
      sku: string;
      locationId: string;
      quantity: number;
      orderLineId: string;
      consumedQuantity: number;
      pickTaskId: string;
      createdBy: string | null;
    },
    transaction: DatabaseTransaction,
  ): Promise<StockReservation> {
    const settle = async (client: PoolClient) => {
      try {
        return await this.settleReservationInTransaction(client, input);
      } catch (error) {
        if ((error as { code?: string }).code === CHECK_VIOLATION)
          throw new InsufficientStockError();
        throw error;
      }
    };
    if (transaction) return settle(transaction);

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const reservation = await settle(client);
      await client.query("COMMIT");
      return reservation;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async settleReservationInTransaction(
    client: PoolClient,
    input: {
      id: string;
      warehouseId: string;
      sku: string;
      locationId: string;
      quantity: number;
      orderLineId: string;
      consumedQuantity: number;
      pickTaskId: string;
      createdBy: string | null;
    },
  ): Promise<StockReservation> {
    if (
      !Number.isSafeInteger(input.quantity) ||
      input.quantity < 1 ||
      !Number.isSafeInteger(input.consumedQuantity) ||
      input.consumedQuantity < 0 ||
      input.consumedQuantity > input.quantity
    )
      throw new ReservationConflictError("invalid pick quantity");
    const { rows } = await client.query<ReservationRow>(
      `SELECT ${RESERVATION_COLUMNS}
         FROM inventory.stock_reservations WHERE id = $1 FOR UPDATE`,
      [input.id],
    );
    const row = rows[0];
    if (!row) throw new ReservationNotFoundError();
    if (
      row.status !== "ACTIVE" ||
      row.released_at !== null ||
      row.consumed_at !== null ||
      (row.expires_at !== null && row.expires_at <= new Date()) ||
      row.warehouse_id !== input.warehouseId ||
      row.sku !== input.sku ||
      row.location_id !== input.locationId ||
      row.quantity !== input.quantity ||
      row.reference_type !== "OUTBOUND_ORDER_LINE" ||
      row.reference_id !== input.orderLineId
    )
      throw new ReservationConflictError("reservation does not match the pick task");

    const status = input.consumedQuantity === input.quantity ? "CONSUMED" : "RELEASED";
    const now = new Date();
    const { rows: updatedRows } = await client.query<ReservationRow>(
      `UPDATE inventory.stock_reservations
          SET status = $2, consumed_quantity = $3,
              released_at = CASE WHEN $2 = 'RELEASED' THEN $4::timestamptz ELSE NULL END,
              released_by = CASE WHEN $2 = 'RELEASED' THEN $5::uuid ELSE NULL END,
              consumed_at = CASE WHEN $2 = 'CONSUMED' THEN $4::timestamptz ELSE NULL END
        WHERE id = $1
        RETURNING ${RESERVATION_COLUMNS}`,
      [input.id, status, input.consumedQuantity, now, input.createdBy],
    );
    if (input.consumedQuantity > 0) {
      const movement = createMovement({
        createdBy: input.createdBy,
        warehouseId: input.warehouseId,
        sku: input.sku,
        locationId: input.locationId,
        quantityDelta: -input.consumedQuantity,
        type: "ISSUE",
        reason: "Outbound order packed",
        referenceId: input.pickTaskId,
      });
      await this.appendInTransaction(client, [movement], [stockAdjusted(movement)]);
    }
    return toReservation(updatedRows[0]!);
  }

  async activeReservationsForReference(
    warehouseId: string,
    referenceType: string,
    referenceId: string,
  ): Promise<StockReservation[]> {
    const { rows } = await this.pool.query<ReservationRow>(
      `SELECT ${RESERVATION_COLUMNS}
         FROM inventory.stock_reservations
        WHERE warehouse_id = $1 AND reference_type = $2 AND reference_id = $3
          AND status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > now())
        ORDER BY created_at, id`,
      [warehouseId, referenceType, referenceId],
    );
    return rows.map(toReservation);
  }

  private async assertAvailable(
    client: PoolClient,
    warehouseId: string,
    sku: string,
    locationId: string,
    onHand: number,
  ) {
    const { rows } = await client.query<{ quantity: number }>(
      `SELECT COALESCE(SUM(quantity), 0)::integer AS quantity
         FROM inventory.stock_reservations
        WHERE warehouse_id = $1 AND sku = $2 AND location_id = $3
          AND status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > now())`,
      [warehouseId, sku, locationId],
    );
    if (onHand < (rows[0]?.quantity ?? 0)) throw new InsufficientAvailableStockError();
  }

  private async availableInTransaction(
    client: PoolClient,
    warehouseId: string,
    sku: string,
    locationId: string,
  ): Promise<number> {
    const { rows } = await client.query<{ available: number }>(
      `SELECT GREATEST(
          COALESCE((SELECT quantity FROM inventory.stock_levels
                     WHERE warehouse_id = $1 AND sku = $2 AND location_id = $3), 0)
          - COALESCE((SELECT SUM(quantity)::integer FROM inventory.stock_reservations
                       WHERE warehouse_id = $1 AND sku = $2 AND location_id = $3
                         AND status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > now())), 0),
          0
        )::integer AS available`,
      [warehouseId, sku, locationId],
    );
    return rows[0]!.available;
  }

  private matches(existing: StockReservation, input: ReserveStockInput): boolean {
    return (
      existing.warehouseId === input.warehouseId &&
      existing.sku === input.sku &&
      existing.locationId === input.locationId &&
      existing.quantity === input.quantity &&
      existing.referenceType === input.referenceType &&
      existing.referenceId === input.referenceId &&
      existing.expiresAt?.getTime() === (input.expiresAt ?? null)?.getTime()
    );
  }

  private async lockStockKeys(
    client: PoolClient,
    keys: Array<{ warehouseId: string; sku: string; locationId: string }>,
  ) {
    const unique = new Map(
      keys.map((item) => [JSON.stringify([item.warehouseId, item.sku, item.locationId]), item]),
    );
    const sortedKeys = [...unique.keys()].sort();
    if (sortedKeys.length > 0) {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended(key, 0))
           FROM unnest($1::text[]) AS lock_keys(key)
          ORDER BY key`,
        [sortedKeys],
      );
    }
  }

  private async withTransaction<T>(
    transaction: DatabaseTransaction,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    if (transaction) return work(transaction);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
