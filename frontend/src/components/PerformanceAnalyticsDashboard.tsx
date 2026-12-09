import { refresh } from "../utils/queryPolicy";
import { ResizableDetailsDialog, DetailsFooter } from "./ResizableDetailsDialog";
import { DashboardSectionCard as SectionCard, DashboardWidgetGrid, DashboardWidget , dashboardSectionSpacing } from "../components/DashboardUI";
import {widgetVisible,widgetSize,type DashboardPreferences} from "../utils/dashboardPreferences";
import {useMemo,useState} from "react";
import {useQuery} from "@tanstack/react-query";
import { Alert, Box, Button, DialogContent, DialogTitle, LinearProgress, Stack, Table, TableBody, TableCell, TableHead, TablePagination, TableRow, Typography } from "@mui/material";
import {fetchPerformanceAnalytics} from "../api/client";
import type {buildAttendanceDashboard} from "../utils/dashboardAttendance";
import {buildPerformanceGroups,type PerformanceGroup} from "../utils/dashboardPerformance";
import { OperationsTable } from "./OperationsUI";
type Model=ReturnType<typeof buildAttendanceDashboard>;
type Duty=Model["selected"][number];
const rate=(confirmed:number,total:number)=>total?Math.round(1000*confirmed/total)/10+"%":"—";
const cohortLabels={first:"First caregiver attempts",retry:"Caregiver retry attempts",manager:"Care manager call attempts",other:"Other call targets"};
const languageLabel=(value:string)=>({ta:"Tamil",en:"English",hi:"Hindi",te:"Telugu",ml:"Malayalam",kn:"Kannada",unknown:"Unknown"} as Record<string,string>)[value]||value;
function GroupTable({groups,onOpen}:{groups:PerformanceGroup[];onOpen:(title:string,duties:Duty[])=>void}) {
 return <OperationsTable sx={{overflow:"auto"}}><Table size="small" sx={{minWidth:520}}><TableHead><TableRow>{["Name","Duties","Confirmed stages","Completed","Attention","Closed"].map(label=><TableCell key={label} align={label==="Name"?"left":"right"}>{label}</TableCell>)}</TableRow></TableHead><TableBody>{groups.map(group=><TableRow key={group.key} hover><TableCell><Button color="inherit" size="small" sx={{textTransform:"none",textAlign:"left",justifyContent:"flex-start",px:0}} onClick={()=>onOpen(group.label,group.duties)}>{group.label}</Button></TableCell><TableCell align="right">{group.total}</TableCell><TableCell align="right"><Typography variant="body2" fontWeight={650}>{rate(group.confirmed,group.eligible)}</Typography><Typography variant="caption" color="text.secondary">{group.confirmed}/{group.eligible}</Typography></TableCell><TableCell align="right">{group.completed}</TableCell><TableCell align="right"><Button size="small" color={group.attention?"error":"inherit"} disabled={!group.attention} onClick={()=>onOpen(group.label+" · Needs attention",group.duties.filter(row=>row.category==="attention"))}>{group.attention}</Button></TableCell><TableCell align="right">{group.closed}</TableCell></TableRow>)}{!groups.length&&<TableRow><TableCell colSpan={6} align="center">No matching duties</TableCell></TableRow>}</TableBody></Table></OperationsTable>;
}
export function PerformanceAnalyticsDashboard({date,isToday,model,ready,onOpenDuties,preferences}:{date:string;isToday:boolean;model:Model;ready:boolean;onOpenDuties:(title:string,duties:Duty[])=>void;preferences:DashboardPreferences}) {
 const branches=useMemo(()=>buildPerformanceGroups(model,date,"branch"),[model,date]);
 const managers=useMemo(()=>buildPerformanceGroups(model,date,"manager"),[model,date]);
 const needsCallPerformance=widgetVisible(preferences,"retries")||widgetVisible(preferences,"language");
 const query=useQuery({queryKey:["dashboard-performance",date],queryFn:()=>fetchPerformanceAnalytics(date),enabled:needsCallPerformance,staleTime:isToday?refresh.slowAnalytics:refresh.history,refetchInterval:isToday&&needsCallPerformance?refresh.slowAnalytics:false});
 const [groupView,setGroupView]=useState<"branch"|"manager"|null>(null);
 const [page,setPage]=useState(0);
 const [limit,setLimit]=useState(10);
 const all=groupView==="branch"?branches:managers;
 const safePage=Math.min(page,Math.max(0,Math.ceil(all.length/limit)-1));
 const data=query.isSuccess?query.data:null;
 const openGroup=(type:"branch"|"manager")=>{setPage(0);setGroupView(type);};
 const openDuty=(title:string,duties:Duty[])=>{setGroupView(null);onOpenDuties(title,duties);};
 return <Stack spacing={dashboardSectionSpacing}>
  <Typography variant="h6" sx={{fontSize:17,fontWeight:750,letterSpacing:"-.015em"}}>Performance Analytics</Typography>
  <DashboardWidgetGrid>
    {([{label:"Branch-wise attendance",key:"branch",groups:branches},{label:"Care manager performance",key:"manager",groups:managers}] as const).filter(item=>widgetVisible(preferences,item.key)).map(item=><DashboardWidget key={item.key} size={widgetSize(preferences,item.key,6)}><SectionCard title={item.label} subtitle="Selected-date duties and confirmed caregiver stages · attention first" action={<Button size="small" disabled={!ready} onClick={()=>openGroup(item.key)}>View all</Button>}>{ready?<GroupTable groups={item.groups.slice(0,5)} onOpen={openDuty}/>:<Typography variant="body2" color="text.secondary" sx={{py:3}}>Attendance data unavailable.</Typography>}</SectionCard></DashboardWidget>)}
  </DashboardWidgetGrid>
  {needsCallPerformance&&query.isError&&<Alert severity="error" action={<Button color="inherit" onClick={()=>void query.refetch()}>Retry</Button>}>Call performance data unavailable.</Alert>}
  {needsCallPerformance&&query.isLoading&&<LinearProgress/>}
  <DashboardWidgetGrid>
   {widgetVisible(preferences,"retries")&&<DashboardWidget size={widgetSize(preferences,"retries",6)}><SectionCard title="Retries and escalations" subtitle="Call attempts created on selected date · answered is not attendance confirmed">
    <Stack spacing={{xs:1,sm:1.5}}>{(["first","retry","manager","other"] as const).filter(key=>key!=="other"||data?.retries.some(row=>row.cohort===key)).map(key=>{const item=data?.retries.find(row=>row.cohort===key);return <Box key={key}><Stack direction="row" justifyContent="space-between" alignItems="baseline"><Typography variant="body2" fontWeight={650}>{cohortLabels[key]}</Typography><Typography variant="body2" fontWeight={700}>{data?rate(item?.answered||0,item?.total||0):"—"}</Typography></Stack><LinearProgress variant="determinate" value={item?.total?100*item.answered/item.total:0} sx={{height:7,borderRadius:1,my:.5}}/><Typography variant="caption" color="text.secondary">{data?(item?.answered||0)+" / "+(item?.total||0)+" answered · "+(item?.stages||0)+" distinct session stages":"No statistics"}</Typography></Box>;})}</Stack>
    <Typography variant="caption" color="text.secondary" display="block" sx={{mt:1.5}}>Care manager call attempts are evidence of escalation calls, not all escalation events. Retry answer rate is not the rate of attendance recovery.</Typography>
   </SectionCard></DashboardWidget>}
   {widgetVisible(preferences,"language")&&<DashboardWidget size={widgetSize(preferences,"language",6)}><SectionCard title="Call performance by language" subtitle="Configured session language · selected-date attempts">
    {data?<OperationsTable sx={{overflow:"auto",maxHeight:320}}><Table stickyHeader size="small" sx={{minWidth:420}}><TableHead><TableRow>{["Language","Attempts","Answered","No answer / busy","Failed"].map(label=><TableCell key={label} align={label==="Language"?"left":"right"}>{label}</TableCell>)}</TableRow></TableHead><TableBody>{data.languages.map(row=><TableRow key={row.language}><TableCell>{languageLabel(row.language)}</TableCell><TableCell align="right">{row.total}</TableCell><TableCell align="right"><Typography variant="body2" fontWeight={650}>{rate(row.answered,row.total)}</Typography><Typography variant="caption" color="text.secondary">{row.answered}/{row.total}</Typography></TableCell><TableCell align="right">{row.no_answer}</TableCell><TableCell align="right">{row.failed}</TableCell></TableRow>)}{!data.languages.length&&<TableRow><TableCell colSpan={5} align="center">No call attempts</TableCell></TableRow>}</TableBody></Table></OperationsTable>:<Typography variant="body2" color="text.secondary" sx={{py:3}}>Call data unavailable.</Typography>}
    <Typography variant="caption" color="text.secondary" display="block" sx={{mt:1}}>Configured language is not detected conversation language. Pending/other attempts are included in the denominator.</Typography>
   </SectionCard></DashboardWidget>}
  </DashboardWidgetGrid>
  <ResizableDetailsDialog open={Boolean(groupView)} onClose={()=>setGroupView(null)}>
   <DialogTitle><Typography variant="caption" display="block" color="text.secondary">Performance analytics</Typography><Typography variant="h6" fontWeight={750}>{groupView==="branch"?"Branch attendance":"Care manager performance"}</Typography><Typography variant="caption" display="block" color="text.secondary">{date} · IST</Typography></DialogTitle>
   <DialogContent dividers><GroupTable groups={all.slice(safePage*limit,(safePage+1)*limit)} onOpen={openDuty}/><TablePagination component="div" count={all.length} page={safePage} onPageChange={(_,v)=>setPage(v)} rowsPerPage={limit} onRowsPerPageChange={event=>{setLimit(Number(event.target.value));setPage(0);}} rowsPerPageOptions={[10,25,50]}/></DialogContent><DetailsFooter onClose={()=>setGroupView(null)} />
  </ResizableDetailsDialog>
 </Stack>;
}
