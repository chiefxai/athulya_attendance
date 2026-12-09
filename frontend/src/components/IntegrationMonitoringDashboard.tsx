import { refresh, integrationInterval } from "../utils/queryPolicy";
import { ResizableDetailsDialog, DetailsFooter } from "./ResizableDetailsDialog";
import { DashboardSectionCard as SectionCard, DashboardWidgetGrid, DashboardWidget , dashboardSectionSpacing } from "../components/DashboardUI";
import {widgetVisible,widgetSize,type DashboardPreferences} from "../utils/dashboardPreferences";
import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Link as RouterLink} from "react-router-dom";
import { Alert, Box, Button, DialogContent, DialogTitle, LinearProgress, Stack, Table, TableBody, TableCell, TableHead, TablePagination, TableRow, Typography } from "@mui/material";
import {fetchIntegrationMonitorLive,fetchIntegrationDelivery,fetchIntegrationDeliveryRecords,type IntegrationDeliveryStatus} from "../api/client";
import { StatusChip, OperationsTable } from "./OperationsUI";
import {formatAppDateTime} from "../utils/dateTime";
const statusRows=[{key:"synced",label:"Delivered",color:"#19866a"},{key:"pending",label:"Pending",color:"#758194"},{key:"processing",label:"Processing",color:"#356bd1"},{key:"retry_scheduled",label:"Retry scheduled",color:"#b8751a"},{key:"failed",label:"Failed",color:"#c44747"},{key:"awaiting_api_specification",label:"Awaiting API specification",color:"#758194"}] as const;
const stamp=(value:string|null|undefined)=>value?formatAppDateTime(value,{day:"numeric",month:"short",year:"numeric",hour:"numeric",minute:"2-digit",hour12:true}).replace(/\b(am|pm)\b/gi,m=>m.toUpperCase()):"Not recorded";
function Line({label,value}:{label:string;value:string|number}) {
 return <Stack direction="row" justifyContent="space-between" spacing={1}><Typography variant="body2" color="text.secondary">{label}</Typography><Typography variant="body2" fontWeight={650} textAlign="right">{value}</Typography></Stack>;
}
export function IntegrationMonitoringDashboard({date,isToday,preferences}:{date:string;isToday:boolean;preferences:DashboardPreferences}) {
 const live=useQuery({queryKey:["dashboard-integration-live"],queryFn:fetchIntegrationMonitorLive,staleTime:25_000,refetchInterval:query=>integrationInterval(query.state.data)});
 const needsDelivery=widgetVisible(preferences,"attendance-delivery");
 const delivery=useQuery({queryKey:["dashboard-integration-delivery",date],queryFn:()=>fetchIntegrationDelivery(date),enabled:needsDelivery,staleTime:isToday?refresh.analytics:refresh.history,refetchInterval:needsDelivery&&isToday?refresh.analytics:false});
 const [selection,setSelection]=useState<{date:string;status:IntegrationDeliveryStatus|"all";title:string}|null>(null);
 const [history,setHistory]=useState(false);
 const [page,setPage]=useState(0),[limit,setLimit]=useState(25);
 const records=useQuery({queryKey:["dashboard-integration-records",selection,page,limit],queryFn:()=>fetchIntegrationDeliveryRecords({date:selection!.date,status:selection!.status,page,limit}),enabled:Boolean(selection),refetchInterval:selection&&isToday?refresh.analytics:false});
 const open=(status:IntegrationDeliveryStatus|"all",title:string)=>{setPage(0);setSelection({date,status,title});};
 const data=live.isSuccess?live.data:null, counts=delivery.isSuccess?delivery.data:null;
 const latest=data?.syncRuns[0];
 const rate=counts?.total?Math.round(1000*counts.synced/counts.total)/10:null;
 return <Stack spacing={dashboardSectionSpacing}>
  <Typography variant="h6" sx={{fontSize:17,fontWeight:750,letterSpacing:"-.015em"}}>Integration Monitoring</Typography>
  {live.isError&&<Alert severity="error" action={<Button color="inherit" onClick={()=>void live.refetch()}>Retry</Button>}>Current integration activity unavailable.</Alert>}
  {needsDelivery&&delivery.isError&&<Alert severity="error" action={<Button color="inherit" onClick={()=>void delivery.refetch()}>Retry</Button>}>Attendance delivery statistics unavailable.</Alert>}
  {(live.isLoading||(needsDelivery&&delivery.isLoading))&&<LinearProgress/>}
  <DashboardWidgetGrid>
   {widgetVisible(preferences,"athulya-sync")&&<DashboardWidget size={widgetSize(preferences,"athulya-sync",4)}><SectionCard title="Athulya synchronization" subtitle="Latest recorded sync · current configuration" action={<Button size="small" component={RouterLink} to="/settings/athulya">Settings</Button>}>
    <Stack spacing={1.2}>
      <Box><StatusChip status={data?(latest?.status||"no runs recorded"):"unavailable"}/></Box>
      <Line label="Current mode" value={data?(data.athulya.mockEnabled?"Mock server":data.athulya.enabled&&data.athulya.keyConfigured?"Live configured":"Not configured"):"—"}/>
      <Line label="Automatic sync" value={data?(data.athulya.autoSyncEnabled?"Enabled":"Disabled"):"—"}/>
      <Line label="Last run" value={stamp(latest?.startedAt)}/>
      <Line label="Last successful sync" value={stamp(data?.athulya.lastSuccessfulSync)}/>
      <Line label="Received / upserted" value={latest?latest.recordsReceived+" / "+latest.recordsUpserted:"—"}/>
      <Typography variant="caption" color="text.secondary">Recorded runs may include mock or live syncs; mode reflects current configuration.</Typography>
      <Button size="small" disabled={!data} onClick={()=>setHistory(true)}>Recent sync history</Button>
    </Stack>
   </SectionCard></DashboardWidget>}
   {widgetVisible(preferences,"sarvam-provider")&&<DashboardWidget size={widgetSize(preferences,"sarvam-provider",4)}><SectionCard title="ChiefVoice provider" subtitle="Configuration and recorded activity · live" action={<Button size="small" component={RouterLink} to="/settings/calling">Settings</Button>}>
    <Stack spacing={1.2}>
      <Box><StatusChip status={data?(data.provider.configured?"configured":"not configured"):"unavailable"}/></Box>
      <Line label="Last recorded provider status" value={stamp(data?.provider.lastRecordedStatus)}/>
      <Line label="Placement failures · last 24h" value={data?data.provider.placementFailures24h:"—"}/>
      <Line label="Needs reconciliation · live" value={data?data.provider.needsReconciliation:"—"}/>
      <Alert severity={data?.provider.needsReconciliation||data?.provider.placementFailures24h?"warning":"info"} sx={{fontSize:12}}>Recorded activity is not a live provider health check. No test call is triggered.</Alert>
    </Stack>
   </SectionCard></DashboardWidget>}
   {widgetVisible(preferences,"attendance-delivery")&&<DashboardWidget size={widgetSize(preferences,"attendance-delivery",4)}><SectionCard title="Attendance delivery" subtitle="Events on selected date · latest delivery state" action={<Button size="small" disabled={!counts} onClick={()=>open("all","Attendance delivery records")}>View all</Button>}>
    <Stack spacing={.6}>
      <Stack direction="row" justifyContent="space-between" alignItems="baseline"><Typography variant="h5" fontWeight={750}>{rate===null?"—":rate+"%"}</Typography><Typography variant="caption" color="text.secondary">{counts?counts.synced+" / "+counts.total+" delivered":"No statistics"}</Typography></Stack>
      <LinearProgress variant="determinate" value={rate??0} color="success" sx={{height:7,borderRadius:1,mb:.5}}/>
      {statusRows.map(item=><Button key={item.key} color="inherit" disabled={!counts} onClick={()=>open(item.key,item.label+" attendance events")} sx={{justifyContent:"space-between",textTransform:"none",px:0,py:.35}}><Stack direction="row" alignItems="center" spacing={.75}><Box sx={{width:8,height:8,bgcolor:item.color,borderRadius:"2px"}}/><Typography variant="body2">{item.label}</Typography></Stack><Typography variant="body2" fontWeight={700}>{counts?counts[item.key]:"—"}</Typography></Button>)}
      <Typography variant="caption" color="text.secondary">Live backlog (all dates): {data?data.delivery.failedBacklog+" failed · "+data.delivery.retryBacklog+" retry scheduled":"—"}</Typography>
      <Typography variant="caption" color="text.secondary">Last successful delivery: {stamp(data?.delivery.lastSuccessfulDelivery)}</Typography>
      {!isToday&&<Typography variant="caption" color="text.secondary">Historical date, current recorded outcomes.</Typography>}
    </Stack>
   </SectionCard></DashboardWidget>}
  </DashboardWidgetGrid>
  <ResizableDetailsDialog open={history} onClose={()=>setHistory(false)}>
   <DialogTitle><Typography variant="caption" display="block" color="text.secondary">Integration monitoring</Typography><Typography variant="h6" fontWeight={750}>Recent synchronization runs</Typography></DialogTitle><DialogContent dividers><Stack spacing={{xs:1,sm:1.5}}>{data?.syncRuns.map(run=><Box key={run.id} sx={{borderBottom:"1px solid",borderColor:"divider",pb:1.5}}><Stack direction="row" justifyContent="space-between" spacing={1}><Typography variant="body2" fontWeight={700}>{stamp(run.startedAt)}</Typography><StatusChip status={run.status}/></Stack><Line label="Source / scope" value={(run.syncSource||"Unknown")+" / "+(run.syncScope||"Unknown")}/><Line label="Received / upserted" value={run.recordsReceived+" / "+run.recordsUpserted}/><Line label="Completed" value={stamp(run.completedAt)}/></Box>)}{!data?.syncRuns.length&&<Typography color="text.secondary">No sync runs recorded.</Typography>}</Stack></DialogContent><DetailsFooter onClose={()=>setHistory(false)}><Button component={RouterLink} to="/settings/athulya">Open integration settings</Button></DetailsFooter>
  </ResizableDetailsDialog>
  <ResizableDetailsDialog open={Boolean(selection)} onClose={()=>setSelection(null)}>
   <DialogTitle><Typography variant="caption" display="block" color="text.secondary">Integration monitoring</Typography><Typography variant="h6" fontWeight={750}>{selection?.title}</Typography><Typography variant="caption" display="block" color="text.secondary">{selection?.date} · IST</Typography></DialogTitle>
   <DialogContent dividers sx={{display:"flex",flexDirection:"column",minHeight:0}}>
    {records.isFetching&&<LinearProgress/>}{records.isError&&<Alert severity="error">Unable to load delivery records.</Alert>}
    <OperationsTable sx={{flex:1,minHeight:0,overflow:"auto"}}><Table stickyHeader size="small" sx={{minWidth:650}}><TableHead><TableRow>{["Patient / Schedule","Stage / event time","Delivery","Attempts","HTTP / next retry"].map(label=><TableCell key={label}>{label}</TableCell>)}</TableRow></TableHead><TableBody>{records.data?.items.map(row=><TableRow key={row.id}><TableCell><Typography variant="body2" fontWeight={650}>{row.patientName||"—"}</Typography><Typography variant="caption" display="block">{row.scheduleId||"—"} · {row.caregiverId||"—"}</Typography></TableCell><TableCell>{row.eventType==="check_in"?"Check-in":"Check-out"}<Typography variant="caption" display="block">{stamp(row.eventAt)}</Typography></TableCell><TableCell><StatusChip status={row.status}/></TableCell><TableCell>{row.attemptCount}</TableCell><TableCell>{row.responseCode??"—"}<Typography variant="caption" display="block">{row.nextAttemptAt?stamp(row.nextAttemptAt):"No retry recorded"}</Typography></TableCell></TableRow>)}{records.isSuccess&&!records.data.items.length&&<TableRow><TableCell colSpan={5} align="center">No matching delivery records</TableCell></TableRow>}</TableBody></Table></OperationsTable>
    <TablePagination component="div" count={records.data?.total??-1} page={page} onPageChange={(_,value)=>setPage(value)} rowsPerPage={limit} onRowsPerPageChange={event=>{setLimit(Number(event.target.value));setPage(0);}} rowsPerPageOptions={[10,25,50,100]}/>
   </DialogContent><DetailsFooter onClose={()=>setSelection(null)} />
  </ResizableDetailsDialog>
 </Stack>;
}
