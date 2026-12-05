export const dashboardSections=[
 {id:"attendance",label:"Attendance Overview",widgets:[{id:"duty-kpis",label:"Duty KPI cards",fixed:true},{id:"confirmation",label:"Check-in / check-out progress",fixed:true},{id:"attendance-trend",label:"Attendance trend",fixed:false},{id:"duty-status",label:"Duty status",fixed:false},{id:"attention",label:"Requires attention",fixed:false}]},
 {id:"calls",label:"Call Operations",widgets:[{id:"call-kpis",label:"Call KPI cards",fixed:true},{id:"call-outcomes",label:"Call outcomes",fixed:false},{id:"live-queue",label:"Live call queue",fixed:false},{id:"hourly-calls",label:"Hourly call activity",fixed:false},{id:"dispatch",label:"Dispatch performance",fixed:false}]},
 {id:"integrations",label:"Integration Monitoring",widgets:[{id:"athulya-sync",label:"Athulya synchronization",fixed:false},{id:"sarvam-provider",label:"ChiefVoice provider",fixed:false},{id:"attendance-delivery",label:"Attendance delivery",fixed:false}]},
 {id:"performance",label:"Performance Analytics",widgets:[{id:"branch",label:"Branch-wise attendance",fixed:false},{id:"manager",label:"Care manager performance",fixed:false},{id:"retries",label:"Retries and escalations",fixed:false},{id:"language",label:"Call performance by language",fixed:false}]},
] as const;
export type DashboardSectionId=typeof dashboardSections[number]["id"];
export type DashboardWidgetId=typeof dashboardSections[number]["widgets"][number]["id"];
export type WidgetWidth="default"|"half"|"full";
export interface DashboardPreferences {version:1;order:DashboardSectionId[];hidden:DashboardWidgetId[];widths:Partial<Record<DashboardWidgetId,WidgetWidth>>}
const widgets: ReadonlyArray<{id:DashboardWidgetId;label:string;fixed:boolean}>=dashboardSections.flatMap(section=>Array.from(section.widgets as ReadonlyArray<{id:DashboardWidgetId;label:string;fixed:boolean}>));
export function defaultDashboardPreferences():DashboardPreferences{return {version:1,order:dashboardSections.map(s=>s.id),hidden:[],widths:{}};}
export function normalizeDashboardPreferences(input:unknown):DashboardPreferences{
 const defaults=defaultDashboardPreferences();
 if(!input||typeof input!=="object")return defaults;
 const raw=input as Partial<DashboardPreferences>;
 if(raw.version!==1)return defaults;
 const order=Array.isArray(raw.order)?raw.order.filter(id=>defaults.order.includes(id)):[];
 const hidden=Array.isArray(raw.hidden)?raw.hidden.filter(id=>widgets.some(w=>w.id===id)):[];
 const widths:DashboardPreferences["widths"]={};
 if(raw.widths&&typeof raw.widths==="object")for(const w of widgets){const v=raw.widths[w.id];if(!w.fixed&&(v==="half"||v==="full"))widths[w.id]=v;}
 return {version:1,order:[...new Set([...order,...defaults.order])],hidden:[...new Set(hidden)],widths};
}
export function widgetVisible(p:DashboardPreferences,id:DashboardWidgetId){return !p.hidden.includes(id);}
export function sectionVisible(p:DashboardPreferences,id:DashboardSectionId){return dashboardSections.find(s=>s.id===id)?.widgets.some(w=>widgetVisible(p,w.id))??false;}
export function widgetSize(p:DashboardPreferences,id:DashboardWidgetId,base:number){const v=p.widths[id];return {xs:12,md:v==="full"?12:base===4&&v!=="half"?6:12,lg:v==="full"?12:v==="half"?6:base===4?6:base,xl:v==="full"?12:v==="half"?6:base};}
export function moveDashboardSection(p:DashboardPreferences,id:DashboardSectionId,delta:-1|1):DashboardPreferences{const order=[...p.order],from=order.indexOf(id),to=from+delta;if(from<0||to<0||to>=order.length)return p;[order[from],order[to]]=[order[to],order[from]];return {...p,order};}
export function dashboardStorageKey(userId:string){return "attendance.dashboard.v1:"+encodeURIComponent(userId);}
export function loadDashboardPreferences(userId:string,storage:Pick<Storage,"getItem">):DashboardPreferences{try{return normalizeDashboardPreferences(JSON.parse(storage.getItem(dashboardStorageKey(userId))||"null"));}catch{return defaultDashboardPreferences();}}

export const dashboardGridHeights={kpi:100,confirmation:132,widget:352} as const;
export type DashboardGridKind=keyof typeof dashboardGridHeights;
export type DashboardGridSpan={xs:number;sm?:number;md?:number;lg?:number;xl?:number};
export function dashboardGridColumn(span:DashboardGridSpan){
 const column=(n:number)=>"span "+n;
 return {xs:column(span.xs),...(span.sm!==undefined?{sm:column(span.sm)}:{}),...(span.md!==undefined?{md:column(span.md)}:{}),...(span.lg!==undefined?{lg:column(span.lg)}:{}),...(span.xl!==undefined?{xl:column(span.xl)}:{})};
}
