import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read = path => readFileSync(new URL("../src/"+path,import.meta.url),"utf8");
const component = read("components/ResponsiveCallHistory.tsx");
const page = read("pages/AttendanceSchedulesPage.tsx");
test("call history measures actual drawer width and gives each pane independent scrolling",()=>{
 assert.match(component,/ResizeObserver\(measure\)/);
 assert.match(component,/element\.clientWidth>=CALL_HISTORY_SPLIT_MIN_WIDTH/);
 assert.match(component,/gridTemplateColumns:wide\?/);
 assert.match(component,/overflowY:"auto"/);
 assert.match(component,/ref=\{list\} role="region"/);
 assert.match(component,/ref=\{details\} role="region"/);
 assert.match(component,/\[\.\.\.timeline\]\.reverse\(\)/);
});
test("mobile navigation keeps the list mounted and restores list and outer scroll and focus",()=>{
 assert.match(component,/!wide && detailOpen && Boolean\(selected\)/);
 assert.match(component,/display:mobileDetails\?"none":"flex"/);
 assert.match(component,/savedPosition\.current=\{list:list\.current\?\.scrollTop/);
 assert.match(component,/list\.current\.scrollTop=savedPosition\.current\.list/);
 assert.match(component,/scroller\.scrollTop=savedPosition\.current\.outer/);
 assert.match(component,/button\.dataset\.callId===savedPosition\.current\.id/);
 assert.match(component,/Back to call history/);
});
test("evidence unmounts when leaving mobile details and remounts for each attempt",()=>{
 assert.match(component,/\(wide\|\|mobileDetails\)&&<Stack/);
 assert.match(component,/showEvidence\?<Box key=\{selectedId\}>\{evidence\}/);
 assert.match(component,/details\.current\.scrollTop=0/);
 assert.match(page,/<ResponsiveCallHistory/);
 assert.match(page,/key=\{JSON\.stringify\(\[detailRecord\?\.sessionId,callStage,recipientFilter\]\)\}/);
 assert.match(page,/<CallEvidence key=\{selectedCall\.attempt\.id\}/);
 assert.match(page,/CallRecording sessionId=\{sessionId\} attemptId=\{attempt\.id\}/);
});
