import {csvReportCell,escapeReportHtml} from "./reportRange";
import {reportWorkbook} from "./reportWorkbook";
import type {DashboardReport,ReportTable} from "./reportModel";
export type ReportFormat="xlsx"|"pdf"|"csv";
export function reportTables(report:DashboardReport):ReportTable[]{
 return [{name:"Report information",columns:["Field","Value"],rows:[["Report",report.title],["From (IST)",report.range.from],["To (IST)",report.range.to],["Generated",report.generatedAt],["Scope",report.scope],...report.notes.map(n=>["Note",n]),...report.tables.filter(t=>t.note).map(t=>[t.name+" note",t.note!])]},...(report.summary?[{name:"Summary",columns:["Metric","Value"],rows:report.metrics.map(m=>[m.label,m.value])}]:[]),...report.tables];
}
export function reportCsv(report:DashboardReport){
 const tables=reportTables(report);
 const columns=[...new Set(tables.flatMap(t=>t.columns))];
 return [["Section",...columns],...tables.flatMap(t=>t.rows.map(r=>[t.name,...columns.map(c=>{const i=t.columns.indexOf(c);return i<0?"":r[i];})]))].map(row=>row.map(csvReportCell).join(",")).join("\r\n");
}
const filename=(r:DashboardReport)=>r.title.toLowerCase().replaceAll(/[^a-z0-9]+/g,"-")+"-"+r.range.from+"-"+r.range.to;
function download(blob:Blob,name:string){
 const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function downloadReport(report:DashboardReport,format:Exclude<ReportFormat,"pdf">){
 if(format==="xlsx")download(new Blob([reportWorkbook(reportTables(report))],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}),filename(report)+".xlsx");
 else download(new Blob(["\uFEFF",reportCsv(report)],{type:"text/csv;charset=utf-8"}),filename(report)+".csv");
}
export function reportPrintHtml(report:DashboardReport){
 const e=escapeReportHtml;
 const chart=report.charts?report.stages.map(s=>'<div class="chart"><h3>'+e(s.name)+' · '+s.confirmed+' / '+s.eligible+' eligible confirmed</h3><div class="bar"><span style="width:'+(s.eligible?Math.min(100,100*s.confirmed/s.eligible):0)+'%"></span></div></div>').join(""):"";
 const tables=report.tables.map(t=>"<section><h2>"+e(t.name)+"</h2>"+(t.note?"<p>"+e(t.note)+"</p>":"")+"<table><thead><tr>"+t.columns.map(c=>"<th>"+e(c)+"</th>").join("")+"</tr></thead><tbody>"+(t.rows.length?t.rows.map(r=>"<tr>"+r.map(c=>"<td>"+e(c)+"</td>").join("")+"</tr>").join(""):"<tr><td colspan='"+t.columns.length+"'>No matching records</td></tr>")+"</tbody></table></section>").join("");
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>'+e(report.title)+'</title><style>@page{size:A4 landscape;margin:12mm}*{box-sizing:border-box}body{font:11px system-ui,sans-serif;color:#17253b;margin:18px}h1{font-size:25px;margin:0 0 6px}h2{font-size:15px;margin:18px 0 6px;break-after:avoid}h3{font-size:12px}p{margin:5px 0;color:#475569;overflow-wrap:anywhere}.brand{border-bottom:3px solid #1557c0;padding-bottom:10px;color:#1557c0;font-weight:800;font-size:18px}.metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:14px 0}.metric{border:1px solid #d5deec;padding:9px;border-radius:4px;break-inside:avoid}.metric b{display:block;font-size:18px}.chart{break-inside:avoid}.bar{height:9px;background:#e8edf3;border-radius:4px;overflow:hidden}.bar span{display:block;background:#178264;height:100%}table{width:100%;border-collapse:collapse;font-size:9px;table-layout:fixed}thead{display:table-header-group}th,td{padding:5px 4px;border:1px solid #d6deea;vertical-align:top;overflow-wrap:anywhere}th{background:#e9efff;text-align:left}tr{break-inside:avoid}button{margin-bottom:12px;padding:8px 12px;cursor:pointer}footer{border-top:1px solid #d6deea;margin-top:20px;padding-top:8px;color:#64748b}@media print{body{margin:0}button{display:none}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}}</style></head><body><button id="print" type="button">Print / Save as PDF</button><div class="brand">ATHULYA AI · OPERATIONS &amp; ATTENDANCE</div><h1>'+e(report.title)+'</h1><p>'+e(report.range.from)+' to '+e(report.range.to)+' · IST</p><p>'+e(report.scope)+'</p><p>Generated: '+e(report.generatedAt)+'</p>'+report.notes.map(n=>"<p>"+e(n)+"</p>").join("")+(report.summary?'<div class="metrics">'+report.metrics.map(m=>'<div class="metric">'+e(m.label)+'<b>'+e(m.value)+'</b></div>').join("")+'</div>':"")+chart+tables+'<footer>ATHULYA AI · Confidential</footer></body></html>';
}
export function openReportPdf(report:DashboardReport){
 const win=window.open("","_blank");if(!win)return false;
 try{win.opener=null;win.document.open();win.document.write(reportPrintHtml(report));win.document.close();win.document.getElementById("print")?.addEventListener("click",()=>win.print());win.focus();win.print();return true;}catch{win.close();return false;}
}
