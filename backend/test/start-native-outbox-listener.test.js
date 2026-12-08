"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { assertDevListenerEnv } = require("../src/workers/start-native-outbox-listener");
const valid = {
  ENVIRONMENT: "dev", NATIVE_TASKS_ENABLED: "true",
  DEV_OUTBOX_LISTENER_ENABLED: "true",
  DATABASE_URL: "postgresql://example.invalid/attendance_calls_dev",
  GOOGLE_CLOUD_PROJECT: "chief-voice-515315"
};
test("standalone listener is fail-closed outside explicitly enabled Dev", () => {
  assert.doesNotThrow(() => assertDevListenerEnv(valid));
  for (const key of Object.keys(valid)) {
    assert.throws(() => assertDevListenerEnv({ ...valid, [key]: "" }), /explicit Dev activation/);
  }
  for (const environment of ["qa", "prod"]) {
    assert.throws(() => assertDevListenerEnv({ ...valid, ENVIRONMENT: environment }), /explicit Dev activation/);
  }
});
