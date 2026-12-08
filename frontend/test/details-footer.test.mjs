import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read = path=>readFileSync(new URL("../src/"+path,import.meta.url),"utf8");
test("all detail sidebars share a compact non-scrolling footer",()=>{
 for(const path of ["pages/PatientRecordsPage.tsx","pages/StaffRecordsPage.tsx","pages/CareManagersPage.tsx","pages/ScheduledCallsPage.tsx","pages/OverviewPage.tsx","pages/AttendanceSchedulesPage.tsx","components/CallOperationsDashboard.tsx","components/IntegrationMonitoringDashboard.tsx","components/PerformanceAnalyticsDashboard.tsx","components/DashboardCustomizeDialog.tsx","components/DashboardReportDialog.tsx"]){
  const source=read(path);
  assert.equal((source.match(/<ResizableDetailsDialog\b/g)||[]).length,(source.match(/<DetailsFooter\b/g)||[]).length,path);
 }
 const source=read("components/ResizableDetailsDialog.tsx");
 assert.match(source,/flexShrink:0,flexWrap:"wrap"/);
 assert.match(source,/variant="outlined" color="inherit" size="small"/);
 assert.match(source,/width:"auto",minWidth:76,minHeight:\{xs:44,md:32\}/);
 assert.match(source,/disabled=\{disabled\}/);
 assert.doesNotMatch(source,/fullWidth variant="contained"/);
});
test("profile headers suppress duplicate mobile close and pending operations retain guards",()=>{
 for(const path of ["PatientRecordsPage","StaffRecordsPage","CareManagersPage","ScheduledCallsPage"])
  assert.match(read("pages/"+path+".tsx"),/<DirectoryProfileTitle bottomClose onClose=/);
 assert.match(read("components/DashboardReportDialog.tsx"),/<DetailsFooter onClose=\{onClose\} disabled=\{busy\}/);
 assert.match(read("components/DashboardCustomizeDialog.tsx"),/closeLabel="Cancel"/);
 assert.match(read("pages/AttendanceSchedulesPage.tsx"),/<DetailsFooter mobileOnly onClose=\{closeDetails\} disabled=\{reviewDecision.isPending\}/);
});
