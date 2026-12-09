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

test("check-in and check-out default to all caregivers and omit a single-caregiver picker",()=>{
 const source=read("pages/AttendanceSchedulesPage.tsx");
 assert.match(source,/\[stageCaregiverKey, setStageCaregiverKey\] = useState\(""\)/);
 assert.match(source,/detailRows.length <= 1 \|\| !detailRows.some\(row => row.key === stageCaregiverKey\) \? detailRows : detailRows.filter/);
 assert.match(source,/\(detailsTab === "check_in" \|\| detailsTab === "check_out"\) && detailRows.length > 1 && <TextField/);
 assert.match(source,/<MenuItem value="">All caregivers<\/MenuItem>/);
 assert.match(source,/visibleStageRows.map\(row =>/);
 assert.match(source,/row.allRecords.find\(record => record.sessionId === stageSessionIds\[row.key\]\)/);
 assert.match(source,/selectDetailRow\(row.key\);setDetailSessionId\(detailRecord.sessionId\);setCallStage\(detailsTab\)/);
 assert.match(source,/setStageCaregiverKey\(""\); setCallStage\(value\)/);
});

test("overview and sync summaries use distinct bordered KPIs and record sections",()=>{
 const source=read("pages/AttendanceSchedulesPage.tsx");
 const overview=source.split('{detailsTab === "overview" && <>}')[1] || source.split('{detailsTab === "overview" && <>')[1];
 const overviewTab=overview.split('{(detailsTab === "check_in" || detailsTab === "check_out") && <>')[0];
 const sync=source.split('{detailsTab === "sync" && <>')[1];
 assert.match(overviewTab,/aria-label="Attendance summary"/);
 assert.equal((overviewTab.match(/<DetailMetric bordered /g)||[]).length,3);
 assert.match(overviewTab,/<Card component="section" key=\{row.key\} variant="outlined"/);
 assert.match(overviewTab,/borderLeft:isIn\?"none":"1px solid"/);
 assert.match(sync,/aria-label="Submission summary"/);
 assert.equal((sync.match(/<DetailMetric bordered /g)||[]).length,3);
 assert.match(sync,/Submission history/);
 assert.match(sync,/<Card component="section" key=\{event.id\} variant="outlined"/);
 assert.match(source,/bordered\?\{border:"1px solid",borderColor:"divider"/);
});
