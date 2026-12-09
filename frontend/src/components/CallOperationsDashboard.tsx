import { refresh } from "../utils/queryPolicy";
import { ResizableDetailsDialog, DetailsFooter } from "./ResizableDetailsDialog";
import { DashboardSectionCard as SectionCard, DashboardWidgetGrid, DashboardWidget, dashboardKpiSx , dashboardSectionSpacing } from "../components/DashboardUI";
import {widgetVisible,widgetSize,type DashboardPreferences,type DashboardWidgetId} from "../utils/dashboardPreferences";
import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Link as RouterLink} from "react-router-dom";
import { Alert, Box, Button, Card, DialogContent, DialogTitle, Grid, LinearProgress, Stack, Table, TableBody, TableCell, TableHead, TablePagination, TableRow, Typography } from "@mui/material";
import PhoneRoundedIcon from "@mui/icons-material/PhoneRounded";
import PhoneInTalkRoundedIcon from "@mui/icons-material/PhoneInTalkRounded";
import TimerRoundedIcon from "@mui/icons-material/TimerRounded";
import {fetchCallAnalytics,fetchCallAnalyticsAttempts,fetchLiveCallQueue,type CallAnalyticsOutcome} from "../api/client";
import { OperationsTable, StatusChip } from "./OperationsUI";
import {formatAppDateTime} from "../utils/dateTime";
const outcomes=[{key:"answered",label:"Answered",color:"#19866a"},{key:"no_answer",label:"No answer / busy",color:"#e0a12e"},{key:"failed",label:"Failed",color:"#d85454"},{key:"other",label:"Other / pending",color:"#94a3b8"}] as const;
const hourLabel=(hour:number)=>(hour%12||12)+" "+(hour>=12?"PM":"AM");
const timeLabel=(value:string)=>formatAppDateTime(value,{day:"numeric",month:"short",hour:"numeric",minute:"2-digit",hour12:true}).replace(/\b(am|pm)\b/gi,m=>m.toUpperCase());
const duration=(value:number|null|undefined)=>value==null?"—":Math.round(value)+"s";
const percent=(num:number,den:number)=>den?Math.round(num/den*1000)/10+"%":"—";
export function CallOperationsDashboard({date,isToday,preferences}:{date:string;isToday:boolean;preferences:DashboardPreferences}) {
 const [selection,setSelection]=useState<{title:string;outcome:CallAnalyticsOutcome;hour?:number;date:string}|null>(null);
 const [page,setPage]=useState(0);
 const [limit,setLimit]=useState(25);
 const needsAnalytics=["call-kpis","call-outcomes","hourly-calls","dispatch"].some(id=>widgetVisible(preferences,id as DashboardWidgetId));
 const needsLive=widgetVisible(preferences,"live-queue")||widgetVisible(preferences,"dispatch");
 const analytics=useQuery({queryKey:["dashboard-call-analytics",date],queryFn:()=>fetchCallAnalytics(date),enabled:needsAnalytics,staleTime:isToday?refresh.analytics:refresh.history,refetchInterval:isToday&&needsAnalytics?refresh.analytics:false});
 const live=useQuery({queryKey:["dashboard-live-call-queue"],queryFn:fetchLiveCallQueue,enabled:needsLive,staleTime:8_000,refetchInterval:needsLive?refresh.liveCalls:false});
 const detail=useQuery({queryKey:["dashboard-call-attempts",selection,page,limit],queryFn:()=>fetchCallAnalyticsAttempts({date:selection!.date,outcome:selection!.outcome,hour:selection!.hour,page,limit}),enabled:Boolean(selection),refetchInterval:selection&&isToday?refresh.analytics:false});
 const open=(title:string,outcome:CallAnalyticsOutcome="all",hour?:number)=>{setPage(0);setSelection({title,outcome,hour,date});};
 const s=analytics.isSuccess?analytics.data.summary:null;
 const d=analytics.isSuccess?analytics.data.dispatch:null;
 const q=live.isSuccess?live.data.queue:null;
 const capacity=live.isSuccess?live.data.capacity:null;
 const hours=Array.from({length:24},(_,hour)=>analytics.data?.hourly.find(row=>row.hour===hour)||{hour,total:0,answered:0,no_answer:0,failed:0,other:0});
 const max=Math.max(1,...hours.map(h=>h.total));
 const metrics=[{label:"Total Attempts",value:s?s.total.toLocaleString():"—",hint:"Excludes unstarted scheduled attempts",Icon:PhoneRoundedIcon,filter:"all" as const},{label:"Answered Rate",value:s?percent(s.answered,s.total):"—",hint:s?s.answered+" answered · "+s.total+" attempts":"Answered / all attempts",Icon:PhoneInTalkRoundedIcon,filter:"answered" as const},{label:"Avg. Duration",value:duration(s?.average_duration),hint:s?s.duration_samples+" answered calls with duration":"Answered calls with recorded duration",Icon:TimerRoundedIcon,filter:"duration" as const}];
 return <Stack spacing={dashboardSectionSpacing}>
   <Typography variant="h6" sx={{fontSize:17,fontWeight:750,letterSpacing:"-.015em"}}>Call Operations</Typography>
   {needsAnalytics&&analytics.isError&&<Alert severity="error" action={<Button color="inherit" onClick={()=>void analytics.refetch()}>Retry</Button>}>Call analytics unavailable for this date.</Alert>}
   {needsAnalytics&&analytics.isLoading&&<LinearProgress/>}
   {widgetVisible(preferences,"call-kpis")&&<DashboardWidgetGrid kind="kpi">{metrics.map(({label,value,hint,Icon,filter})=><DashboardWidget key={label} size={{xs:12,sm:4}}><Card component="button" disabled={!s} onClick={()=>open(label,filter)} sx={{...dashboardKpiSx,cursor:s?"pointer":"default"}}><Stack direction="row" justifyContent="space-between"><Typography variant="caption" color="text.secondary" fontWeight={650}>{label}</Typography><Icon color="action" fontSize="small"/></Stack><Typography fontWeight={750} sx={{fontSize:24,my:.5,fontVariantNumeric:"tabular-nums"}}>{value}</Typography><Typography variant="caption" color="text.secondary">{hint}</Typography></Card></DashboardWidget>)}</DashboardWidgetGrid>}
   <DashboardWidgetGrid>
     {widgetVisible(preferences,"call-outcomes")&&<DashboardWidget size={widgetSize(preferences,"call-outcomes",6)}><SectionCard title="Call outcomes" center subtitle="Attempts created on the selected date · not attendance outcomes">
       {outcomes.map(o=><Box key={o.key} sx={{mb:1}}><Button fullWidth color="inherit" disabled={!s} onClick={()=>open(o.label,o.key)} sx={{justifyContent:"space-between",textTransform:"none",px:0}}><Typography variant="body2">{o.label}</Typography><Typography variant="body2" fontWeight={700}>{s?s[o.key]:"—"}</Typography></Button><LinearProgress variant="determinate" value={s?.total?100*s[o.key]/s.total:0} sx={{height:7,borderRadius:1,"& .MuiLinearProgress-bar":{bgcolor:o.color}}}/></Box>)}
     </SectionCard></DashboardWidget>}
     {widgetVisible(preferences,"live-queue")&&<DashboardWidget size={widgetSize(preferences,"live-queue",6)}><SectionCard title="Live call queue" subtitle="Current organization queue · independent of date" action={<Button component={RouterLink} to="/scheduled-calls" size="small">Scheduled calls</Button>}>
       {live.isError&&<Alert severity="error">Live queue unavailable.</Alert>}
       <Typography variant="caption" color="text.secondary">Shared provider reservations / effective call limit</Typography>
       <Typography variant="h5" fontWeight={750}>{capacity?capacity.activeCalls+" / "+capacity.maxConcurrentCalls:"—"}</Typography>
       <LinearProgress variant="determinate" value={capacity&&capacity.maxConcurrentCalls>0?Math.min(100,100*capacity.activeCalls/capacity.maxConcurrentCalls):0} sx={{height:7,borderRadius:1,mb:1.5}}/>
       <Typography variant="caption" color="text.secondary">{capacity?capacity.activeDispatches+" / "+capacity.maxConcurrentDispatches+" shared dispatch leases":"Dispatch lease data unavailable"}</Typography>
       <Stack spacing={.75} sx={{mt:1}}>{([{label:"Active attempts",key:"active"},{label:"Due queued jobs",key:"due"},{label:"Upcoming queued jobs",key:"upcoming"},{label:"Overdue (>60s, subset of due)",key:"overdue"},{label:"Pending Cloud dispatch",key:"pending_dispatch"},{label:"Legacy unverified jobs",key:"unverified"},{label:"Queued retries / pending dispatch",key:"retries"}] as const).map(item=><Stack direction="row" justifyContent="space-between" key={item.key}><Typography variant="body2" color="text.secondary">{item.label}</Typography><Typography variant="body2" fontWeight={700}>{q?q[item.key]:"—"}</Typography></Stack>)}</Stack>
     </SectionCard></DashboardWidget>}
     {widgetVisible(preferences,"hourly-calls")&&<DashboardWidget size={widgetSize(preferences,"hourly-calls",7)}><SectionCard title="Hourly call activity" center subtitle="Attempt creation hour · IST · select an hour for details">
       {s?<Box sx={{overflowX:"auto",pb:1}}><Box sx={{display:"grid",gridTemplateColumns:"repeat(24,minmax(18px,1fr))",gap:.3,minWidth:490,height:172,alignItems:"end"}}>{hours.map(h=><Box key={h.hour} component="button" onClick={()=>open("Call attempts · "+hourLabel(h.hour),"all",h.hour)} aria-label={hourLabel(h.hour)+": "+h.total+" attempts"} title={hourLabel(h.hour)+": "+h.total+" attempts"} sx={{height:"100%",border:0,bgcolor:"transparent",p:0,display:"flex",flexDirection:"column",justifyContent:"flex-end",alignItems:"center",cursor:"pointer",minWidth:0}}><Box sx={{width:"78%",height:Math.max(2,h.total/max*135),display:"flex",flexDirection:"column-reverse",borderRadius:"2px",overflow:"hidden",bgcolor:h.total?"transparent":"#e8edf3"}}>{outcomes.map(o=><Box key={o.key} sx={{height:h.total?h[o.key]/h.total*100+"%":0,bgcolor:o.color}}/>)}</Box><Typography variant="caption" sx={{fontSize:9,whiteSpace:"nowrap",mt:.5}}>{h.hour%3===0?hourLabel(h.hour):" "}</Typography></Box>)}</Box></Box>:<Typography color="text.secondary" sx={{py:5}}>Hourly data unavailable.</Typography>}
       <Stack direction="row" flexWrap="wrap" useFlexGap gap={1}>{outcomes.map(o=><Stack key={o.key} direction="row" alignItems="center" spacing={.5}><Box sx={{width:8,height:8,bgcolor:o.color}}/><Typography variant="caption">{o.label}</Typography></Stack>)}</Stack>
     </SectionCard></DashboardWidget>}
     {widgetVisible(preferences,"dispatch")&&<DashboardWidget size={widgetSize(preferences,"dispatch",5)}><SectionCard title="Dispatch performance" subtitle="Recorded job handoff, not provider dial time">
       <Grid container spacing={{xs:1,sm:2}}>{[{label:"On-time handoff (≤60s)",value:d?percent(d.on_time,d.measured):"—"},{label:"Average handoff delay",value:duration(d?.average_delay)},{label:"Delayed handoffs",value:d?d.measured-d.on_time:"—"},{label:"Needs reconciliation · live",value:q?q.reconciliation:"—"}].map(m=><Grid key={m.label} size={6}><Typography variant="caption" color="text.secondary">{m.label}</Typography><Typography variant="h5" fontWeight={700}>{m.value}</Typography></Grid>)}</Grid>
       <Typography variant="caption" color="text.secondary" sx={{display:"block",mt:2}}>{d?d.measured+" jobs with recorded dispatch timestamps.":"No dispatch measurement available."} Actual provider dial delay and capacity wait are not inferred.</Typography>
     </SectionCard></DashboardWidget>}
   </DashboardWidgetGrid>
   <ResizableDetailsDialog open={Boolean(selection)} onClose={()=>setSelection(null)}>
     <DialogTitle><Typography variant="caption" display="block" color="text.secondary">Call analytics</Typography><Typography variant="h6" fontWeight={750}>{selection?.title}</Typography><Typography variant="caption" display="block" color="text.secondary">{selection?.date} · IST</Typography></DialogTitle>
     <DialogContent dividers sx={{display:"flex",flexDirection:"column",minHeight:0}}>
       {detail.isFetching&&<LinearProgress/>}{detail.isError&&<Alert severity="error">Unable to load attempts.</Alert>}
       <OperationsTable sx={{flex:1,minHeight:0,overflow:"auto"}}><Table stickyHeader size="small" sx={{minWidth:720}}><TableHead><TableRow>{["Patient / Caregiver","Stage","Attempt","Created","Outcome","Duration"].map(label=><TableCell key={label}>{label}</TableCell>)}</TableRow></TableHead><TableBody>{detail.data?.items.map(row=><TableRow key={row.id}><TableCell><Typography variant="body2" fontWeight={650}>{row.patient||"—"}</Typography><Typography variant="caption" display="block">{row.caregiver||"—"} · {row.assignment_id}</Typography></TableCell><TableCell>{row.stage==="check_in"?"Check-in":"Check-out"}<Typography variant="caption" display="block">{(row.call_target_role||"unknown").replaceAll("_"," ")}</Typography></TableCell><TableCell>#{row.attempt_number}<Typography variant="caption" display="block">{String(row.provider||"").toLowerCase()==="sarvam"||String(row.provider||"").toLowerCase()==="chiefvoice"?"ChiefVoice":row.provider||"—"}</Typography></TableCell><TableCell>{timeLabel(row.created_at)}</TableCell><TableCell><StatusChip status={row.outcome}/><Typography variant="caption" display="block">{row.status}</Typography></TableCell><TableCell>{duration(row.duration_seconds)}</TableCell></TableRow>)}{detail.isSuccess&&!detail.data.items.length&&<TableRow><TableCell colSpan={6} align="center">No matching attempts</TableCell></TableRow>}</TableBody></Table></OperationsTable>
       <TablePagination component="div" count={detail.data?.total??-1} page={page} onPageChange={(_,value)=>setPage(value)} rowsPerPage={limit} onRowsPerPageChange={event=>{setLimit(Number(event.target.value));setPage(0);}} rowsPerPageOptions={[10,25,50,100]} sx={{flexShrink:0}}/>
     </DialogContent><DetailsFooter onClose={()=>setSelection(null)} />
   </ResizableDetailsDialog>
 </Stack>;
}
