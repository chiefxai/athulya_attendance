import type { buildAttendanceDashboard } from "./dashboardAttendance";
type Model=ReturnType<typeof buildAttendanceDashboard>;
type Duty=Model["selected"][number];
export type GroupDimension="branch"|"manager";
export interface PerformanceGroup {
 key:string;label:string;duties:Duty[];total:number;completed:number;attention:number;closed:number;
 confirmed:number;eligible:number;
}
export function buildPerformanceGroups(model:Model,date:string,dimension:GroupDimension):PerformanceGroup[] {
 const groups=new Map<string,PerformanceGroup>();
 const byDuty=new Map<string,PerformanceGroup>();
 for(const duty of model.selected){
  const schedule=duty.schedule;
  const name=dimension==="branch"?String(schedule.branch||"").trim():String(schedule.careManager.name||"").trim();
  const id=dimension==="manager"?String(schedule.careManager.id||"").trim():name;
  const key=id?"id:"+id:name?"name:"+name:"unassigned";
  const label=name||id||(dimension==="branch"?"Unassigned branch":"Unassigned care manager");
  let group=groups.get(key);
  if(!group){group={key,label,duties:[],total:0,completed:0,attention:0,closed:0,confirmed:0,eligible:0};groups.set(key,group);}
  group.duties.push(duty);group.total++;
  if(duty.category==="completed")group.completed++;
  if(duty.category==="attention")group.attention++;
  if(duty.category==="closed")group.closed++;
  byDuty.set(schedule.id,group);
 }
 for(const confirmation of model.confirmations){
  if(confirmation.key!==date)continue;
  const group=byDuty.get(confirmation.duty.schedule.id);
  if(!group)continue;
  group.eligible++;
  if(confirmation.confirmed)group.confirmed++;
 }
 return [...groups.values()].sort((a,b)=>b.attention-a.attention||b.total-a.total||a.label.localeCompare(b.label)||a.key.localeCompare(b.key));
}
