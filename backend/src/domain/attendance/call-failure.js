"use strict";

const NO_ANSWER_FAILURE_CODES = new Set([
  "no_answer",
  "noanswer",
  "no_answer_timeout",
  "no_pickup",
  "no_pick_up",
  "no_pickup_timeout",
  "call_not_answered",
  "not_answered",
  "notanswered",
  "unanswered",
  "busy",
  "user_busy",
  "subscriber_busy",
  // ChiefVoice can fail post-call STT because the call yielded no usable
  // transcript. Attendance is then unverified, so keep it on the retry path.
  "no_transcript_data_error",
  "notranscriptdataerror",
  "recording_transcription_failed",
]);

function isNoAnswerFailureCode(code) {
  const normalized = String(code || "").trim().toLowerCase().replace(/[\s.-]+/g, "_");
  return NO_ANSWER_FAILURE_CODES.has(normalized);
}

function isNoAnswerPlacementError(error) {
  const code = error?.code || error?.failureCode || error?.reason;
  if (isNoAnswerFailureCode(code)) return true;
  const message = String(error?.message || "").trim().toLowerCase();
  return /\b(no answer|not answered|did not answer|unanswered|no pickup|busy)\b/.test(message);
}

module.exports = { isNoAnswerFailureCode, isNoAnswerPlacementError };
