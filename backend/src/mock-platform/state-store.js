"use strict";

const { Pool } = require("pg");
const { createPostgresPool } = require("../infrastructure/database/postgres-pool");

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createMockStateStore({
  databaseUrl = process.env.DATABASE_URL,
  stateKey = process.env.MOCK_PLATFORM_STATE_KEY || process.env.DEFAULT_ORGANIZATION_ID || "default",
  initialState,
  pool: suppliedPool = null,
  PoolType = Pool,
}) {
  if (typeof initialState !== "function") throw new TypeError("initialState must be a function");
  const pool = suppliedPool || (databaseUrl ? (PoolType === Pool ? createPostgresPool({ connectionString: databaseUrl, max: 2 }) : new PoolType({ connectionString: databaseUrl, max: 2 })) : null);
  let memoryState = initialState();

  async function ensureRow(client) {
    await client.query(
      `INSERT INTO mock_platform_state (state_key, payload)
       VALUES ($1, $2::jsonb) ON CONFLICT (state_key) DO NOTHING`,
      [stateKey, JSON.stringify(initialState())],
    );
  }

  return {
    async read() {
      if (!pool) return clone(memoryState);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await ensureRow(client);
        const { rows } = await client.query("SELECT payload FROM mock_platform_state WHERE state_key=$1", [stateKey]);
        await client.query("COMMIT");
        return rows[0]?.payload || initialState();
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },

    async mutate(mutator) {
      if (typeof mutator !== "function") throw new TypeError("mutator must be a function");
      if (!pool) {
        const result = await mutator(memoryState);
        return result;
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await ensureRow(client);
        const { rows } = await client.query("SELECT payload FROM mock_platform_state WHERE state_key=$1 FOR UPDATE", [stateKey]);
        const state = rows[0]?.payload || initialState();
        const result = await mutator(state);
        await client.query("UPDATE mock_platform_state SET payload=$2::jsonb, updated_at=NOW() WHERE state_key=$1", [stateKey, JSON.stringify(state)]);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },

    async close() {
      if (pool && !suppliedPool) await pool.end();
    },
  };
}

module.exports = { createMockStateStore };
