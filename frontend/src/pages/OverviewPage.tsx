import { refresh } from "../utils/queryPolicy";
import { ResizableDetailsDialog, DetailsFooter } from "../components/ResizableDetailsDialog";
import { DashboardSectionCard as SectionCard, DashboardWidgetGrid, DashboardWidget, dashboardKpiSx, dashboardSectionSpacing } from "../components/DashboardUI";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router-dom";
import { Alert, Box, Button, Card, DialogContent, DialogTitle, IconButton, Tooltip, LinearProgress, Stack, TablePagination, Typography } from "@mui/material";
import FileDownloadOutlinedIcon from "@mui/icons-material/FileDownloadOutlined";
import { DashboardReportDialog } from "../components/DashboardReportDialog";
import TuneRoundedIcon from "@mui/icons-material/TuneRounded";
import { DashboardCustomizeDialog } from "../components/DashboardCustomizeDialog";
import { defaultDashboardPreferences, loadDashboardPreferences, normalizeDashboardPreferences, dashboardStorageKey, widgetVisible, widgetSize, sectionVisible, type DashboardPreferences } from "../utils/dashboardPreferences";
import CalendarMonthRoundedIcon from "@mui/icons-material/CalendarMonthRounded";
import AccessTimeRoundedIcon from "@mui/icons-material/AccessTimeRounded";
import PendingActionsRoundedIcon from "@mui/icons-material/PendingActionsRounded";
import TaskAltRoundedIcon from "@mui/icons-material/TaskAltRounded";
import ErrorOutlineRoundedIcon from "@mui/icons-material/ErrorOutlineRounded";
import EventBusyRoundedIcon from "@mui/icons-material/EventBusyRounded";
import { fetchAttendance, fetchAthulyaSchedules, fetchServerClock, serverNow, type AttendanceRecord, type AthulyaSchedule } from "../api/client";
import { PerformanceAnalyticsDashboard } from "../components/PerformanceAnalyticsDashboard";
import { IntegrationMonitoringDashboard } from "../components/IntegrationMonitoringDashboard";
import { CallOperationsDashboard } from "../components/CallOperationsDashboard";
import { AttendanceTrendChart } from "../components/BusinessCharts";
import { HeaderDateControls, PageHeader, StatusChip } from "../components/OperationsUI";
import { appDateKey, formatAppDate } from "../utils/dateTime";
import { buildAttendanceDashboard, dutyCategories, dutyLabels, shiftDashboardDate, type DutyCategory } from "../utils/dashboardAttendance";

type Duty = ReturnType<typeof buildAttendanceDashboard>["selected"][number];
const colors: Record<DutyCategory,string> = { upcoming:"#b8751a", in_progress:"#356bd1", completed:"#19866a", attention:"#c44747", closed:"#758194" };
const icons = { upcoming:AccessTimeRoundedIcon, in_progress:PendingActionsRoundedIcon, completed:TaskAltRoundedIcon, attention:ErrorOutlineRoundedIcon, closed:EventBusyRoundedIcon };

async function fetchDashboardData(fromDate:string,toDate:string) {
  const schedules: AthulyaSchedule[] = [], records: AttendanceRecord[] = [];
  await Promise.all([
    (async () => {
      for (let offset=0;;offset+=500) {
        const batch = await fetchAthulyaSchedules({fromDate:shiftDashboardDate(fromDate,-1),toDate,limit:500,offset});
        schedules.push(...batch);
        if(batch.length<500) break;
      }
    })(),
    (async () => {
      for (let offset=0;;offset+=500) {
        const batch = await fetchAttendance({fromDate:shiftDashboardDate(fromDate,-1),toDate,dateMode:"overlap",limit:500,offset});
        records.push(...batch);
        if(batch.length<500) break;
      }
    })(),
  ]);
  return { schedules:[...new Map(schedules.map(row=>[row.id,row])).values()], records:[...new Map(records.map(row=>[row.sessionId,row])).values()] };
}

