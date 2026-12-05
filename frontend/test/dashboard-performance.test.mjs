import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
const code=ts.transpileModule(readFileSync(new URL("../src/utils/dashboardPerformance.ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {buildPerformanceGroups}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
const date="2026-12-05";
const duty=(id,branch,managerId,managerName,category)=>({schedule:{id,branch,careManager:{id:managerId,name:managerName}},category});
const a=duty("1","East","m1","Alex","completed"),b=duty("2","East","m2","Alex","attention"),c=duty("3","","","","closed");
const model={selected:[a,b,c],confirmations:[{key:date,duty:a,confirmed:true},{key:date,duty:a,confirmed:true},{key:date,duty:b,confirmed:false},{key:"2026-12-06",duty:b,confirmed:true}]};
test("branch counts match selected duties and only selected date caregiver stages",()=>{
 const groups=buildPerformanceGroups(model,date,"branch"),east=groups[0];assert.equal(east.label,"East");assert.equal(east.total,2);assert.equal(east.completed,1);assert.equal(east.attention,1);assert.equal(east.eligible,3);assert.equal(east.confirmed,2);assert.equal(groups[1].closed,1);
});
test("same-name managers remain distinct and unassigned is explicit",()=>{
 const groups=buildPerformanceGroups(model,date,"manager");assert.equal(groups.length,3);assert.equal(groups.filter(g=>g.label==="Alex").length,2);assert.equal(groups.find(g=>g.key==="unassigned").eligible,0);
});
