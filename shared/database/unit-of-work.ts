import type { Pool, PoolClient } from "pg";

export type DatabaseTransaction = PoolClient | null;

export interface UnitOfWork {
  execute<T>(work: (transaction: DatabaseTransaction) => Promise<T>): Promise<T>;
}

export class InMemoryUnitOfWork implements UnitOfWork {
  execute<T>(work: (transaction: DatabaseTransaction) => Promise<T>): Promise<T> {
    return work(null);
  }
}

export class PgUnitOfWork implements UnitOfWork {
  constructor(private readonly pool: Pool) {}

  async execute<T>(work: (transaction: DatabaseTransaction) => Promise<T>): Promise<T> {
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