export function OverviewPage({isAdmin,userId}:{isAdmin:boolean;userId:string}) {
 const [preferences,setPreferences]=useState<DashboardPreferences>(()=>{try{return isAdmin?loadDashboardPreferences(userId,window.localStorage):defaultDashboardPreferences();}catch{return defaultDashboardPreferences();}});
 const [customize,setCustomize]=useState(false);
 const [reportOpen,setReportOpen]=useState(false);
 const savePreferences=(value:DashboardPreferences)=>{const next=normalizeDashboardPreferences(value);try{window.localStorage.setItem(dashboardStorageKey(userId),JSON.stringify(next));}catch{return false;}setPreferences(next);setDrilldown(null);return true;};
  const [dashboardDate,setDashboardDate] = useState(()=>appDateKey(new Date()));
  const [drilldown,setDrilldown] = useState<{title:string; duties:Duty[]; stageDetails?: {scheduleId:string;caregiver:string;confirmed:boolean;stage:string}[]} | null>(null);
  const [dutyPage,setDutyPage]=useState(0);
  const [dutyLimit,setDutyLimit]=useState(25);
  const clock = useQuery({queryKey:["server-clock"],queryFn:fetchServerClock,staleTime:refresh.clock,refetchInterval:refresh.clock});
  const [,tickClock]=useState(0);
  useEffect(()=>{const timer=window.setInterval(()=>tickClock(t=>t+1),refresh.dashboard);return()=>window.clearInterval(timer);},[]);
  const now = clock.data ? serverNow(clock.data).getTime() : Date.now();
  const today = appDateKey(new Date(now));
  const start = shiftDashboardDate(dashboardDate,-6);
  const needsAttendance=sectionVisible(preferences,"attendance")||(isAdmin&&(widgetVisible(preferences,"branch")||widgetVisible(preferences,"manager")));
  const needsTrend=widgetVisible(preferences,"attendance-trend");
  const historicalEnd=shiftDashboardDate(dashboardDate,-1);
  const query = useQuery({queryKey:["attendance","dashboard-v2",userId,dashboardDate,dashboardDate],queryFn:()=>fetchDashboardData(dashboardDate,dashboardDate),enabled:needsAttendance,staleTime:dashboardDate===today?25_000:refresh.history,refetchInterval:dashboardDate===today&&needsAttendance?refresh.dashboard:false});
  const history = useQuery({queryKey:["attendance","dashboard-v2",userId,start,historicalEnd],queryFn:()=>fetchDashboardData(start,historicalEnd),enabled:needsAttendance&&needsTrend,staleTime:refresh.history,refetchInterval:dashboardDate===today&&needsAttendance&&needsTrend?refresh.history:false});
  const model = useMemo(()=>{
    const old=needsTrend?history.data:undefined;
    const schedules=[...new Map([...(old?.schedules||[]),...(query.data?.schedules||[])].map(row=>[row.id,row])).values()];
    const records=[...new Map([...(old?.records||[]),...(query.data?.records||[])].map(row=>[row.sessionId,row])).values()];
    return buildAttendanceDashboard(schedules,records,dashboardDate,now);
  },[history.data,needsTrend,query.data,dashboardDate,now]);
  const ready = query.isSuccess;
  const trendReady = ready && (!needsTrend || history.isSuccess);
  const selectDate = (value:string)=>{setDashboardDate(value||today);setDrilldown(null);};
  const open = (title:string,duties:Duty[])=>{if(ready){setDutyPage(0);setDrilldown({title,duties});}};
  const openStages = (key:string, stage?:"checkIn"|"checkOut")=>{
    if(!ready)return;
    setDutyPage(0);
    const items=model.confirmations.filter(item=>item.key===key && (stage?item.stage===stage:item.confirmed));
    setDrilldown({title:stage ? (stage==="checkIn"?"Check-in":"Check-out")+" attendance" : "Confirmed attendance · "+key,duties:[...new Map(items.map(item=>[item.duty.schedule.id,item.duty])).values()],stageDetails:items.map(item=>({scheduleId:item.duty.schedule.id,caregiver:item.caregiver,confirmed:item.confirmed,stage:item.stage==="checkIn"?"Check-in":"Check-out"}))});
  };
  const categories = dutyCategories.map(key=>({key,label:dutyLabels[key],count:model.selected.filter(row=>row.category===key).length,color:colors[key],Icon:icons[key]}));
  const metrics=[{key:"all",label:"Total Duties",count:model.selected.length,color:"#356bd1",Icon:CalendarMonthRoundedIcon},...categories];
  const attention=model.selected.filter(row=>row.category==="attention");
  const dateText=formatAppDate(dashboardDate+"T12:00:00+05:30");
  return <Stack spacing={{xs:1.5,sm:2}} sx={{px:{xs:0.5,md:0},pb:{xs:0.5,md:0},minWidth:0}}>
    <PageHeader title="Dashboard" inlineMobileActions titleActions={<>
      <Tooltip title="Export report"><IconButton size="small" aria-label="Export report" onClick={()=>setReportOpen(true)} sx={{width:36,height:36,border:0,bgcolor:"transparent",color:"text.secondary","&:hover":{bgcolor:"action.hover",color:"text.primary"}}}><FileDownloadOutlinedIcon fontSize="small"/></IconButton></Tooltip>
      {isAdmin&&<Tooltip title="Customize dashboard"><IconButton aria-label="Customize dashboard" onClick={()=>setCustomize(true)} sx={{display:{xs:"inline-flex",md:"none"},width:44,height:44}}><TuneRoundedIcon fontSize="small"/></IconButton></Tooltip>}
    </>} actions={<HeaderDateControls label="Dashboard date" value={dashboardDate} today={today} max={today} onChange={selectDate} desktopWidth={175} desktopActions={isAdmin?<Button size="small" startIcon={<TuneRoundedIcon/>} onClick={()=>setCustomize(true)}>Customize</Button>:undefined}/>}/>
    {needsAttendance && (query.isError||(needsTrend&&history.isError)) && <Alert severity="error" action={<Button color="inherit" onClick={()=>{void query.refetch();if(needsTrend)void history.refetch();}}>Retry</Button>}>Could not load complete dashboard data.</Alert>}
    {needsAttendance && (query.isLoading||(needsTrend&&history.isLoading)) && <LinearProgress/>}
    {needsAttendance && dashboardDate!==today && <Typography variant="caption" color="text.secondary">Showing duties scheduled for {dateText} using their latest recorded status, not a historical snapshot.</Typography>}
    {preferences.order.filter(id=>(isAdmin||id==="attendance")&&sectionVisible(preferences,id)).map(id=><Box key={id} sx={{minWidth:0}}>
 {id==="attendance"&&<Stack spacing={dashboardSectionSpacing}><Typography variant="h6" sx={{fontSize:17,fontWeight:750,letterSpacing:"-.015em"}}>Attendance Overview</Typography>
 {widgetVisible(preferences,"duty-kpis")&&<DashboardWidgetGrid kind="kpi">
      {metrics.map(({key,label,count,color,Icon})=><DashboardWidget key={key} size={{xs:6,sm:4,lg:2}}><Card component="button" disabled={!ready} onClick={()=>open(label,model.selected.filter(row=>key==="all"||row.category===key))} sx={{...dashboardKpiSx,cursor:ready?"pointer":"default","&:hover":ready?{borderColor:color}:undefined}}>
        <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={0.75}><Typography variant="caption" color="text.secondary" fontWeight={650} sx={{minWidth:0,overflowWrap:"anywhere",lineHeight:1.3}}>{label}</Typography><Icon sx={{color,fontSize:20,flexShrink:0}}/></Stack>
        <Typography sx={{fontSize:{xs:23,sm:24},fontWeight:750,lineHeight:1.2,mt:{xs:1,sm:.75},fontVariantNumeric:"tabular-nums"}}>{ready?count.toLocaleString():"—"}</Typography>
      </Card></DashboardWidget>)}
    </DashboardWidgetGrid>}
 {widgetVisible(preferences,"confirmation")&&<DashboardWidgetGrid kind="confirmation">
      {(["checkIn","checkOut"] as const).map(stage=>{
        const item=model.progress[stage], percent=item.total?Math.round(100*item.confirmed/item.total):0;
        return <DashboardWidget key={stage} size={{xs:12,sm:6}}><Card component="button" disabled={!ready} onClick={()=>openStages(dashboardDate,stage)} sx={{...dashboardKpiSx,cursor:ready?"pointer":"default"}}>
          <Typography variant="subtitle2" fontWeight={700}>{stage==="checkIn"?"Check-in":"Check-out"} confirmation</Typography>
          <Stack direction="row" alignItems="baseline" justifyContent="space-between" sx={{my:1}}><Typography variant="h5" fontWeight={750}>{ready&&item.total?percent+"%":"—"}</Typography><Typography variant="body2" color="text.secondary">{ready?item.confirmed+" / "+item.total:"—"} caregiver stages</Typography></Stack>
          <LinearProgress variant="determinate" value={ready?percent:0} color="success" sx={{height:7,borderRadius:1}}/>
          <Typography variant="caption" color="text.secondary" sx={{display:"block",mt:1}}>{ready?item.total-item.confirmed+" not yet confirmed":"Loading attendance"}</Typography>
        </Card></DashboardWidget>;
      })}
    </DashboardWidgetGrid>}
 <DashboardWidgetGrid>
 {widgetVisible(preferences,"attendance-trend")&&<DashboardWidget size={widgetSize(preferences,"attendance-trend",7)}><SectionCard title="Attendance trend" center subtitle="Confirmed caregiver stages by scheduled date · last seven days">{trendReady?<AttendanceTrendChart points={model.trend} onSelectDay={key=>openStages(key)} compact/>:<Typography color="text.secondary" sx={{py:3}}>Attendance data unavailable</Typography>}</SectionCard></DashboardWidget>}
 {widgetVisible(preferences,"duty-status")&&<DashboardWidget size={widgetSize(preferences,"duty-status",5)}><SectionCard title="Duty status" center subtitle="One status per imported duty">
        <Box sx={{display:"flex",flexWrap:"wrap",alignItems:"center",justifyContent:"center",gap:2,minHeight:160}}>
          <Box sx={{width:140,height:140,flexShrink:0,borderRadius:"50%",background:ready&&model.selected.length?"conic-gradient("+categories.map((category,index)=>{const before=categories.slice(0,index).reduce((sum,c)=>sum+c.count,0)/model.selected.length*100;return category.color+" "+before+"% "+(before+category.count/model.selected.length*100)+"%";}).join(",")+")":"#e8edf3",display:"grid",placeItems:"center"}}><Box sx={{bgcolor:"background.paper",width:104,height:104,borderRadius:"50%",display:"grid",placeContent:"center",textAlign:"center"}}><Typography variant="h5" fontWeight={750}>{ready?model.selected.length:"—"}</Typography><Typography variant="caption" color="text.secondary">Total duties</Typography></Box></Box>
          <Stack spacing={.25} sx={{flex:"1 1 150px",minWidth:0}}>{categories.map(item=><Button key={item.key} color="inherit" disabled={!ready} onClick={()=>open(item.label,model.selected.filter(row=>row.category===item.key))} sx={{justifyContent:"flex-start",textTransform:"none",px:.5,py:.25,minHeight:28}}><Box sx={{width:9,height:9,bgcolor:item.color,mr:1,borderRadius:"2px"}}/><Typography variant="body2" sx={{flex:1,textAlign:"left"}}>{item.label}</Typography><Typography variant="body2" fontWeight={700}>{ready?item.count:"—"}</Typography></Button>)}</Stack>
        </Box>
      </SectionCard></DashboardWidget>}
 {widgetVisible(preferences,"attention")&&<DashboardWidget size={widgetSize(preferences,"attention",12)}><SectionCard title="Requires attention" subtitle="Duties with delayed, retry, escalation or unresolved attendance" action={<Button size="small" disabled={!ready} onClick={()=>open("Requires attention",attention)}>View all</Button>}>
      {ready&&!attention.length&&<Typography variant="body2" color="text.secondary" sx={{py:2}}>No duties require attention.</Typography>}
      {!ready&&<Typography variant="body2" color="text.secondary" sx={{py:2}}>Attendance data unavailable.</Typography>}
      <Stack divider={<Box sx={{borderBottom:"1px solid",borderColor:"divider"}}/>}>{ready&&attention.slice(0,5).map(row=><Stack key={row.schedule.id} direction={{xs:"column",sm:"row"}} spacing={1} alignItems={{sm:"center"}} sx={{py:1}}><Box sx={{flex:1,minWidth:0}}><Typography variant="body2" fontWeight={700}>{row.schedule.patient.name||"—"}</Typography><Typography variant="caption" color="text.secondary">{row.schedule.caregivers.map(c=>c.name||c.id).join(", ")||"No caregiver assigned"} · {row.schedule.athulyaScheduleId}</Typography></Box><StatusChip status={row.status}/><Button size="small" onClick={()=>open("Duty details",[row])}>Details</Button></Stack>)}</Stack>
    </SectionCard></DashboardWidget>}
 </DashboardWidgetGrid></Stack>}
 {id==="calls"&&<CallOperationsDashboard date={dashboardDate} isToday={dashboardDate===today} preferences={preferences}/>}
 {id==="integrations"&&<IntegrationMonitoringDashboard date={dashboardDate} isToday={dashboardDate===today} preferences={preferences}/>}
 {id==="performance"&&<PerformanceAnalyticsDashboard date={dashboardDate} isToday={dashboardDate===today} model={model} ready={ready} onOpenDuties={open} preferences={preferences}/>}
 </Box>)}
 {isAdmin&&!preferences.order.some(id=>sectionVisible(preferences,id))&&<Alert severity="info" action={<Button color="inherit" onClick={()=>setCustomize(true)}>Customize</Button>}>All dashboard widgets are hidden.</Alert>}
 {reportOpen&&<DashboardReportDialog initialDate={dashboardDate} today={today} now={now} isAdmin={isAdmin} userId={userId} onClose={()=>setReportOpen(false)}/>}
 {isAdmin&&customize&&<DashboardCustomizeDialog value={preferences} onClose={()=>setCustomize(false)} onSave={savePreferences}/>}
    <ResizableDetailsDialog open={Boolean(drilldown)} onClose={()=>setDrilldown(null)}>
      <DialogTitle><Typography variant="caption" display="block" color="text.secondary">Attendance overview</Typography><Typography variant="h6" fontWeight={750}>{drilldown?.title}</Typography></DialogTitle><DialogContent dividers>
        {!drilldown?.duties.length&&<Typography color="text.secondary">No matching duties.</Typography>}
        <Stack spacing={1}>{drilldown?.duties.slice(dutyPage*dutyLimit,(dutyPage+1)*dutyLimit).map(row=><Card key={row.schedule.id} variant="outlined" sx={{p:1.5,boxShadow:"none"}}><Stack direction="row" justifyContent="space-between" spacing={1}><Box><Typography variant="body2" fontWeight={700}>{row.schedule.patient.name||"—"}</Typography><Typography variant="caption" color="text.secondary">{row.schedule.athulyaScheduleId} · {row.schedule.service}</Typography></Box><StatusChip status={row.status}/></Stack><Typography variant="body2" sx={{mt:1}}>{row.schedule.caregivers.map(c=>c.name||c.id).join(", ")||"No caregiver assigned"}</Typography>{drilldown.stageDetails?.filter(item=>item.scheduleId===row.schedule.id).map((item,index)=><Typography key={index} variant="caption" display="block">{item.caregiver} · {item.stage} · {item.confirmed?"Confirmed":"Not confirmed"}</Typography>)}</Card>)}</Stack>
      </DialogContent>{drilldown&&<TablePagination component="div" count={drilldown.duties.length} page={dutyPage} onPageChange={(_,v)=>setDutyPage(v)} rowsPerPage={dutyLimit} onRowsPerPageChange={e=>{setDutyLimit(Number(e.target.value));setDutyPage(0);}} rowsPerPageOptions={[10,25,50]} sx={{flexShrink:0,overflowX:"auto"}}/>}<DetailsFooter onClose={()=>setDrilldown(null)}><Button component={RouterLink} to="/attendance" onClick={()=>setDrilldown(null)}>Open attendance</Button></DetailsFooter>
    </ResizableDetailsDialog>
  </Stack>;
}
