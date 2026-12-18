import { afterAll } from "vitest";
import pg from "pg";
import { PgUnitOfWork } from "../../shared/database/index.js";
import { InMemoryOutboundRepository } from "../../modules/outbound/infrastructure/in-memory-outbound-repository.js";
import { PgOutboundRepository } from "../../modules/outbound/infrastructure/pg-outbound-repository.js";
import { outboundRepositoryContract } from "./outbound-repository.contract.js";

const postgresEnabled = process.env.LEDGER_DRIVER === "postgres";
const pool = postgresEnabled
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : undefined;

afterAll(async () => {
  await pool?.end();
});

outboundRepositoryContract("InMemoryOutboundRepository", () => new InMemoryOutboundRepository());

outboundRepositoryContract(
  "PgOutboundRepository",
  () => {
    if (!pool) throw new Error("Postgres pool not initialised");
    return new PgOutboundRepository(pool);
  },
  { skip: !postgresEnabled, ...(pool ? { unitOfWork: new PgUnitOfWork(pool) } : {}) },
);
