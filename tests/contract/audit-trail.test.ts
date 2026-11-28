import { afterAll } from "vitest";
import pg from "pg";
import { InMemoryAuditTrail, PgAuditTrail } from "../../shared/audit/index.js";
import { auditTrailContract } from "./audit-trail.contract.js";

// In-memory always runs. Postgres runs only with LEDGER_DRIVER=postgres and DATABASE_URL set.
const postgresEnabled = process.env.LEDGER_DRIVER === "postgres";
const pool = postgresEnabled
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL })
  : undefined;

afterAll(async () => {
  await pool?.end();
});

auditTrailContract("InMemoryAuditTrail", () => new InMemoryAuditTrail());

auditTrailContract(
  "PgAuditTrail",
  () => {
    if (!pool) throw new Error("Postgres pool not initialised");
    return new PgAuditTrail(pool);
  },
  { skip: !postgresEnabled },
);
