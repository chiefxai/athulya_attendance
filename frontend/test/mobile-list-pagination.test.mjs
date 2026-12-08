import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
const read=path=>readFileSync(new URL("../src/"+path,import.meta.url),"utf8");
const code=ts.transpileModule(read("utils/mobileListPagination.ts"),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {scrollAfterMobilePagination}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
test("mobile pagination scrolls to the page top on the next frame, desktop is unchanged",()=>{
 const frames=[],scrolls=[];
 const original=globalThis.window;
 globalThis.window={requestAnimationFrame:fn=>frames.push(fn),scrollTo:options=>scrolls.push(options)};
 try{
  scrollAfterMobilePagination(false);
  assert.equal(frames.length,0);
  scrollAfterMobilePagination(true);
  assert.equal(frames.length,1);
  assert.equal(scrolls.length,0);
  frames[0]();
  assert.deepEqual(scrolls,[{top:0,left:0,behavior:"auto"}]);
 }finally{if(original===undefined)delete globalThis.window;else globalThis.window=original;}
});
test("all five operational lists opt into sticky search and explicit pagination scrolling",()=>{
 for(const page of ["PatientRecordsPage","StaffRecordsPage","CareManagersPage","AttendanceSchedulesPage","ScheduledCallsPage"]){
  const source=read("pages/"+page+".tsx");
  assert.ok(source.includes("<SearchFilterBar stickyOnMobile"),page);
  assert.equal(source.split("scrollAfterMobilePagination(isMobile)").length-1,2,page);
 }
});
test("mobile sticky toolbar follows measured header height without a clipping scroll ancestor",()=>{
 const ui=read("components/OperationsUI.tsx");
 assert.ok(ui.includes('position: { xs: "sticky", md: "static" }'));
 assert.ok(ui.includes('var(--mobile-header-height, 72px)'));
 assert.ok(read("App.tsx").includes('overflowX: { xs: "clip", md: "hidden" }'));
 assert.match(ui, /operationsListCardSx=\{[^\n]*overflow:\{xs:"visible",md:"hidden"\}/);
 assert.ok(read("pages/CareManagersPage.tsx").includes("<Card sx={operationsListCardSx}>"));
});

test("directory lists share caregiver layout and stack primary name and identifier",()=>{
 for(const page of ["PatientRecordsPage","StaffRecordsPage","CareManagersPage"]){
  const source=read("pages/"+page+".tsx");
  assert.ok(source.includes("<Card sx={operationsListCardSx}>"),page);
  assert.ok(source.includes("<OperationsTable sx={operationsListTableSx}>"),page);
  assert.ok(source.includes("sx={{ minWidth: 850 }}"),page);
  assert.match(source, /<DirectoryNameLink[^\n]*?\/>\s*<Typography variant="caption" color="text.secondary" display="block">/,page);
  assert.ok(source.includes("{query.isLoading && <LinearProgress />}"),page);
  assert.ok(source.includes("sx={operationsListPaginationSx}"),page);
  assert.doesNotMatch(source, /<CardContent sx=\{\{ display: "flex"/,page);
 }
});
