import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const code = ts.transpileModule(readFileSync(new URL("../src/utils/attendanceStagePresentation.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { isAttendanceUnreachable, attendanceStageReviewChip } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
test("exhausted care manager retries have a distinct unreachable chip", () => {
  assert.equal(isAttendanceUnreachable("unresolved", "care_manager_retry_limit_reached"), true);
  assert.deepEqual(attendanceStageReviewChip("unresolved", "care_manager_retry_limit_reached"), { status: "unreachable", labelOverride: "Unreachable" });
});
test("missing phone, blocked calls and unknown unresolved reasons are not unreachable", () => {
  for (const reason of ["care_manager_phone_unavailable", "dev_recipient_not_allowlisted", null]) {
    assert.equal(isAttendanceUnreachable("unresolved", reason), false);
    assert.equal(attendanceStageReviewChip("unresolved", reason).labelOverride, "Review");
  }
});
test("unclear responses and active escalations retain their existing labels", () => {
  assert.equal(attendanceStageReviewChip("review", "care_manager_response_unconfirmed").labelOverride, "Review");
  assert.equal(attendanceStageReviewChip("escalated", "care_manager_retry_limit_reached").labelOverride, "Escalation");
  assert.equal(isAttendanceUnreachable("not_answered", "consecutive_no_answer_limit_reached"), false);
});
