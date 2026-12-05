import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
const code=ts.transpileModule(readFileSync(new URL("../src/utils/reportRange.ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {reportPreset,reportRangeError,csvReportCell,escapeReportHtml}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
test("daily, calendar week and calendar month clipped to today",()=>{
 assert.deepEqual(reportPreset("daily","2026-12-05","2026-12-05"),{from:"2026-12-05",to:"2026-12-05"});
 assert.deepEqual(reportPreset("weekly","2026-12-05","2026-12-05"),{from:"2026-11-30",to:"2026-12-05"});
 assert.deepEqual(reportPreset("weekly","2026-11-29","2026-12-05"),{from:"2026-11-23",to:"2026-11-29"});
 assert.deepEqual(reportPreset("monthly","2024-02-15","2026-12-05"),{from:"2024-02-01",to:"2024-02-29"});
});
test("custom inclusive date validation",()=>{assert.equal(reportRangeError({from:"2026-12-05",to:"2026-12-05"},"2026-12-05"),null);for(const range of [{from:"2026-02-30",to:"2026-03-01"},{from:"2026-12-06",to:"2026-12-06"},{from:"2026-12-05",to:"2026-12-04"},{from:"2024-01-01",to:"2026-12-05"}])assert.ok(reportRangeError(range,"2026-12-05"));});
test("CSV formula injection protection and HTML escaping",()=>{assert.equal(csvReportCell("=1+1"),"\"'=1+1\"");assert.equal(csvReportCell('a"b'),'"a""b"');assert.equal(escapeReportHtml("<script>\"&"),"&lt;script&gt;&quot;&amp;");});
