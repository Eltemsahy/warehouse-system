import type { Pool, PoolClient } from "pg";
import { insertOutboxEvents } from "../../../shared/events/index.js";
import { newId, type DomainEvent } from "../../../shared/kernel/index.js";
import type { StockLedger } from "../application/ports.js";
import type { StockMovement } from "../domain/stock-movement.js";
import {
  InsufficientAvailableStockError,
  InsufficientStockError,
  ReservationConflictError,
  ReservationNotFoundError,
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
  reference_type, reference_id, created_at, created_by, expires_at, released_at, released_by,
  consumed_at`;

export class PgStockLedger implements StockLedger {
  constructor(private pool: Pool) {}

  async append(movements: StockMovement[], events: readonly DomainEvent[] = []): Promise<void> {
    if (movements.length === 0 && events.length === 0) return;

    // Fixed lock order (warehouse, sku, location) so concurrent transfers can't deadlock.
    const ordered = [...movements].sort(
      (a, b) =>
        a.warehouseId.localeCompare(b.warehouseId) ||
        a.sku.localeCompare(b.sku) ||
        a.locationId.localeCompare(b.locationId),
    );

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Stored first, inside the same transaction: a rejected movement below rolls it back.
      await insertOutboxEvents(client, events);
      for (const m of ordered) {
        await client.query(
          `INSERT INTO inventory.stock_movements
             (id, warehouse_id, sku, location_id, quantity_delta, type, reason, reference_id, occurred_at,
              created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            m.id,
            m.warehouseId,
            m.sku,
            m.locationId,
            m.quantityDelta,
            m.type,
            m.reason ?? null,
            m.referenceId ?? null,
            m.occurredAt,
            m.createdBy ?? null,
          ],
        );
        // Update first: the CHECK (quantity >= 0) is then evaluated on the RESULTING balance.
        // An upsert would test the proposed row (e.g. -4) before resolving the conflict.
        const upd = await client.query<{ quantity: number }>(
          `UPDATE inventory.stock_levels
              SET quantity = quantity + $4, version = version + 1
            WHERE warehouse_id = $1 AND sku = $2 AND location_id = $3
            RETURNING quantity`,
          [m.warehouseId, m.sku, m.locationId, m.quantityDelta],
        );
        let quantity: number;
        if (upd.rowCount === 0) {
          // No row yet: a negative first movement is a genuine overdraft.
          if (m.quantityDelta < 0) throw new InsufficientStockError();
          const inserted = await client.query<{ quantity: number }>(
            `INSERT INTO inventory.stock_levels (warehouse_id, sku, location_id, quantity)
             VALUES ($1,$2,$3,$4)
             ON CONFLICT (warehouse_id, sku, location_id) DO UPDATE
               SET quantity = inventory.stock_levels.quantity + EXCLUDED.quantity,
                   version  = inventory.stock_levels.version + 1
             RETURNING quantity`,
            [m.warehouseId, m.sku, m.locationId, m.quantityDelta],
          );
          quantity = inserted.rows[0]!.quantity;
        } else {
          quantity = upd.rows[0]!.quantity;
        }
        if (m.quantityDelta < 0)
          await this.assertAvailable(client, m.warehouseId, m.sku, m.locationId, quantity);
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      if ((e as { code?: string }).code === CHECK_VIOLATION) throw new InsufficientStockError();
      throw e;
    } finally {
      client.release();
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

  async reserve(input: ReserveStockInput): Promise<StockReservation> {
    validateReserveStockInput(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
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
        await client.query("COMMIT");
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
      await client.query("COMMIT");
      return toReservation(rows[0]!);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async releaseReservation(id: string, by: string | null = null): Promise<StockReservation> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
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
        await client.query("COMMIT");
        return toReservation(updated[0]!);
      }
      await client.query("COMMIT");
      return toReservation(row);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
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
}
