import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read=path=>readFileSync(new URL("../src/"+path,import.meta.url),"utf8");
test("shared detail panel uses flat sections, collapsible secondary information and fixed header/footer",()=>{
 const shared=read("components/ResizableDetailsDialog.tsx");
 assert.match(shared,/export function DetailsSection/);
 assert.match(shared,/component="details"/);
 assert.match(shared,/component="summary"/);
 assert.match(shared,/MuiDialogContent-root/);
 assert.match(shared,/overflowY:"auto"/);
 assert.match(shared,/export function DetailsFooter/);
 for(const page of ["PatientRecordsPage","StaffRecordsPage","CareManagersPage","ScheduledCallsPage","AttendanceSchedulesPage"]){
  const source=read("pages/"+page+".tsx");
  assert.match(source,/<DetailsSection/);
  assert.match(source,/<DetailsAdditional/);
  assert.match(source,/<DetailsFooter/);
 }
});
test("attendance and scheduled calls retain responsive single-attempt evidence",()=>{
 for(const page of ["AttendanceSchedulesPage","ScheduledCallsPage"]){
  const source=read("pages/"+page+".tsx");
  assert.match(source,/<ResponsiveCallHistory/);
  assert.match(source,/CallRecording/);
  assert.match(source,/transcriptOpen/);
 }
 const attendance=read("pages/AttendanceSchedulesPage.tsx");
 assert.match(attendance,/submitAttendanceReviewDecision\(reviewFocus.sessionId/);
 assert.match(attendance,/!isAdmin \? <Alert/);
 assert.match(attendance,/nextCallLabel\(record\?\.stageReasons\[key\]\)/);
});

test("call recipient filters offer only all recipients, caregiver and care manager",()=>{
 for(const page of ["AttendanceSchedulesPage","ScheduledCallsPage"]){
  const source=read("pages/"+page+".tsx");
  const filter=source.slice(source.indexOf('label="Call recipient"')).split("</TextField>")[0];
  assert.deepEqual([...filter.matchAll(/<MenuItem value="([^"]+)"/g)].map(match=>match[1]),["all","employee","care_manager"]);
 }
});
