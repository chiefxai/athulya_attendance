import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
const compile=(path,imports={})=>{
 let code=ts.transpileModule(readFileSync(new URL(path,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 for(const [name,url] of Object.entries(imports)) code=code.replace(JSON.stringify(name),JSON.stringify(url));
 return "data:text/javascript;base64,"+Buffer.from(code).toString("base64");
};
const {buildAttendanceGroups,buildCaregiverRows,attendanceHighlightForRow,clearAttendanceHighlight}=await import(compile("../src/utils/attendanceGroups.ts",{"./attendanceDuty":compile("../src/utils/attendanceDuty.ts")}));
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
