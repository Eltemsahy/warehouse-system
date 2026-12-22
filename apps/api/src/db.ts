import { attachDatabasePool } from "@vercel/functions";
import pg from "pg";
import { config } from "./config.js";

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL });
attachDatabasePool(pool);
