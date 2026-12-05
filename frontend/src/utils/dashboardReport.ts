import {fetchAttendance,fetchAthulyaSchedules,type AttendanceRecord,type AthulyaSchedule} from "../api/client";
import {buildAttendanceDashboard,dutyCategories,dutyLabels,shiftDashboardDate,type DutyCategory} from "./dashboardAttendance";
import {caregiverMatchesAttendance} from "./attendanceDuty";
import {appDateKey,formatAppDateTime} from "./dateTime";
import {csvReportCell,escapeReportHtml,type ReportRange} from "./reportRange";
export interface ReportRow {id:string;assignment:string;patient:string;caregiver:string;branch:string;start:string;end:string;checkIn:string;checkOut:string;actualIn:string;actualOut:string;status:string;delivery:string;}
export interface DashboardReport {range:ReportRange;generatedAt:string;total:number;categories:{label:string;count:number}[];checkIn:{confirmed:number;total:number};checkOut:{confirmed:number;total:number};rows:ReportRow[];}
const format=(value:Date|string|null|undefined)=>value?formatAppDateTime(value,{day:"2-digit",month:"short",year:"numeric",hour:"numeric",minute:"2-digit",hour12:true}).replace(/\b(am|pm)\b/gi,m=>m.toUpperCase()):"—";
const human=(status:string|undefined)=>status?status.replaceAll("_"," ").replace(/^./,c=>c.toUpperCase()):"Not recorded";
const fields:[keyof ReportRow,string][]=[["assignment","Schedule ID"],["patient","Patient"],["caregiver","Caregiver"],["branch","Branch"],["start","Scheduled start (IST)"],["end","Scheduled end (IST)"],["checkIn","Check-in status"],["actualIn","Actual check-in (IST)"],["checkOut","Check-out status"],["actualOut","Actual check-out (IST)"],["status","Duty status"],["delivery","Backend delivery"]];
export async function loadDashboardReport(range:ReportRange,now:number):Promise<DashboardReport>{
 const schedules:AthulyaSchedule[]=[],records:AttendanceRecord[]=[];
 const fromDate=shiftDashboardDate(range.from,-1),toDate=range.to;
 await Promise.all([
  (async()=>{for(let offset=0;;offset+=500){const batch=await fetchAthulyaSchedules({fromDate,toDate,limit:500,offset});schedules.push(...batch);if(batch.length<500)break;}})(),
  (async()=>{for(let offset=0;;offset+=500){const batch=await fetchAttendance({fromDate,toDate,limit:500,offset,dateMode:"overlap"});records.push(...batch);if(batch.length<500)break;}})()
 ]);
 const model=buildAttendanceDashboard([...new Map(schedules.map(s=>[s.id,s])).values()],[...new Map(records.map(r=>[r.sessionId,r])).values()],range.to,now);
 const duties=model.duties.filter(d=>{const start=appDateKey(d.bounds.start),end=appDateKey(d.bounds.end);return Boolean(start&&end&&start<=range.to&&end>=range.from);});
 const ids=new Set(duties.map(d=>d.schedule.id));
 const stage=(name:"checkIn"|"checkOut")=>{const list=model.confirmations.filter(c=>ids.has(c.duty.schedule.id)&&c.stage===name&&c.key>=range.from&&c.key<=range.to);return {confirmed:list.filter(c=>c.confirmed).length,total:list.length};};
 const counts:Record<DutyCategory,number>={upcoming:0,in_progress:0,completed:0,attention:0,closed:0};
 const rows:ReportRow[]=[];
 for(const duty of duties){
  counts[duty.category]++;
  const caregivers=duty.schedule.caregivers.length?duty.schedule.caregivers:[null];
  caregivers.forEach((caregiver,index)=>{
   const record=caregiver?duty.records.filter(r=>caregiverMatchesAttendance(r,caregiver)).sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt))[0]:undefined;
   rows.push({id:duty.schedule.id+":"+index,assignment:duty.schedule.athulyaScheduleId||duty.schedule.athulyaSchedulePk||"—",patient:duty.schedule.patient.name||"—",caregiver:caregiver?(caregiver.name||caregiver.id):"Unassigned",branch:duty.schedule.branch||"—",start:format(duty.bounds.start),end:format(duty.bounds.end),checkIn:human(record?.checkIn.status),checkOut:human(record?.checkOut.status),actualIn:format(record?.checkIn.reportedAt),actualOut:format(record?.checkOut.reportedAt),status:human(duty.status),delivery:human(record?.backendDeliveryStatus)});
  });
 }
 return {range,generatedAt:format(new Date()),total:duties.length,categories:dutyCategories.map(k=>({label:dutyLabels[k],count:counts[k]})),checkIn:stage("checkIn"),checkOut:stage("checkOut"),rows};
}
export function reportCsv(report:DashboardReport){
 return [fields.map(([,label])=>label),...report.rows.map(row=>fields.map(([key])=>row[key]))].map(row=>row.map(csvReportCell).join(",")).join("\r\n");
}
export function downloadReportCsv(report:DashboardReport){
 const url=URL.createObjectURL(new Blob(["\uFEFF",reportCsv(report)],{type:"text/csv;charset=utf-8"}));
 const link=document.createElement("a");link.href=url;link.download="attendance-"+report.range.from+"-"+report.range.to+".csv";document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function reportPrintHtml(report:DashboardReport){
 const e=escapeReportHtml;
 const summary=[{label:"Total duties",count:report.total},...report.categories,{label:"Check-in confirmed",count:report.checkIn.confirmed+" / "+report.checkIn.total},{label:"Check-out confirmed",count:report.checkOut.confirmed+" / "+report.checkOut.total}];
 return "<!doctype html><html lang='en'><head><meta charset='utf-8'><title>Attendance report "+e(report.range.from)+" - "+e(report.range.to)+"</title><style>@page{size:A4 landscape;margin:12mm}*{box-sizing:border-box}body{font:11px system-ui,sans-serif;color:#172b27;margin:18px}h1{font-size:24px;margin:0 0 5px}h2{font-size:15px;margin:18px 0 8px}p{margin:5px 0;color:#475569}.summary{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:14px 0}.metric{border:1px solid #cbd5d1;padding:9px;border-radius:4px;break-inside:avoid}.metric b{display:block;font-size:18px}table{width:100%;border-collapse:collapse;font-size:9px;table-layout:fixed}thead{display:table-header-group}th,td{padding:6px 4px;border:1px solid #d4dcd8;vertical-align:top;overflow-wrap:anywhere}th{background:#e9f1ed;text-align:left}tr{break-inside:avoid}button{padding:8px 12px;margin:0 0 12px;cursor:pointer} @media print{body{margin:0}button{display:none}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}}</style></head><body><button id='print' type='button'>Print / Save as PDF</button><h1>ATHULYA AI | Attendance Report</h1><p>"+e(report.range.from)+" to "+e(report.range.to)+" · Asia/Kolkata (IST)</p><p>Generated: "+e(report.generatedAt)+" · Latest recorded status, not a historical snapshot.</p><div class='summary'>"+summary.map(m=>"<div class='metric'>"+e(m.label)+"<b>"+e(m.count)+"</b></div>").join("")+"</div><h2>Duty and caregiver details ("+report.rows.length+" rows)</h2><p>Imported duties overlapping the selected dates; each duty counted once, one detail row per assigned caregiver (or unassigned duty). Confirmation totals use stage scheduled dates.</p><table><thead><tr>"+fields.map(([,label])=>"<th>"+e(label)+"</th>").join("")+"</tr></thead><tbody>"+(report.rows.length?report.rows.map(row=>"<tr>"+fields.map(([key])=>"<td>"+e(row[key])+"</td>").join("")+"</tr>").join(""):"<tr><td colspan='"+fields.length+"'>No duties match this date range.</td></tr>")+"</tbody></table></body></html>";
}
export function openReportPdf(report:DashboardReport){
 const win=window.open("","_blank");
 if(!win)return false;
 try{win.opener=null;win.document.open();win.document.write(reportPrintHtml(report));win.document.close();win.document.getElementById("print")?.addEventListener("click",()=>win.print());win.focus();win.print();return true;}catch{win.close();return false;}
}
