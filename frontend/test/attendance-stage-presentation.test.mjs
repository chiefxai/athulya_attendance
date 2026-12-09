import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const code = ts.transpileModule(readFileSync(new URL("../src/utils/attendanceStagePresentation.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { isAttendanceUnreachable, attendanceStageReviewChip, actualAttendanceLabel, closedAttendanceStageStatus, chiefVoiceDisplayText, attendanceTimeDifference, confirmedAttendanceTime, compactAttendanceReviewReason } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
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

test("same displayed attendance minute is omitted, including seconds and offset differences", () => {
  const scheduled = new Date("2026-12-06T08:00:00+05:30");
  assert.equal(actualAttendanceLabel(scheduled, "2026-12-06T08:00:00+05:30"), null);
  assert.equal(actualAttendanceLabel(scheduled, "2026-12-06T02:30:59.999Z"), null);
  assert.equal(actualAttendanceLabel(scheduled, null), null);
});
test("earlier and later actual attendance show time only on the same IST day", () => {
  const scheduled = new Date("2026-12-06T08:00:00+05:30");
  const normalize = text => text.replace(/\s+/g, " ").toUpperCase();
  assert.equal(normalize(actualAttendanceLabel(scheduled, "2026-12-06T07:00:00+05:30")), "7:00 AM");
  assert.equal(normalize(actualAttendanceLabel(scheduled, "2026-12-06T08:15:00+05:30")), "8:15 AM");
  assert.equal(normalize(actualAttendanceLabel(new Date("2026-12-06T18:00:00+05:30"), "2026-12-06T19:00:00+05:30")), "7:00 PM");
});
test("overnight attendance compares full IST dates rather than only clock time", () => {
  const label = actualAttendanceLabel(new Date("2026-12-06T23:30:00+05:30"), "2026-12-06T18:45:00Z");
  assert.match(label, /7 Dec 2026/);
  assert.match(label, /12:15\s*am/i);
  assert.match(actualAttendanceLabel(new Date("2026-12-06T08:00:00+05:30"), "2026-12-07T08:00:00+05:30"), /7 Dec 2026/);
});
test("unknown scheduled time cannot hide the actual date and time", () => {
  assert.match(actualAttendanceLabel(null, "2026-12-06T08:00:00+05:30"), /6 Dec 2026/);
  assert.match(actualAttendanceLabel(new Date("invalid"), "2026-12-06T08:00:00+05:30"), /6 Dec 2026/);
});

test("closed attendance preserves independent verification outcomes and ChiefVoice branding",()=>{
  assert.equal(closedAttendanceStageStatus("unresolved",3,"care_manager_retry_limit_reached"),"unreachable");
  assert.equal(closedAttendanceStageStatus("review",1,"sarvam_result_stage_mismatch"),"needs review");
  assert.equal(closedAttendanceStageStatus("scheduled",0),"call skipped");
  assert.equal(chiefVoiceDisplayText("sarvam_result_stage_mismatch"),"ChiefVoice attendance stage mismatch");
  assert.equal(chiefVoiceDisplayText("sarvam_call_failed"),"ChiefVoice call failed");
});

test("closed missing stage is not misclassified as a skipped call",()=>assert.equal(closedAttendanceStageStatus("not_assigned",0),"time not assigned"));

test("confirmed time is available even when on time, never for an unverified result", () => {
  const due = new Date("2026-12-09T08:00:00+05:30");
  assert.match(confirmedAttendanceTime(due,"confirmed","2026-12-09T08:00:00+05:30"), /8:00\s*am/i);
  assert.match(confirmedAttendanceTime(due,"confirmed","2026-12-09T07:30:00+05:30"), /7:30\s*am/i);
  assert.equal(confirmedAttendanceTime(due,"review","2026-12-09T07:30:00+05:30"),null);
  assert.equal(confirmedAttendanceTime(due,"confirmed",null),null);
  assert.equal(confirmedAttendanceTime(due,"confirmed","invalid"),null);
});
test("minute variance distinguishes late arrival and early departure without changing status", () => {
  const due = new Date("2026-12-09T08:00:00+05:30");
  const early = "2026-12-09T07:30:00+05:30", late = "2026-12-09T08:30:00+05:30";
  assert.deepEqual(attendanceTimeDifference(due,early,"checkIn"),{label:"30 min early",attention:false,color:"success.main"});
  assert.deepEqual(attendanceTimeDifference(due,late,"checkIn"),{label:"30 min late",attention:true,color:"error.main"});
  assert.deepEqual(attendanceTimeDifference(due,early,"checkOut"),{label:"30 min early",attention:true,color:"error.main"});
  assert.deepEqual(attendanceTimeDifference(due,late,"checkOut"),{label:"30 min late",attention:false,color:"text.secondary"});
  assert.deepEqual(attendanceTimeDifference(due,"2026-12-09T02:30:59Z","checkIn"),{label:"On time",attention:false,color:"text.secondary"});
  assert.deepEqual(attendanceTimeDifference(due,"2026-12-09T08:00:00+05:30","checkOut"),{label:"On time",attention:false,color:"text.secondary"});
  assert.equal(attendanceTimeDifference(null,late,"checkIn"),null);
  assert.equal(attendanceTimeDifference(due,"invalid","checkOut"),null);
  assert.deepEqual(attendanceTimeDifference(new Date("2026-12-09T23:30:00+05:30"),"2026-12-10T00:15:00+05:30","checkOut"),{label:"45 min late",attention:false,color:"text.secondary"});
});
test("review reasons are readable and stage specific while preserving technical detail helper", () => {
  assert.equal(compactAttendanceReviewReason("sarvam_result_stage_mismatch","checkIn"),"Reported check-out instead of check-in");
  assert.equal(compactAttendanceReviewReason("sarvam_result_stage_mismatch","checkOut"),"Reported check-in instead of check-out");
  assert.equal(chiefVoiceDisplayText("sarvam_result_stage_mismatch"),"ChiefVoice attendance stage mismatch");
});

test("attendance variance formats hours and minutes readably", () => {
  const due = new Date("2026-12-09T08:00:00+05:30");
  assert.deepEqual(attendanceTimeDifference(due,"2026-12-09T09:30:00+05:30","checkIn"), {label:"1 hr 30 min late",attention:true,color:"error.main"});
});
