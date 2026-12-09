import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Transpile the small dependency graph without a browser or new dependency.
const compile = (path, imports = {}) => {
  let code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const [name, url] of Object.entries(imports)) code = code.replace(JSON.stringify(name), JSON.stringify(url));
  return "data:text/javascript;base64," + Buffer.from(code).toString("base64");
};
const dates = compile("../src/utils/dateTime.ts");
const { dutyStageInstants, stageFallsOnDate, shiftCallDate, withinClosedDutyRetryWindow, canOfferRecoveredCheckoutRetry } = await import(compile("../src/utils/scheduledCallDates.ts", {"./dateTime": dates}));
const day = "2026-12-05";
const visible = (date, start, end) => Object.entries(dutyStageInstants(date, start, end)).filter(([, instant]) => stageFallsOnDate(instant, day)).map(([stage]) => stage);
test("previous overnight duty shows only checkout", () => assert.deepEqual(visible("2026-12-04", "20:00", "08:00"), ["check_out"]));
test("same day duty shows both stages", () => assert.deepEqual(visible(day, "08:00", "20:00"), ["check_in", "check_out"]));
test("overnight duty starting today shows only check-in", () => assert.deepEqual(visible(day, "8:00 PM", "8:00 AM"), ["check_in"]));
test("tomorrow duty is not shown", () => assert.deepEqual(visible("2026-12-06", "08:00", "20:00"), []));
test("explicit timestamps are evaluated in IST", () => assert.deepEqual(visible(day, "2026-12-04T18:29:00Z", "2026-12-04T18:30:00Z"), ["check_out"]));
test("midnight without timezone is local and invalid time is excluded", () => {
  assert.deepEqual(visible(day, "2026-12-05T00:00:00", "25:00"), ["check_in"]);
  assert.equal(shiftCallDate("2027-01-01", -1), "2026-12-31");
});

test("closed-duty retry expires 24 hours after caregiver checkout, not check-in", () => {
  const now = Date.parse("2026-12-08T00:56:00+05:30");
  assert.equal(withinClosedDutyRetryWindow("2026-12-07T00:56:00+05:30", now), true);
  assert.equal(withinClosedDutyRetryWindow("2026-12-07T00:55:59+05:30", now), false);
  assert.equal(withinClosedDutyRetryWindow("2026-12-07T08:00:00+05:30", now), true);
  assert.equal(withinClosedDutyRetryWindow("2026-12-08T08:00:00+05:30", now), true);
  assert.equal(withinClosedDutyRetryWindow(null, now), false);
  assert.equal(withinClosedDutyRetryWindow("invalid", now), false);
});

test("recovered overnight checkout can retry only a confirmed allowlist rejection", () => {
  const now = Date.parse("2026-12-09T09:00:00+05:30");
  const item = {taskId:"task",sessionStatus:"active",taskStatus:"review",latestAttemptStatus:"placement_failed",
    latestAllowlistRejected:true,recoveredCheckoutRetry:true,queueJobStatus:null,activeCallStatus:null,nextCallAt:null};
  const input={item,stage:"check_out",sourceStatus:"completed",scheduledAt:"2026-12-09T08:00:00+05:30",timingChanged:false};
  assert.equal(canOfferRecoveredCheckoutRetry(input,now),true);
  for(const patch of [{stage:"check_in"},{sourceStatus:"cancelled"},{timingChanged:true},
    {scheduledAt:"2026-12-08T08:00:00+05:30"},{scheduledAt:"2026-12-09T20:00:00+05:30"}]){
    assert.equal(canOfferRecoveredCheckoutRetry({...input,...patch},now),false);
  }
  for(const patch of [{recoveredCheckoutRetry:false},{latestAllowlistRejected:false},{sessionStatus:"cancelled"},
    {taskStatus:"confirmed"},{latestAttemptStatus:"timeout_unknown"},{queueJobStatus:"queued"},
    {activeCallStatus:"ringing"},{nextCallAt:"2026-12-09T10:00:00+05:30"}]){
    assert.equal(canOfferRecoveredCheckoutRetry({...input,item:{...item,...patch}},now),false);
  }
});
