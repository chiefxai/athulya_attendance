import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
test("startup loader covers static boot and initial session check without an artificial wait",()=>{
 const app=read("src/App.tsx"),html=read("index.html"),component=read("src/components/StartupLoading.tsx"),css=read("src/startup.css");
 assert.ok(html.includes('class="startup-shell"'));
 assert.ok(html.includes('href="/src/startup.css"'));
 assert.ok(app.includes("if (!authChecked) return <StartupLoading />;"));
 assert.ok(app.includes(".finally(() => setAuthChecked(true))"));
 assert.ok(component.includes("role=\"status\""));
 assert.ok(component.includes("Still connecting to your workspace"));
 assert.ok(component.includes("clearTimeout(timer)"));
 assert.ok(css.includes("prefers-reduced-motion: reduce"));
});
