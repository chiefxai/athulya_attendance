import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
const compile=(path,imports={})=>{
 let code=ts.transpileModule(readFileSync(new URL(path,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 for(const [name,url] of Object.entries(imports)) code=code.replace(JSON.stringify(name),JSON.stringify(url));
 return "data:text/javascript;base64,"+Buffer.from(code).toString("base64");
};
const dates=compile("../src/utils/dateTime.ts");
const duty=compile("../src/utils/attendanceDuty.ts");
const {buildAttendanceDashboard,dashboardDutyCategory}=await import(compile("../src/utils/dashboardAttendance.ts",{"./dateTime":dates,"./attendanceDuty":duty}));
const day="2026-12-05",now=Date.parse(day+"T10:00:00+05:30");
const schedule={id:"one",athulyaScheduleId:"S1",athulyaSchedulePk:"PK1",date:"2026-12-04",startTime:"20:00",endTime:"08:00",status:"active",caregivers:[{id:"C1",name:"A"}]};
const record={sessionId:"R1",assignmentId:"S1",employee:{id:"C1",name:"A"},scheduledStartAt:"2026-12-04T20:00:00+05:30",scheduledEndAt:"2026-12-05T08:00:00+05:30",checkIn:{status:"confirmed"},checkOut:{status:"confirmed"},stageReasons:{},sessionStatus:"completed",metadata:{athulyaSchedulePk:"PK1"},updatedAt:"2026-12-05T09:00:00+05:30"};
test("overnight duty counts once, checkout only on selected date",()=>{const m=buildAttendanceDashboard([schedule],[record],day,now);assert.equal(m.selected.length,1);assert.equal(m.selected[0].category,"completed");assert.deepEqual(m.progress.checkIn,{confirmed:0,total:0});assert.deepEqual(m.progress.checkOut,{confirmed:1,total:1});assert.equal(m.trend[6].checkOuts,1);});
test("source completion remains an unverified call candidate",()=>{const m=buildAttendanceDashboard([{...schedule,status:"completed"}],[],day,now);assert.equal(m.selected[0].category,"attention");assert.equal(m.progress.checkOut.confirmed,0);assert.equal(m.progress.checkOut.total,1);});
test("missing caregiver session remains unconfirmed",()=>{const timing={source:"caregiver_schedule",scheduledStartAt:record.scheduledStartAt,scheduledEndAt:record.scheduledEndAt};const m=buildAttendanceDashboard([{...schedule,caregivers:[{...schedule.caregivers[0],timing},{id:"C2",name:"B",timing}]}],[record],day,now);assert.equal(m.progress.checkOut.total,2);assert.equal(m.progress.checkOut.confirmed,1);assert.equal(m.selected[0].category,"attention");});
test("retry and escalation are attention, not completed",()=>{for(const status of ["retry","retry_scheduled","escalated","unresolved"])assert.equal(dashboardDutyCategory(status),"attention");});
test("unrelated previous duty excluded",()=>{const m=buildAttendanceDashboard([{...schedule,date:"2026-12-03"}],[],day,now);assert.equal(m.selected.length,0);});

test("individual overnight caregiver dates drive checkout counts, not the patient interval",()=>{
 const source={...schedule,date:"2026-12-04",startTime:"08:00",endTime:"20:00",caregivers:[{id:"C1",name:"A",timing:{source:"caregiver_schedule",scheduledStartAt:"2026-12-04T20:00:00+05:30",scheduledEndAt:"2026-12-05T08:00:00+05:30"}}]};
 const result=buildAttendanceDashboard([source],[record],day,now);
 assert.equal(result.selected.length,1);
 assert.deepEqual(result.progress.checkIn,{confirmed:0,total:0});
 assert.deepEqual(result.progress.checkOut,{confirmed:1,total:1});
});
