import { afterAll } from "vitest";
import pg from "pg";
import { InMemoryInboundRepository } from "../../modules/inbound/infrastructure/in-memory-inbound-repository.js";
import { PgInboundRepository } from "../../modules/inbound/infrastructure/pg-inbound-repository.js";
import { inboundRepositoryContract } from "./inbound-repository.contract.js";

// In-memory always runs. Postgres runs only with LEDGER_DRIVER=postgres and DATABASE_URL set.
const postgresEnabled = process.env.LEDGER_DRIVER === "postgres";
const pool = postgresEnabled
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : undefined;

afterAll(async () => {
  await pool?.end();
});

inboundRepositoryContract("InMemoryInboundRepository", () => new InMemoryInboundRepository());

inboundRepositoryContract(
  "PgInboundRepository",
  () => {
    if (!pool) throw new Error("Postgres pool not initialised");
    return new PgInboundRepository(pool);
  },
  { skip: !postgresEnabled },
);
