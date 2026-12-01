"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createPostgresPool } = require("../src/infrastructure/database/postgres-pool");

const DATABASE_STARTUP_WAIT_MS = 5 * 60 * 1000;
const DATABASE_RETRY_INTERVAL_MS = 5 * 1000;
const TRANSIENT_DATABASE_ERRORS = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ETIMEDOUT",
  "57P03",
]);

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitForDatabase(pool) {
  const deadline = Date.now() + DATABASE_STARTUP_WAIT_MS;
  let attempt = 0;

  while (true) {
    try {
      await pool.query("SELECT 1");
      if (attempt > 0) console.log("[attendance-migrate] database is ready");
      return;
    } catch (error) {
      if (!TRANSIENT_DATABASE_ERRORS.has(error.code)) throw error;
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new Error(`PostgreSQL did not become ready within ${DATABASE_STARTUP_WAIT_MS / 1000} seconds`, {
          cause: error,
        });
      }
      attempt += 1;
      console.warn(
        `[attendance-migrate] PostgreSQL not ready (attempt ${attempt}, ${error.code}); retrying in ${Math.ceil(Math.min(DATABASE_RETRY_INTERVAL_MS, remainingMs) / 1000)}s`,
      );
      await sleep(Math.min(DATABASE_RETRY_INTERVAL_MS, remainingMs));
    }
  }
}

async function main() {
  const pool = createPostgresPool();
  try {
    await waitForDatabase(pool);
    await pool.query(`CREATE TABLE IF NOT EXISTS service_schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const migrationDir = path.join(__dirname, "..", "migrations");
    const files = (await fs.readdir(migrationDir)).filter((file) => file.endsWith(".sql")).sort();
    for (const file of files) {
      const version = file.replace(/\.sql$/, "");
      const prior = await pool.query("SELECT 1 FROM service_schema_migrations WHERE version=$1", [version]);
      if (prior.rowCount) {
        console.log(`[attendance-migrate] ${version} already applied`);
        continue;
      }
      const sql = await fs.readFile(path.join(migrationDir, file), "utf8");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO service_schema_migrations(version) VALUES ($1)", [version]);
        await client.query("COMMIT");
        console.log(`[attendance-migrate] applied ${version}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("[attendance-migrate] failed", error);
  process.exitCode = 1;
});
