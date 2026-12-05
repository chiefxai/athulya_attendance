export type ReportPeriod="daily"|"weekly"|"monthly"|"custom";
export type ReportRange={from:string;to:string};
export function validReportDate(value:string){return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+"T00:00:00Z"))&&new Date(value+"T00:00:00Z").toISOString().slice(0,10)===value;}
const key=(d:Date)=>d.toISOString().slice(0,10);
export function reportPreset(period:Exclude<ReportPeriod,"custom">,anchor:string,today:string):ReportRange{
 if(!validReportDate(anchor)||!validReportDate(today))throw Error("Invalid report date");
 const date=new Date(anchor+"T12:00:00Z"),start=new Date(date),end=new Date(date);
 if(period==="weekly"){start.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);end.setTime(start.getTime());end.setUTCDate(start.getUTCDate()+6);}
 if(period==="monthly"){start.setUTCDate(1);end.setUTCMonth(date.getUTCMonth()+1,0);}
 return {from:key(start),to:key(end)>today?today:key(end)};
}
export function reportRangeError(range:ReportRange,today:string){
 if(!validReportDate(range.from)||!validReportDate(range.to))return "Choose valid start and end dates.";
 if(range.from>range.to)return "Start date must not be later than end date.";
 if(range.to>today)return "Report dates cannot be in the future.";
 if((Date.parse(range.to)-Date.parse(range.from))/86400000+1>366)return "Choose a date range of up to 366 days.";
 return null;
}
export function escapeReportHtml(value:unknown){return String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));}
export function csvReportCell(value:unknown){
 let text=String(value??"");
 // Prevent spreadsheet formula injection from imported names and identifiers.
 if(/^[\t\r\n ]*[=+\-@]/.test(text)||/^[\t\r\n]/.test(text))text="'"+text;
 return '"'+text.replaceAll('"','""')+'"';
}
