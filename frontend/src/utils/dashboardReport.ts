import {fetchAttendance,fetchAthulyaSchedules,fetchCallAnalyticsAttempts,fetchIntegrationDeliveryRecords,type AttendanceRecord,type AthulyaSchedule} from "../api/client";
import {shiftDashboardDate} from "./dashboardAttendance";
import {buildReport,includesCalls,includesDelivery,type ReportSource,type ReportOptions} from "./reportModel";
import type {ReportRange} from "./reportRange";
export async function loadReportSource(range:ReportRange):Promise<ReportSource>{
 const schedules:AthulyaSchedule[]=[],records:AttendanceRecord[]=[];
 const fromDate=shiftDashboardDate(range.from,-1),toDate=range.to;
 await Promise.all([
  (async()=>{for(let offset=0;;offset+=500){const batch=await fetchAthulyaSchedules({fromDate,toDate,limit:500,offset});schedules.push(...batch);if(batch.length<500)break;if(offset>=100_000)throw Error("Report too large; narrow the dates.");}})(),
  (async()=>{for(let offset=0;;offset+=500){const batch=await fetchAttendance({fromDate,toDate,limit:500,offset,dateMode:"overlap"});records.push(...batch);if(batch.length<500)break;if(offset>=100_000)throw Error("Report too large; narrow the dates.");}})()
 ]);
 return {schedules:[...new Map(schedules.map(s=>[s.id,s])).values()],records:[...new Map(records.map(r=>[r.sessionId,r])).values()]};
}
async function dailyRecords<T extends {id:string}>(range:ReportRange,fetchPage:(date:string,page:number)=>Promise<{items:T[];total:number}>){
 const result=new Map<string,T>();
 for(let date=range.from;date<=range.to;date=shiftDashboardDate(date,1)){
  const first=await fetchPage(date,0);let count=first.items.length;
  first.items.forEach(r=>result.set(r.id,r));
  for(let page=1;count<first.total;page++){
   const next=await fetchPage(date,page);
   if(!next.items.length)throw Error("Report data changed during pagination. Please regenerate.");
   next.items.forEach(r=>result.set(r.id,r));count+=next.items.length;
   if(count>100_000||result.size>100_000)throw Error("Report too large; narrow the dates.");
  }
 }
 return [...result.values()];
}
export async function loadDashboardReport(range:ReportRange,now:number,options:ReportOptions,source:ReportSource){
 const [calls,delivery]=await Promise.all([
  includesCalls(options.type)?dailyRecords(range,(date,page)=>fetchCallAnalyticsAttempts({date,outcome:"all",page,limit:100})):[],
  includesDelivery(options.type)?dailyRecords(range,(date,page)=>fetchIntegrationDeliveryRecords({date,status:"all",page,limit:100})):[],
 ]);
 return buildReport(source,range,options,now,calls,delivery);
}
