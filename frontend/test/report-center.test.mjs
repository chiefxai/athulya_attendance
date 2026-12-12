import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
const compile=(path,imports={})=>{
 let code=ts.transpileModule(readFileSync(new URL("../src/utils/"+path+".ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 for(const [name,url] of Object.entries(imports))code=code.replace(JSON.stringify(name),JSON.stringify(url));
 return "data:text/javascript;base64,"+Buffer.from(code).toString("base64");
};
const dates=compile("dateTime"),duty=compile("attendanceDuty"),presentation=compile("attendanceStagePresentation");
const dashboard=compile("dashboardAttendance",{"./dateTime":dates,"./attendanceDuty":duty});
const model=compile("reportModel",{"./dateTime":dates,"./attendanceDuty":duty,"./dashboardAttendance":dashboard,"./attendanceStagePresentation":presentation});
const {buildReport,buildReportStages,defaultReportOptions,classifyReportStage,varianceMinutes}=await import(model);
const workbook=compile("reportWorkbook");
const {reportWorkbook}=await import(workbook);
const {reportCsv,reportPrintHtml,reportTables}=await import(compile("reportExport",{"./reportRange":compile("reportRange"),"./reportWorkbook":workbook}));
const range={from:"2026-12-06",to:"2026-12-06"},now=Date.parse("2026-12-06T12:00:00+05:30");
const schedule={id:"one",athulyaScheduleId:"S1",athulyaSchedulePk:"PK1",patient:{name:"Patient & <name>",id:"P1"},careManager:{name:"Manager",id:"M1"},branch:"Chennai",service:"Nursing",date:"2026-12-05",startTime:"20:00",endTime:"08:00",status:"active",caregivers:[{id:"C1",name:"A"},{id:"C2",name:"B"}]};
const record={sessionId:"R1",assignmentId:"S1",employee:{id:"C1",name:"A"},scheduledStartAt:"2026-12-05T20:00:00+05:30",scheduledEndAt:"2026-12-06T08:00:00+05:30",checkIn:{status:"confirmed",reportedAt:"2026-12-05T20:00:00+05:30"},checkOut:{status:"confirmed",reportedAt:"2026-12-06T07:00:00+05:30"},stageReasons:{checkIn:null,checkOut:null},sessionStatus:"completed",metadata:{athulyaSchedulePk:"PK1"},updatedAt:"2026-12-06T09:00:00+05:30",checkInAttemptCount:1,checkOutAttemptCount:1,checkInCareManagerAttemptCount:0,checkOutCareManagerAttemptCount:0,backendDeliveryStatus:"synced"};
const source={schedules:[schedule],records:[record]};
test("overnight checkout counts separately for each caregiver",()=>{
 const r=buildReport(source,range,defaultReportOptions,now);
 assert.equal(r.metrics[0].value,1);
 assert.equal(r.stages[0].total,0);
 assert.equal(r.stages[1].total,2);
 assert.equal(r.stages[1].confirmed,1);
 assert.equal(r.stages[1].eligible,2);
 assert.equal(r.tables.find(t=>t.name==="Check-out").rows.length,2);
 assert.equal(r.tables.find(t=>t.name==="Check-in").rows.length,0);
});
test("stage filters, caregiver and branch scope apply to preview data",()=>{
 const r=buildReportStages(source,range,{...defaultReportOptions,stage:"checkOut",outStatus:"Completed",caregiver:"C1",branch:"Chennai"},now);
 assert.equal(r.length,1);assert.equal(r[0].variance,-60);
 assert.equal(buildReportStages(source,range,{...defaultReportOptions,inStatus:"Completed"},now).length,0);
 assert.equal(buildReportStages(source,range,{...defaultReportOptions,branch:"Other"},now).length,0);
});
test("unreachable is not generic review and closed does not override verified",()=>{
 assert.equal(classifyReportStage("unresolved","care_manager_retry_limit_reached",false,true,null,3,now),"Unreachable");
 assert.equal(classifyReportStage("unresolved","care_manager_phone_unavailable",false,true,null,0,now),"Review");
 assert.equal(classifyReportStage("confirmed",null,true,true,null,1,now),"Completed");
 assert.equal(classifyReportStage("scheduled",null,true,true,null,0,now),"Closed");
 const r=buildReport({schedules:[{...schedule,status:"completed"}],records:[]},range,defaultReportOptions,now);
 assert.equal(r.stages[1].eligible,2);
});
test("variance is in whole minutes with timezone offsets",()=>{
 assert.equal(varianceMinutes(new Date("2026-12-06T08:00:00+05:30"),"2026-12-06T02:30:59Z"),0);
 assert.equal(varianceMinutes(null,"2026-12-06T02:30:00Z"),null);
});
test("all export formats share selected report tables; CSV and HTML escape imported values",()=>{
 const r=buildReport(source,range,defaultReportOptions,now);
 assert.ok(reportCsv(r).includes("Check-out"));
 assert.ok(reportPrintHtml(r).includes("Patient &amp; &lt;name&gt;"));
 assert.ok(reportTables(r).some(t=>t.name==="Stage summary"));
 const file=reportWorkbook([{name:"Summary",columns:["Text","Count"],rows:[["=1+1",42],["<script>",1]]}]);
 const v=new DataView(file.buffer);assert.equal(v.getUint32(0,true),0x04034b50);
 const parts=new Map();let pos=0;
 while(v.getUint32(pos,true)===0x04034b50){const len=v.getUint32(pos+18,true),nameLen=v.getUint16(pos+26,true),extraLen=v.getUint16(pos+28,true);const start=pos+30+nameLen+extraLen;const name=new TextDecoder().decode(file.slice(pos+30,pos+30+nameLen));parts.set(name,new TextDecoder().decode(file.slice(start,start+len)));pos=start+len;}
 const sheet=parts.get("xl/worksheets/sheet1.xml");assert.ok(sheet.includes('t="inlineStr"'));assert.ok(sheet.includes("=1+1"));assert.ok(!sheet.includes("<f>"));assert.ok(sheet.includes("&lt;script&gt;"));assert.ok(sheet.includes("<v>42</v>"));assert.ok(sheet.includes("autoFilter"));
 assert.equal(v.getUint32(file.length-22,true),0x06054b50);
});
