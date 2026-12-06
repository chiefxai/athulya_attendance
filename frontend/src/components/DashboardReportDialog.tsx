import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Alert,Box,Button,Card,Checkbox,Dialog,DialogActions,DialogContent,FormControlLabel,LinearProgress,MenuItem,Stack,Table,TableBody,TableCell,TableHead,TablePagination,TableRow,TextField,ToggleButton,ToggleButtonGroup,Typography} from "@mui/material";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import {directoryProfileDialogSx,directoryProfilePaperSx,DirectoryProfileTitle,OperationsTable} from "./OperationsUI";
import {reportPreset,reportRangeError,type ReportPeriod,type ReportRange} from "../utils/reportRange";
import {loadDashboardReport,loadReportSource} from "../utils/dashboardReport";
import {defaultReportOptions,reportTypes,stageStatuses,reportFilterOptions,includesAttendance,orgWide,type DashboardReport,type ReportOptions,type ReportType,type ReportStage,type ReportTable} from "../utils/reportModel";
import {downloadReport,openReportPdf,type ReportFormat} from "../utils/reportExport";
const colors:Record<string,string>={"Completed":"#178264","Upcoming":"#94a3b8","Calling / Processing":"#1557c0","Delayed":"#c07b24","Retry":"#dc2626","Review":"#c44747","Escalation":"#F59E0B","Unreachable":"#c44747","Not answered":"#c44747","Not attempted":"#64748b","Unassigned":"#64748b","Closed":"#64748b","Other":"#64748b"};
function ReportPreviewTable({table}:{table:ReportTable}){
 const [page,setPage]=useState(0),[limit,setLimit]=useState(10);
 return <Box sx={{minWidth:0}}>
  <Typography variant="subtitle1" fontWeight={750} sx={{mb:.75}}>{table.name} · {table.rows.length.toLocaleString()} rows</Typography>
  {table.note&&<Typography variant="caption" color="text.secondary" display="block" sx={{mb:1}}>{table.note}</Typography>}
  <OperationsTable sx={{maxHeight:360,overflow:"auto"}}><Table size="small" stickyHeader sx={{minWidth:Math.max(280,table.columns.length*100)}}><TableHead><TableRow>{table.columns.map(c=><TableCell key={c} sx={{fontWeight:750,whiteSpace:"nowrap"}}>{c}</TableCell>)}</TableRow></TableHead><TableBody>
   {table.rows.slice(page*limit,(page+1)*limit).map((r,i)=><TableRow key={page*limit+i}>{r.map((cell,j)=><TableCell key={j} sx={{overflowWrap:"anywhere"}}>{cell}</TableCell>)}</TableRow>)}
   {!table.rows.length&&<TableRow><TableCell colSpan={table.columns.length} align="center">No matching records</TableCell></TableRow>}
  </TableBody></Table></OperationsTable>
  {table.rows.length>10&&<TablePagination component="div" count={table.rows.length} page={page} rowsPerPage={limit} onPageChange={(_,v)=>setPage(v)} onRowsPerPageChange={e=>{setLimit(Number(e.target.value));setPage(0);}} rowsPerPageOptions={[10,25,50,100]} sx={{overflowX:"auto"}}/>}
 </Box>;
}
export function DashboardReportDialog({initialDate,today,now,isAdmin,onClose}:{initialDate:string;today:string;now:number;isAdmin:boolean;onClose:()=>void}){
 const [period,setPeriod]=useState<ReportPeriod>("daily");
 const [anchor,setAnchor]=useState(initialDate||today);
 const [range,setRange]=useState<ReportRange>(()=>reportPreset("daily",initialDate||today,today));
 const [options,setOptions]=useState<ReportOptions>({...defaultReportOptions});
 const [format,setFormat]=useState<ReportFormat>("xlsx");
 const [report,setReport]=useState<DashboardReport|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState("");
 const [preview,setPreview]=useState(false);
 const wide=orgWide(options.type),attendance=includesAttendance(options.type);
 const validation=reportRangeError(range,today)||(wide&&((Date.parse(range.to)-Date.parse(range.from))/86400000+1>31)?"Call and integration reports support up to 31 days per export.":null);
 const source=useQuery({queryKey:["report-source",range.from,range.to],queryFn:()=>loadReportSource(range),enabled:!validation&&attendance&&!preview,staleTime:30000,refetchOnWindowFocus:false,retry:1});
 const filters=reportFilterOptions(source.data?.schedules||[],options.branch,options.manager);
 const invalidate=()=>{setReport(null);setError("");};
 const update=(next:Partial<ReportOptions>)=>{setOptions(old=>({...old,...next}));invalidate();};
 const clearFilters=()=>({branch:"",manager:"",caregiver:"",inStatus:"",outStatus:"",stage:"both" as const});
 const changePeriod=(next:ReportPeriod)=>{setPeriod(next);if(next!=="custom")setRange(reportPreset(next,anchor,today));update(clearFilters());};
 const changeAnchor=(value:string)=>{if(!value||value>today)return;setAnchor(value);if(period!=="custom")setRange(reportPreset(period,value,today));update(clearFilters());};
 const changeType=(type:ReportType)=>update({type,...clearFilters()});
 const changeRange=(next:Partial<ReportRange>)=>{setRange(old=>({...old,...next}));update(clearFilters());};
 const content=options.summary||options.details||options.charts||(attendance&&(options.variance||options.attempts||options.integration))||["caregiver","manager","branch"].includes(options.type);
 const generate=async()=>{
  if(validation||busy||!content)return;
  setBusy(true);setError("");setReport(null);
  try{
   const refreshed=attendance?await source.refetch():undefined;
   if(attendance&&(!refreshed?.data||refreshed.isError))throw Error("Attendance data unavailable.");
   const snapshot=refreshed?.data;
   // Refetch can retain stale data after an error; reject failed refreshes.
   const generated=await loadDashboardReport(range,now,options,snapshot||{schedules:[],records:[]});
   setReport(generated);setPreview(true);
  }catch{setError("Unable to generate the complete report. Please retry or choose a smaller date range.");}finally{setBusy(false);}
 };
 const exportFile=()=>{if(!report)return;setError("");try{if(format==="pdf"){if(!openReportPdf(report))setError("Allow pop-ups for this site, then try PDF again.");}else downloadReport(report,format);}catch{setError("Unable to export this report. Choose a smaller range or retry.");}};
 const filterSelect=(label:string,value:string,entries:[string,string][],onChange:(value:string)=>void)=><TextField select fullWidth size="small" label={label} value={value} disabled={busy||source.isFetching} onChange={e=>onChange(e.target.value)}><MenuItem value="">All</MenuItem>{entries.map(([id,name])=><MenuItem key={id} value={id}>{name}</MenuItem>)}</TextField>;
 const statusSelect=(label:string,value:string,onChange:(value:string)=>void)=><TextField select fullWidth size="small" label={label} value={value} disabled={busy} onChange={e=>onChange(e.target.value)}><MenuItem value="">All statuses</MenuItem>{stageStatuses.map(s=><MenuItem key={s} value={s}>{s}</MenuItem>)}</TextField>;
 const check=(key:"summary"|"details"|"charts"|"variance"|"attempts"|"integration"|"ids",label:string)=><FormControlLabel control={<Checkbox checked={options[key]} disabled={busy} onChange={e=>update({[key]:e.target.checked})}/>} label={label}/>;
 const reset=()=>{setOptions({...defaultReportOptions});setPeriod("daily");setAnchor(initialDate||today);setRange(reportPreset("daily",initialDate||today,today));setFormat("xlsx");invalidate();};
 return <Dialog open onClose={()=>{if(!busy)onClose();}} maxWidth={false} sx={directoryProfileDialogSx} PaperProps={{sx:{...directoryProfilePaperSx,width:{xs:"100%",md:960},maxWidth:"100%"}}}>
  <DirectoryProfileTitle onClose={()=>{if(!busy)onClose();}}>Report Center<Typography variant="body2" color="text.secondary">Configure, preview and export operational reports · IST</Typography></DirectoryProfileTitle>
  <DialogContent dividers sx={{minHeight:0,px:{xs:1.5,md:3}}}>
   <Stack spacing={2}>
    <ToggleButtonGroup value={preview?"preview":"config"} exclusive fullWidth size="small" disabled={busy} onChange={(_,v)=>{if(v==="config"){setPreview(false);setError("");}else if(v==="preview"&&report)setPreview(true);}}>
     <ToggleButton value="config">1. Configuration</ToggleButton><ToggleButton value="preview" disabled={!report}>2. Report preview</ToggleButton>
    </ToggleButtonGroup>
    {error&&<Alert severity="error">{error}</Alert>}
    {!preview&&<>
     <Typography variant="subtitle1" fontWeight={750}>Report configuration</Typography>
     <TextField select label="Report type" size="small" value={options.type} disabled={busy} onChange={e=>changeType(e.target.value as ReportType)}>{reportTypes.filter(([id])=>isAdmin||id==="attendance"||id==="exceptions").map(([id,label])=><MenuItem key={id} value={id}>{label}</MenuItem>)}</TextField>
     <ToggleButtonGroup fullWidth size="small" exclusive value={period} disabled={busy} onChange={(_,v)=>{if(v)changePeriod(v as ReportPeriod);}} sx={{"& .MuiToggleButton-root":{px:.5}}}>{(["daily","weekly","monthly","custom"] as const).map(p=><ToggleButton key={p} value={p}>{p[0].toUpperCase()+p.slice(1)}</ToggleButton>)}</ToggleButtonGroup>
     {period!=="custom"?<TextField type="date" label={period==="daily"?"Report date":period==="weekly"?"Select a day in the week":"Select a day in the month"} size="small" value={anchor} disabled={busy} onChange={e=>changeAnchor(e.target.value)} InputLabelProps={{shrink:true}} inputProps={{max:today}}/>:<Stack direction={{xs:"column",sm:"row"}} spacing={1}><TextField fullWidth type="date" label="From date" size="small" value={range.from} disabled={busy} onChange={e=>changeRange({from:e.target.value})} InputLabelProps={{shrink:true}} inputProps={{max:today}}/><TextField fullWidth type="date" label="To date" size="small" value={range.to} disabled={busy} onChange={e=>changeRange({to:e.target.value})} InputLabelProps={{shrink:true}} inputProps={{min:range.from,max:today}}/></Stack>}
     <Typography variant="caption" color="text.secondary">{range.from||"—"} to {range.to||"—"} · inclusive · current week/month ends today.</Typography>
     {validation&&<Alert severity="warning">{validation}</Alert>}
     {wide?<Alert severity="info">This report uses organization-wide data. Branch, manager, caregiver and attendance-stage filters are not applied to call or integration reports. Maximum 31 days.</Alert>:<>
      <Stack direction="row" justifyContent="space-between" alignItems="center"><Typography variant="subtitle1" fontWeight={750}>Filters</Typography><Button size="small" disabled={busy} onClick={()=>update(clearFilters())}>Reset filters</Button></Stack>
      {source.isFetching&&<LinearProgress/>}{source.isError&&<Alert severity="error" action={<Button onClick={()=>void source.refetch()} size="small">Retry</Button>}>Unable to load filter options.</Alert>}
      <Box sx={{display:"grid",gridTemplateColumns:{xs:"1fr",sm:"repeat(3,minmax(0,1fr))"},gap:1.25}}>
       {filterSelect("Branch",options.branch,filters.branches,v=>update({branch:v,manager:"",caregiver:""}))}
       {filterSelect("Care manager",options.manager,filters.managers,v=>update({manager:v,caregiver:""}))}
       {filterSelect("Caregiver",options.caregiver,filters.caregivers,v=>update({caregiver:v}))}
      </Box>
      <Typography variant="subtitle1" fontWeight={750}>Attendance stages</Typography>
      <ToggleButtonGroup exclusive fullWidth size="small" value={options.stage} disabled={busy} onChange={(_,v)=>{if(v)update({stage:v as ReportStage,inStatus:"",outStatus:""});}}><ToggleButton value="both">Both</ToggleButton><ToggleButton value="checkIn">Check-in</ToggleButton><ToggleButton value="checkOut">Check-out</ToggleButton></ToggleButtonGroup>
      <Stack direction={{xs:"column",sm:"row"}} spacing={1}>{options.stage!=="checkOut"&&statusSelect("Check-in status",options.inStatus,v=>update({inStatus:v}))}{options.stage!=="checkIn"&&statusSelect("Check-out status",options.outStatus,v=>update({outStatus:v}))}</Stack>
     </>}
     <Typography variant="subtitle1" fontWeight={750}>Report contents</Typography>
     <Box sx={{display:"grid",gridTemplateColumns:{xs:"1fr",sm:"repeat(2,minmax(0,1fr))"},gap:0}}>
      {check("summary","Executive summary and KPIs")}{check("details","Detailed records")}{check("charts","Status breakdown and charts")}{attendance&&check("variance","Attendance punctuality")}{attendance&&check("attempts","Caregiver and manager call counts")}{attendance&&check("integration","Attendance delivery status")}{check("ids","Identification fields")}
     </Box>
     <Typography variant="subtitle1" fontWeight={750}>Export format</Typography>
     <ToggleButtonGroup exclusive fullWidth size="small" value={format} disabled={busy} onChange={(_,v)=>{if(v)setFormat(v as ReportFormat);}}><ToggleButton value="xlsx">Excel (.xlsx)</ToggleButton><ToggleButton value="pdf">PDF</ToggleButton><ToggleButton value="csv">CSV</ToggleButton></ToggleButtonGroup>
     <Typography variant="caption" color="text.secondary">Excel includes separate worksheets; CSV includes a Section column; PDF opens a printable report.</Typography>
     <Button disabled={busy} onClick={reset}>Reset all</Button>
     {busy&&<LinearProgress/>}
    </>}
    {preview&&report&&<>
     <Box sx={{borderBottom:"2px solid",borderColor:"primary.main",pb:1.5}}><Typography variant="overline" color="primary" fontWeight={750}>ATHULYA AI · Operations & Attendance</Typography><Typography variant="h5" fontWeight={750}>{report.title}</Typography><Typography variant="body2" color="text.secondary">{report.range.from} to {report.range.to} · IST</Typography><Typography variant="caption" display="block">{report.scope}</Typography><Typography variant="caption" color="text.secondary">Generated: {report.generatedAt}</Typography></Box>
     {report.notes.map(n=><Alert severity="info" key={n}>{n}</Alert>)}
     {report.summary&&<Box sx={{display:"grid",gridTemplateColumns:{xs:"repeat(2,minmax(0,1fr))",md:"repeat(4,minmax(0,1fr))"},gap:1}}>{report.metrics.map(m=><Card key={m.label} variant="outlined" sx={{p:1.5,boxShadow:"none",minWidth:0}}><Typography variant="caption" color="text.secondary">{m.label}</Typography><Typography variant="h5" fontWeight={750}>{m.value}</Typography></Card>)}</Box>}
     {(report.summary||report.charts)&&report.stages.length>0&&<Box sx={{display:"grid",gridTemplateColumns:{xs:"1fr",sm:"repeat(2,minmax(0,1fr))"},gap:1.5}}>{report.stages.map(s=><Card key={s.name} variant="outlined" sx={{p:1.75,boxShadow:"none"}}><Typography variant="subtitle1" fontWeight={750}>{s.name} summary</Typography><Typography variant="h5" fontWeight={750} color="success.main">{s.eligible?(s.confirmed/s.eligible*100).toFixed(1)+"%":"—"}</Typography><Typography variant="caption">{s.confirmed} / {s.eligible} eligible confirmed · {s.total} stages</Typography>{report.charts&&<Box sx={{display:"flex",height:8,borderRadius:1,overflow:"hidden",bgcolor:"#e8edf3",my:1.5}}>{s.counts.map(c=><Box key={c.label} sx={{width:(s.total?100*c.count/s.total:0)+"%",bgcolor:colors[c.label]}}/>)}</Box>}<Stack spacing={.5} sx={{mt:1}}>{s.counts.map(c=><Stack direction="row" key={c.label} alignItems="center" justifyContent="space-between"><Stack direction="row" spacing={.75} alignItems="center"><Box sx={{width:7,height:7,borderRadius:"50%",bgcolor:colors[c.label]}}/><Typography variant="body2">{c.label}</Typography></Stack><Typography variant="body2" fontWeight={700}>{c.count}</Typography></Stack>)}</Stack></Card>)}</Box>}
     {report.tables.map(t=><ReportPreviewTable key={t.name} table={t}/>)}
    </>}
   </Stack>
  </DialogContent>
  <DialogActions sx={{flexWrap:"wrap",px:{xs:1.5,md:3}}}><Button disabled={busy} onClick={onClose}>Close</Button>{preview?<><Button onClick={()=>setPreview(false)}>Edit configuration</Button><Button variant="contained" startIcon={<DownloadRoundedIcon/>} onClick={exportFile}>{format==="pdf"?"Print / Save PDF":"Download "+format.toUpperCase()}</Button></>:<Button variant="contained" disabled={busy||Boolean(validation)||!content||(attendance&&source.isFetching)} onClick={()=>void generate()}>{busy?"Generating…":"Generate report preview"}</Button>}</DialogActions>
 </Dialog>;
}
