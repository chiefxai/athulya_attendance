"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMockStateStore } = require("../src/mock-platform/state-store");

function fakePool(sharedRows) {
  return {
    async connect() {
      let beforeTransaction;
      return {
        async query(sql, values = []) {
          if (sql === "BEGIN") beforeTransaction = new Map(sharedRows);
          else if (sql === "COMMIT") beforeTransaction = null;
          else if (sql === "ROLLBACK") {
            sharedRows.clear();
            for (const [key, value] of beforeTransaction || []) sharedRows.set(key, value);
          } else if (sql.includes("INSERT INTO mock_platform_state")) {
            if (!sharedRows.has(values[0])) sharedRows.set(values[0], JSON.parse(values[1]));
          } else if (sql.startsWith("SELECT payload FROM mock_platform_state")) {
            const state = sharedRows.get(values[0]);
            return { rows: state ? [{ payload: JSON.parse(JSON.stringify(state)) }] : [] };
          } else if (sql.startsWith("UPDATE mock_platform_state")) {
            sharedRows.set(values[0], JSON.parse(values[1]));
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
}

test("mock state is shared between API and worker sidecar instances", async () => {
  const rows = new Map();
  const initialState = () => ({ schedules: [{ schedule_id: "seed" }], submissions: [] });
  const apiStore = createMockStateStore({ stateKey: "dev-org", initialState, pool: fakePool(rows) });
  const workerStore = createMockStateStore({ stateKey: "dev-org", initialState, pool: fakePool(rows) });

  assert.deepEqual((await apiStore.read()).schedules.map(({ schedule_id }) => schedule_id), ["seed"]);
  await apiStore.mutate((state) => state.schedules.push({ schedule_id: "mock-caregiver-test" }));

  assert.deepEqual((await workerStore.read()).schedules.map(({ schedule_id }) => schedule_id), ["seed", "mock-caregiver-test"]);
});

test("failed mock state mutations roll back", async () => {
  const rows = new Map();
  const store = createMockStateStore({ stateKey: "dev-org", initialState: () => ({ schedules: [], submissions: [] }), pool: fakePool(rows) });
  await store.read();

  await assert.rejects(store.mutate((state) => {
    state.schedules.push({ schedule_id: "invalid" });
    throw new Error("reject mutation");
  }), /reject mutation/);
  assert.deepEqual((await store.read()).schedules, []);
});
