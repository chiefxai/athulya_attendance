import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
const compile=(path,imports={})=>{
 let code=ts.transpileModule(readFileSync(new URL(path,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 for(const [name,url] of Object.entries(imports)) code=code.replace(JSON.stringify(name),JSON.stringify(url));
 return "data:text/javascript;base64,"+Buffer.from(code).toString("base64");
};
const {suppressDuplicateDuties,buildAttendanceGroups,buildCaregiverRows,attendanceHighlightForRow,clearAttendanceHighlight}=await import(compile("../src/utils/attendanceGroups.ts",{"./attendanceDuty":compile("../src/utils/attendanceDuty.ts")}));
const duty=(id,patient,manager,caregivers,date="2026-12-06")=>{const schedule={id,patient:{id:patient},careManager:{id:manager},caregivers:caregivers.map(id=>({id,name:id})),date,startTime:"08:00"};return {schedule,caregiverRows:buildCaregiverRows(schedule,[])};};
test("groups same patient and manager across schedules; counts distinct caregivers",()=>{
 const a=duty("s1","p1","m1",["c1","c2"]),b=duty("s2","p1","m1",["c1","c3"]);
 const groups=buildAttendanceGroups([a,b,duty("s3","p2","m1",["c1"]),duty("s4","p1","m2",["c4"])]);
 assert.equal(groups.length,3);
 assert.equal(groups[0].caregiverCount,3);
 assert.deepEqual(groups[0].duties,[a,b]);
 assert.equal(groups[1].caregiverCount,1);
});
test("missing identities do not merge; unassigned is not single caregiver",()=>{
 const groups=buildAttendanceGroups([duty("s1","","m1",[]),duty("s2","","m1",["c1"]),duty("s3","p1","",["c1"]),duty("s4","p1","",["c2"])]);
 assert.equal(groups.length,4);assert.equal(groups[0].caregiverCount,0);
});
test("repeat caregiver duties are preserved without double counting",()=>{
 const groups=buildAttendanceGroups([duty("s1","p1","m1",["c1"]),duty("s2","p1","m1",["c1"])]);
 assert.equal(groups[0].caregiverCount,1);assert.equal(groups[0].duties.length,2);
});
test("mobile groups default expanded; no duplicate detail footer",()=>{
 const source=readFileSync(new URL("../src/pages/AttendanceSchedulesPage.tsx",import.meta.url),"utf8");
 assert.ok(source.includes('useState<Set<string>>(() => new Set())'));
 assert.ok(source.includes('!multiple || !collapsedGroups.has(group.key)'));
 assert.ok(source.includes('aria-expanded={expanded}'));
 assert.ok(source.includes('label="Caregiver assignment"'));
 assert.ok(source.includes('aria-label="Close attendance details"'));
 assert.ok(!source.includes('<DialogActions'));
});

test("same patient, manager and caregiver on different source dates stay separate, including overnight overlap",()=>{
 const previous=duty("s1","p1","m1",["c1"],"2026-12-05");
 previous.schedule.startTime="20:00";previous.schedule.endTime="08:00";
 const today=duty("s2","p1","m1",["c1"],"2026-12-06");
 const extra=duty("s3","p1","m1",["c2"],"2026-12-06");
 const groups=buildAttendanceGroups([previous,today,extra]);
 assert.equal(groups.length,2);
 assert.deepEqual(groups[0].duties,[previous]);
 assert.equal(groups[0].caregiverCount,1);
 assert.deepEqual(groups[1].duties,[today,extra]);
 assert.equal(groups[1].caregiverCount,2);
});
test("date-only and serialized same-day dates group, unknown dates remain separate",()=>{
 const a=duty("a","p1","m1",["c1"],"2026-12-06");
 const b=duty("b","p1","m1",["c2"],"2026-12-06T00:00:00.000Z");
 const c=duty("c","p1","m1",["c1"],null);
 const d=duty("d","p1","m1",["c1"],null);
 const e=duty("e","p1","m1",["c1"],"2026-02-31");
 const groups=buildAttendanceGroups([a,b,c,d,e]);
 assert.equal(groups.length,4);
 assert.deepEqual(groups[0].duties,[a,b]);
});


test("patient hover highlights every visible duty regardless of cancellation or caregiver identity",()=>{
 const cancelled=duty("cancelled","p1","m1",["c1"]);
 const inProgress=duty("active","p1","m1",["c1","c2"]);
 const otherDate=duty("tomorrow","p1","m1",["c1"],"2026-12-07");
 const groups=buildAttendanceGroups([cancelled,inProgress,otherDate]);
 const group=groups[0], active={groupKey:group.key,scheduleId:null,rowKey:null};
 for(const item of group.duties) for(const row of item.caregiverRows){
   assert.deepEqual(attendanceHighlightForRow(active,group.key,item.schedule.id,row.key),{patient:true,schedule:true,caregiver:false,row:true});
 }
 assert.deepEqual(attendanceHighlightForRow(active,groups[1].key,"tomorrow",otherDate.caregiverRows[0].key),{patient:false,schedule:false,caregiver:false,row:false});
});
test("schedule and caregiver hover remain scoped even when staff IDs repeat",()=>{
 const a=duty("s1","p1","m1",["c1","c2"]),b=duty("s2","p1","m1",["c1"]);
 const [group]=buildAttendanceGroups([a,b]);
 const target={groupKey:group.key,scheduleId:"s1",rowKey:null};
 assert.equal(attendanceHighlightForRow(target,group.key,"s1",a.caregiverRows[1].key).row,true);
 assert.equal(attendanceHighlightForRow(target,group.key,"s2",b.caregiverRows[0].key).row,false);
 const caregiver={...target,rowKey:a.caregiverRows[0].key};
 assert.equal(attendanceHighlightForRow(caregiver,group.key,"s1",a.caregiverRows[0].key).row,true);
 assert.equal(attendanceHighlightForRow(caregiver,group.key,"s1",a.caregiverRows[1].key).row,false);
 assert.equal(attendanceHighlightForRow(caregiver,group.key,"s2",b.caregiverRows[0].key).row,false);
 assert.equal(clearAttendanceHighlight(caregiver,target),caregiver);
 assert.equal(clearAttendanceHighlight(caregiver,caregiver),null);
});
test("merged patient cell uses patient-group hover and focus handlers",()=>{
 const source=readFileSync(new URL("../src/pages/AttendanceSchedulesPage.tsx",import.meta.url),"utf8");
 assert.match(source,/rowSpan=\{groupRowCount\}\s+tabIndex=\{0\}\s+onMouseEnter=\{enterPatientGroup\}\s+onMouseLeave=\{leavePatientGroup\}\s+onFocus=\{enterPatientGroup\}\s+onBlur=\{leavePatientGroup\}/);
});

test("removed caregiver history cannot create a current row or increase caregiver counts",()=>{
 const item=duty("s1","p1","m1",["current"]);
 const old={sessionId:"old",employee:{id:"removed",name:"Removed"},updatedAt:"2026-12-06T12:00:00Z"};
 const current={sessionId:"new",employee:{id:"current",name:"Current"},updatedAt:"2026-12-06T12:00:00Z"};
 const rows=buildCaregiverRows(item.schedule,[old,current]);
 assert.equal(rows.length,1);assert.equal(rows[0].caregiver.id,"current");assert.deepEqual(rows[0].records,[current]);
 assert.equal(buildAttendanceGroups([{...item,caregiverRows:rows}])[0].caregiverCount,1);
 const empty=buildCaregiverRows({...item.schedule,caregivers:[]},[old]);
 assert.equal(empty.length,1);assert.equal(empty[0].caregiver,null);assert.deepEqual(empty[0].records,[]);
});


test("continuation date retains verified attendance only for the exact duty",async()=>{
 const {matchingAttendance,unifiedAttendanceStatus}=await import(compile("../src/utils/attendanceDuty.ts"));
 const start="2026-12-07T02:30:00.000Z",end="2026-12-10T02:30:00.000Z";
 const schedule={id:"source",athulyaScheduleId:"SCH1",athulyaSchedulePk:"PK1",date:"2026-12-08",
   patient:{id:"p1"},status:"Completed",startTime:start,endTime:end,
   caregivers:[{id:"c1",timing:{source:"patient_schedule",scheduledStartAt:start,scheduledEndAt:end}}]};
 const verified={sessionId:"verified",assignmentId:"SCH1",athulyaSchedulePk:"PK1",athulyaScheduleDate:"2026-12-07",
   employee:{id:"c1"},patient:{id:"p1"},scheduledStartAt:start,scheduledEndAt:end,
   checkIn:{status:"confirmed",reportedAt:start},checkOut:{status:"scheduled"},sessionStatus:"active",
   stageReasons:{},checkInAttemptCount:1,checkOutAttemptCount:0,updatedAt:"2026-12-07T03:00:00Z"};
 const duplicate={...verified,sessionId:"duplicate",athulyaScheduleDate:"2026-12-08",checkIn:{status:"scheduled"},updatedAt:"2026-12-08T03:00:00Z"};
 const other={...verified,sessionId:"other",scheduledStartAt:"2026-12-06T02:30:00.000Z"};
 const wrongPatient={...verified,sessionId:"wrong",patient:{id:"p2"}};
 const wrongPk={...verified,sessionId:"wrong-pk",athulyaSchedulePk:"PK2"};
 const matched=matchingAttendance(schedule,[verified,duplicate,other,wrongPatient,wrongPk]);
 assert.deepEqual(matched.map(r=>r.sessionId),["verified","duplicate"]);
 assert.equal(buildCaregiverRows(schedule,matched)[0].records[0].sessionId,"verified");
 assert.equal(unifiedAttendanceStatus(schedule,matched,Date.parse("2026-12-08T05:00:00Z")),"in_progress");
 const recurring={...schedule,caregivers:[{id:"c1",timing:{source:"patient_schedule",scheduledStartAt:"2026-12-08T02:30:00.000Z",scheduledEndAt:"2026-12-09T02:30:00.000Z"}}]};
 assert.deepEqual(matchingAttendance(recurring,[verified]),[]);
});

test("patient schedule times appear only in details; mobile close stays below scrollable content",()=>{
 const source=readFileSync(new URL("../src/pages/AttendanceSchedulesPage.tsx",import.meta.url),"utf8");
 const [list,detail]=source.split("<ResizableDetailsDialog open={Boolean(selectedSchedule)}");
 assert.ok(!list.includes("<PatientScheduleTime"));
 assert.ok(list.includes('stage="checkIn"') && list.includes('stage="checkOut"'));
 assert.ok(detail.includes('label="Patient scheduled start (IST)"'));
 assert.ok(detail.includes('label="Patient scheduled end (IST)"'));
 assert.match(detail,/aria-label="Close attendance details"[^>]+display: \{ xs: "none", md: "inline-flex" \}/);
 assert.match(detail,/<\/DialogContent>\s*<DetailsFooter mobileOnly onClose=\{closeDetails\} disabled=\{reviewDecision.isPending\}/);
});

test("exact overnight duplicate duties prefer confirmed original over cancelled or absent attendance",()=>{
 const make=(id,date="2026-12-12",end="08:00",caregiver="E1324",status="Pending")=>{
   const item=duty(id,"80495","m1",[caregiver],date);
   Object.assign(item.schedule,{athulyaScheduleId:id,startTime:"08:00",endTime:end,status});
   return item;
 };
 const original=make("SCH357736"), duplicate=make("SCH366930");
 original.caregiverRows[0].records=[{checkIn:{status:"confirmed"},checkOut:{status:"scheduled"},checkInAttemptCount:1,sessionStatus:"active"}];
 duplicate.caregiverRows[0].records=[{checkIn:{status:"missed"},checkOut:{status:"scheduled"},sessionStatus:"cancelled"}];
 const yesterday=make("SCH357735","2026-12-11"), yesterdayDuplicate=make("SCH366929","2026-12-11");
 yesterday.caregiverRows[0].records=[{checkIn:{status:"confirmed"},checkOut:{status:"review"},checkInAttemptCount:1,checkOutAttemptCount:3,sessionStatus:"cancelled"}];
 assert.deepEqual(suppressDuplicateDuties([duplicate,original,yesterdayDuplicate,yesterday]),[original,yesterday]);
 const differentTime=make("SCH-different","2026-12-12","20:00"), differentCaregiver=make("SCH-other","2026-12-12","08:00","E9999");
 const cancelled=make("SCH-cancelled","2026-12-12","08:00","E1324","Cancelled");
 const missing=make("SCH-missing");missing.schedule.endTime=null;
 assert.deepEqual(suppressDuplicateDuties([original,differentTime,differentCaregiver,cancelled,missing]),[original,differentTime,differentCaregiver,cancelled,missing]);
});
