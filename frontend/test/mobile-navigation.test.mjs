import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
const code=ts.transpileModule(readFileSync(new URL("../src/utils/mobileNavigation.ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {navigationMatches,splitMobileNavigation}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
test("role-filtered mobile tabs retain every visible route without duplicates",()=>{
 const admin=["/","/care-managers","/staff","/patients","/attendance","/scheduled-calls","/settings/calling","/mock-schedules"].map(path=>({path}));
 const {primary,more}=splitMobileNavigation(admin);
 assert.deepEqual(primary.map(x=>x.path),["/","/attendance","/scheduled-calls","/staff"]);
 assert.equal(primary.length+more.length,admin.length);
 assert.equal(new Set([...primary,...more].map(x=>x.path)).size,admin.length);
 const manager=splitMobileNavigation(admin.filter(x=>["/","/attendance","/staff","/patients"].includes(x.path)));
 assert.deepEqual(manager.primary.map(x=>x.path),["/","/attendance","/staff","/patients"]);
 assert.equal(manager.more.length,0);
});
test("active navigation matches nested routes and legacy attendance paths",()=>{
 assert.ok(navigationMatches("/settings/api","/settings/calling"));
 assert.ok(navigationMatches("/schedules","/attendance"));
 assert.ok(navigationMatches("/attendance","/attendance"));
 assert.ok(!navigationMatches("/attendance","/"));
 assert.ok(!navigationMatches("/staff-other","/staff"));
});
