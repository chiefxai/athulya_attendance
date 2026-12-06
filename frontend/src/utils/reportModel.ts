import type { AttendanceRecord, AthulyaSchedule, CallAnalyticsAttempt, IntegrationDeliveryRecord } from "../api/client";
import { buildAttendanceDashboard, dutyCategories, dutyLabels } from "./dashboardAttendance";
import { caregiverMatchesAttendance } from "./attendanceDuty";
import { appDateKey, formatAppDateTime } from "./dateTime";
import { isAttendanceUnreachable } from "./attendanceStagePresentation";
import type { ReportRange } from "./reportRange";

export const reportTypes = [
  ["attendance","Attendance report"],["exceptions","Exception report"],["caregiver","Caregiver performance"],
  ["manager","Care manager performance"],["branch","Branch performance"],["calls","Call performance"],
  ["integration","Integration delivery"],["all","Comprehensive report"],
] as const;
export type ReportType = typeof reportTypes[number][0];
export const stageStatuses = ["Completed","Upcoming","Calling / Processing","Delayed","Retry","Review","Escalation","Unreachable","Not answered","Not attempted","Unassigned","Closed","Other"] as const;
export type StageStatus = typeof stageStatuses[number];
export type ReportStage = "both"|"checkIn"|"checkOut";
export interface ReportOptions {
  type:ReportType; stage:ReportStage; branch:string; manager:string; caregiver:string; inStatus:string; outStatus:string;
  summary:boolean; details:boolean; charts:boolean; variance:boolean; attempts:boolean; integration:boolean; ids:boolean;
}
export const defaultReportOptions:ReportOptions={type:"attendance",stage:"both",branch:"",manager:"",caregiver:"",inStatus:"",outStatus:"",summary:true,details:true,charts:true,variance:true,attempts:true,integration:true,ids:true};
export type Cell=string|number;
export interface ReportTable {name:string;columns:string[];rows:Cell[][];note?:string}
export interface StageSummary {name:string;total:number;eligible:number;confirmed:number;counts:{label:StageStatus;count:number}[]}
export interface DashboardReport {title:string;range:ReportRange;generatedAt:string;scope:string;notes:string[];tables:ReportTable[];metrics:{label:string;value:Cell}[];stages:StageSummary[];charts:boolean;summary:boolean}
export interface ReportSource {schedules:AthulyaSchedule[];records:AttendanceRecord[]}
export const includesAttendance=(type:ReportType)=>type!=="calls"&&type!=="integration";
export const includesCalls=(type:ReportType)=>type==="calls"||type==="all";
export const includesDelivery=(type:ReportType)=>type==="integration"||type==="all";
export const orgWide=(type:ReportType)=>includesCalls(type)||includesDelivery(type);
export const format=(value:Date|string|null|undefined)=>value?formatAppDateTime(value,{day:"2-digit",month:"short",year:"numeric",hour:"numeric",minute:"2-digit",hour12:true}).replace(/\b(am|pm)\b/gi,m=>m.toUpperCase()):"—";
const human=(status:string|null|undefined)=>status?status.replaceAll("_"," ").replace(/^./,c=>c.toUpperCase()):"—";
const inRange=(key:string,range:ReportRange)=>Boolean(key&&key>=range.from&&key<=range.to);
const managerKey=(s:AthulyaSchedule)=>s.careManager.id||s.careManager.name||"";
const caregiverKey=(c:AthulyaSchedule["caregivers"][number])=>c.id||c.name;
export function reportFilterOptions(schedules:AthulyaSchedule[],branch:string,manager:string) {
 const scoped=schedules.filter(s=>(!branch||s.branch===branch)&&(!manager||managerKey(s)===manager));
 const unique=(entries:[string,string][])=>[...new Map(entries.filter(([key])=>Boolean(key))).entries()].sort((a,b)=>a[1].localeCompare(b[1]));
 return {
  branches:unique(schedules.map(s=>[s.branch,s.branch])),
  managers:unique(schedules.filter(s=>!branch||s.branch===branch).map(s=>[managerKey(s),s.careManager.name||s.careManager.id])),
  caregivers:unique(scoped.flatMap(s=>s.caregivers.map(c=>[caregiverKey(c),c.name||c.id] as [string,string]))),
 };
}
export function classifyReportStage(status:string|undefined,reason:string|null|undefined,closed:boolean,assigned:boolean,due:Date|null,attempts:number,now:number):StageStatus {
 if(status==="confirmed")return "Completed";
 if(closed)return "Closed";
 if(!assigned)return "Unassigned";
 if(isAttendanceUnreachable(status||"",reason))return "Unreachable";
 if(status==="escalated")return "Escalation";
 if(["review","unresolved","missed"].includes(status||""))return "Review";
 if(status==="not_answered")return "Not answered";
 if(status==="retry"||(status==="follow_up"&&reason!=="employee_requested_callback"))return "Retry";
 if(status==="follow_up")return "Delayed";
 if(status==="calling"||status==="processing")return "Calling / Processing";
 if(!status||status==="scheduled")return due&&due.getTime()<=now&&attempts===0?"Not attempted":"Upcoming";
 return "Other";
}
export function varianceMinutes(scheduled:Date|null,actual:string|null|undefined):number|null {
 if(!scheduled||!actual||!Number.isFinite(scheduled.getTime()))return null;
 const time=Date.parse(actual);return Number.isFinite(time)?Math.floor(time/60000)-Math.floor(scheduled.getTime()/60000):null;
}
type StageRow={key:string;dutyId:string;assignment:string;patient:string;patientId:string;caregiver:string;caregiverId:string;branch:string;manager:string;managerId:string;service:string;stage:"checkIn"|"checkOut";scheduled:Date|null;actual:string|null;status:StageStatus;reason:string;attempts:number|null;managerAttempts:number|null;delivery:string;dutyCategory:typeof dutyCategories[number];assigned:boolean;variance:number|null};
const exceptionStatuses:StageStatus[]=["Review","Escalation","Unreachable","Not answered","Not attempted","Unassigned"];
export function buildReportStages(source:ReportSource,range:ReportRange,options:ReportOptions,now:number):StageRow[] {
 const model=buildAttendanceDashboard(source.schedules,source.records,range.to,now);
 const result:StageRow[]=[];
 for(const duty of model.duties){
  const s=duty.schedule;
  if(options.branch&&s.branch!==options.branch||options.manager&&managerKey(s)!==options.manager)continue;
  const caregivers=s.caregivers.length?s.caregivers:[null];
  for(const caregiver of caregivers){
   if(options.caregiver&&(!caregiver||caregiverKey(caregiver)!==options.caregiver))continue;
   const record=caregiver?duty.records.filter(r=>caregiverMatchesAttendance(r,caregiver)).sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt))[0]:undefined;
   const stages=(["checkIn","checkOut"] as const).flatMap(stage=>{
    const scheduled=stage==="checkIn"?duty.bounds.start:duty.bounds.end;
    if(!inRange(appDateKey(scheduled),range))return [];
    const state=record?.[stage],reason=record?.stageReasons[stage];
    const attempts=record?(stage==="checkIn"?record.checkInAttemptCount:record.checkOutAttemptCount):null;
    const status=classifyReportStage(state?.status,reason,duty.category==="closed"||record?.sessionStatus==="cancelled",Boolean(caregiver),scheduled,attempts||0,now);
    return [{key:s.id+":"+(caregiver?caregiverKey(caregiver):"unassigned")+":"+stage,dutyId:s.id,assignment:s.athulyaScheduleId||s.athulyaSchedulePk||"—",patient:s.patient.name||"—",patientId:s.patient.id||"—",caregiver:caregiver?(caregiver.name||caregiver.id):"Unassigned",caregiverId:caregiver?.id||"—",branch:s.branch||"Unassigned",manager:s.careManager.name||s.careManager.id||"Unassigned",managerId:managerKey(s),service:s.service||"—",stage,scheduled,actual:state?.reportedAt||null,status,reason:reason==="care_manager_retry_limit_reached"?"Care manager retry limit reached":human(reason),attempts,managerAttempts:record?(stage==="checkIn"?record.checkInCareManagerAttemptCount:record.checkOutCareManagerAttemptCount):null,delivery:human(record?.backendDeliveryStatus),dutyCategory:duty.category,assigned:Boolean(caregiver),variance:status==="Completed"?varianceMinutes(scheduled,state?.reportedAt):null} satisfies StageRow];
   });
   // Both filters are conjunctive on the caregiver-duty pair. An overnight
   // stage outside the chosen dates cannot satisfy a stage status filter.
   if(options.stage!=="checkOut"&&options.inStatus&&!stages.some(r=>r.stage==="checkIn"&&r.status===options.inStatus))continue;
   if(options.stage!=="checkIn"&&options.outStatus&&!stages.some(r=>r.stage==="checkOut"&&r.status===options.outStatus))continue;
   result.push(...stages.filter(r=>(options.stage==="both"||r.stage===options.stage)&&(options.type!=="exceptions"||exceptionStatuses.includes(r.status))));
  }
 }
 return result;
}
const stageName=(s:StageRow["stage"])=>s==="checkIn"?"Check-in":"Check-out";
const selectedStages=(o:ReportOptions)=>(["checkIn","checkOut"] as const).filter(s=>o.stage==="both"||s===o.stage);
export function summarizeStage(rows:StageRow[],stage:StageRow["stage"]):StageSummary {
 const list=rows.filter(r=>r.stage===stage);
 return {name:stageName(stage),total:list.length,eligible:list.filter(r=>r.assigned&&r.status!=="Closed").length,confirmed:list.filter(r=>r.assigned&&r.status==="Completed").length,counts:stageStatuses.map(label=>({label,count:list.filter(r=>r.status===label).length}))};
}
export function buildReport(source:ReportSource,range:ReportRange,o:ReportOptions,now:number,calls:CallAnalyticsAttempt[]=[],delivery:IntegrationDeliveryRecord[]=[]):DashboardReport {
 const rows=includesAttendance(o.type)?buildReportStages(source,range,o,now):[];
 const tables:ReportTable[]=[],metrics:DashboardReport["metrics"]=[],notes:string[]=[];
 const stages=includesAttendance(o.type)?selectedStages(o).map(s=>summarizeStage(rows,s)):[];
 const title=reportTypes.find(([id])=>id===o.type)?.[1]||"Report";
 if(includesAttendance(o.type)){
  const duties=[...new Map(rows.map(r=>[r.dutyId,r])).values()];
  notes.push("Attendance uses latest recorded status, not a historical snapshot. Each matching duty counts once; stages are counted separately on their scheduled IST date. Closed unconfirmed and unassigned stages are excluded from confirmation-rate denominators. Duty categories describe the whole duty, even when caregiver or stage filters are applied.");
  metrics.push({label:"Matching duties",value:duties.length},{label:"Fully completed duties",value:duties.filter(r=>r.dutyCategory==="completed").length},{label:"Duties requiring attention",value:duties.filter(r=>r.dutyCategory==="attention").length},{label:"Selected caregiver stages (incl. unassigned)",value:rows.length});
  if(o.summary){
   tables.push({name:"Duty summary",columns:["Duty status","Count"],rows:dutyCategories.map(c=>[dutyLabels[c],duties.filter(r=>r.dutyCategory===c).length])});
   tables.push({name:"Stage summary",columns:["Stage","Total","Eligible","Confirmed","Confirmation rate",...stageStatuses],rows:stages.map(s=>[s.name,s.total,s.eligible,s.confirmed,s.eligible?(s.confirmed/s.eligible*100).toFixed(1)+"%":"—",...s.counts.map(c=>c.count)])});
  }
  if(o.charts)tables.push({name:"Status breakdown",columns:["Stage","Status","Count"],rows:stages.flatMap(s=>s.counts.map(c=>[s.name,c.label,c.count]))});
  if(o.details)for(const stage of selectedStages(o)){
   const list=rows.filter(r=>r.stage===stage);
   tables.push({name:stageName(stage),columns:[...(o.ids?["Schedule ID","Patient ID","Caregiver ID"]:[]),"Patient","Caregiver","Branch","Care manager","Service","Scheduled (IST)","Actual (IST)","Status","Reason"],rows:list.map(r=>[...(o.ids?[r.assignment,r.patientId,r.caregiverId]:[]),r.patient,r.caregiver,r.branch,r.manager,r.service,format(r.scheduled),format(r.actual),r.status,r.reason])});
  }
  if(o.variance){
   tables.push({name:"Punctuality summary",columns:["Stage","On time","Early","Late","Not confirmed / time unavailable"],rows:selectedStages(o).map(s=>{const list=rows.filter(r=>r.stage===s);return [stageName(s),list.filter(r=>r.variance===0).length,list.filter(r=>r.variance!=null&&r.variance<0).length,list.filter(r=>r.variance!=null&&r.variance>0).length,list.filter(r=>r.variance==null).length];})});
   tables.push({name:"Time variance",columns:[...(o.ids?["Schedule ID"]:[]),"Caregiver","Patient","Stage","Scheduled (IST)","Actual (IST)","Variance minutes"],rows:rows.filter(r=>r.variance!=null).map(r=>[...(o.ids?[r.assignment]:[]),r.caregiver,r.patient,stageName(r.stage),format(r.scheduled),format(r.actual),r.variance!]),note:"Negative = early; positive = late. Confirmed attendance can be early or late."});
  }
  if(o.attempts)tables.push({name:"Stage call counts",columns:[...(o.ids?["Schedule ID"]:[]),"Caregiver","Patient","Stage","Caregiver attempts","Care manager attempts","Status","Reason"],rows:rows.map(r=>[...(o.ids?[r.assignment]:[]),r.caregiver,r.patient,stageName(r.stage),r.attempts??"—",r.managerAttempts??"—",r.status,r.reason]),note:"Counts from the attendance record, not individual call recordings or transcripts."});
  if(o.integration)tables.push({name:"Attendance delivery",columns:[...(o.ids?["Schedule ID"]:[]),"Patient","Caregiver","Stage","Session delivery status"],rows:rows.map(r=>[...(o.ids?[r.assignment]:[]),r.patient,r.caregiver,stageName(r.stage),r.delivery]),note:"Session-level latest delivery status, not stage-specific delivery events."});
  if(["caregiver","manager","branch","all"].includes(o.type)){
   const dimensions=o.type==="all"?["branch","manager","caregiver"]:[o.type];
   for(const dim of dimensions){
    const groups=new Map<string,{name:string;rows:StageRow[]}>();
    for(const r of rows){const name=dim==="branch"?r.branch:dim==="manager"?r.manager:r.caregiver;const key=dim==="branch"?name:dim==="manager"?r.managerId||name:r.caregiverId==="—"?name:r.caregiverId;const group=groups.get(key)||{name,rows:[]};group.rows.push(r);groups.set(key,group);}
    tables.push({name:human(dim)+" performance",columns:[human(dim),"Duties","Check-in confirmed","Check-in eligible","Check-out confirmed","Check-out eligible","Review / unreachable stages"],rows:[...groups.values()].map(g=>{const a=summarizeStage(g.rows,"checkIn"),b=summarizeStage(g.rows,"checkOut");return [g.name,new Set(g.rows.map(r=>r.dutyId)).size,a.confirmed,a.eligible,b.confirmed,b.eligible,g.rows.filter(r=>r.status==="Review"||r.status==="Unreachable").length];}),note:"Performance reflects selected attendance stages, not individual manager resolution attribution."});
   }
  }
 }
 if(includesCalls(o.type)){
  notes.push("Call performance is organization-wide, based on attempt creation date (IST), not duty date. Answered calls do not necessarily confirm attendance.");
  const outcomes=["answered","no_answer","failed","other"] as const;
  const samples=calls.filter(c=>c.duration_seconds!=null&&Number.isFinite(c.duration_seconds));
  metrics.push({label:"Call attempts",value:calls.length},{label:"Answered calls",value:calls.filter(c=>c.outcome==="answered").length},{label:"Average recorded duration (s)",value:samples.length?Math.round(samples.reduce((n,c)=>n+(c.duration_seconds||0),0)/samples.length):"—"});
  if(o.summary||o.charts)tables.push({name:"Call outcomes",columns:["Outcome","Count"],rows:outcomes.map(s=>[human(s),calls.filter(c=>c.outcome===s).length])});
  if(o.summary)tables.push({name:"Call target summary",columns:["Target","Attempts","Answered"],rows:[...new Set(calls.map(c=>c.call_target_role))].map(role=>[human(role),calls.filter(c=>c.call_target_role===role).length,calls.filter(c=>c.call_target_role===role&&c.outcome==="answered").length])});
  if(o.details)tables.push({name:"Call attempts",columns:[...(o.ids?["Attempt ID","Assignment ID"]:[]),"Created (IST)","Patient","Caregiver","Stage","Target","Attempt number","Outcome","Provider","Duration (s)"],rows:calls.map(c=>[...(o.ids?[c.id,c.assignment_id]:[]),format(c.created_at),c.patient||"—",c.caregiver||"—",human(c.stage),human(c.call_target_role),c.attempt_number,human(c.outcome),c.provider||"—",c.duration_seconds??"—"])});
 }
 if(includesDelivery(o.type)){
  notes.push("Integration delivery is organization-wide, based on attendance event date (IST), using latest recorded delivery status. Historical sync-run reporting is not included.");
  metrics.push({label:"Delivery events",value:delivery.length},{label:"Synced events",value:delivery.filter(r=>r.status==="synced").length});
  if(o.summary||o.charts)tables.push({name:"Delivery summary",columns:["Status","Count"],rows:["pending","processing","synced","failed","retry_scheduled","awaiting_api_specification"].map(s=>[human(s),delivery.filter(r=>r.status===s).length])});
  if(o.details)tables.push({name:"Delivery events",columns:[...(o.ids?["Event ID","Schedule ID","Caregiver ID"]:[]),"Patient","Stage","Event time (IST)","Status","Attempts","Response code","Next attempt (IST)"],rows:delivery.map(r=>[...(o.ids?[r.id,r.scheduleId||"—",r.caregiverId||"—"]:[]),r.patientName||"—",human(r.eventType),format(r.eventAt),human(r.status),r.attemptCount,r.responseCode??"—",format(r.nextAttemptAt)])});
 }
 const filterLabels=reportFilterOptions(source.schedules,"","");
 const label=(items:[string,string][],key:string)=>items.find(([id])=>id===key)?.[1]||key||"All";
 const scope=orgWide(o.type)?"Organization-wide":("Branch: "+label(filterLabels.branches,o.branch)+" · Care manager: "+label(filterLabels.managers,o.manager)+" · Caregiver: "+label(filterLabels.caregivers,o.caregiver)+" · Stage: "+(o.stage==="both"?"Both":stageName(o.stage))+" · Check-in: "+(o.stage==="checkOut"?"Not selected":o.inStatus||"All")+" · Check-out: "+(o.stage==="checkIn"?"Not selected":o.outStatus||"All"));
 return {title,range,scope,notes,generatedAt:format(new Date()),tables,metrics,stages,charts:o.charts,summary:o.summary};
}
