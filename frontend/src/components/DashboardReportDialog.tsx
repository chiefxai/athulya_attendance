import {useState} from "react";
import {Alert,Box,Button,Card,Dialog,DialogActions,DialogContent,DialogTitle,LinearProgress,MenuItem,Stack,Table,TableBody,TableCell,TableHead,TablePagination,TableRow,TextField,Typography} from "@mui/material";
import PictureAsPdfOutlinedIcon from "@mui/icons-material/PictureAsPdfOutlined";
import DownloadRoundedIcon from "@mui/icons-material/DownloadRounded";
import {directoryProfileDialogSx,directoryProfilePaperSx,OperationsTable} from "./OperationsUI";
import {reportPreset,reportRangeError,type ReportPeriod,type ReportRange} from "../utils/reportRange";
import {loadDashboardReport,downloadReportCsv,openReportPdf,type DashboardReport} from "../utils/dashboardReport";
export function DashboardReportDialog({initialDate,today,now,onClose}:{initialDate:string;today:string;now:number;onClose:()=>void}){
 const [period,setPeriod]=useState<ReportPeriod>("daily");
 const [anchor,setAnchor]=useState(initialDate||today);
 const [range,setRange]=useState<ReportRange>(()=>reportPreset("daily",initialDate||today,today));
 const [report,setReport]=useState<DashboardReport|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState("");
 const [page,setPage]=useState(0),[limit,setLimit]=useState(25);
 const validation=reportRangeError(range,today);
 const invalidate=()=>{setReport(null);setError("");setPage(0);};
 const changePeriod=(next:ReportPeriod)=>{setPeriod(next);if(next!=="custom")setRange(reportPreset(next,anchor,today));invalidate();};
 const changeAnchor=(value:string)=>{if(!value||value>today)return;setAnchor(value);if(period!=="custom")setRange(reportPreset(period,value,today));invalidate();};
 const generate=async()=>{if(validation||busy)return;setBusy(true);setError("");setReport(null);setPage(0);try{setReport(await loadDashboardReport(range,now));}catch{setError("Unable to generate the complete report. Please retry.");}finally{setBusy(false);}};
 const pdf=()=>{if(report&&!openReportPdf(report))setError("Allow pop-ups for this site, then try Generate PDF again.");};
 return <Dialog open onClose={()=>{if(!busy)onClose();}} maxWidth={false} sx={directoryProfileDialogSx} PaperProps={{sx:{...directoryProfilePaperSx,width:{xs:"100%",md:820},maxWidth:"100%"}}}>
 <DialogTitle>Generate Report<Typography variant="body2" color="text.secondary">Attendance summary and detailed caregiver records · IST</Typography></DialogTitle>
 <DialogContent dividers sx={{minHeight:0}}>
 <Stack spacing={{xs:1,sm:2}}>
  <TextField select size="small" label="Report period" value={period} disabled={busy} onChange={e=>changePeriod(e.target.value as ReportPeriod)}><MenuItem value="daily">Daily report</MenuItem><MenuItem value="weekly">Weekly report (Monday–Sunday)</MenuItem><MenuItem value="monthly">Monthly report</MenuItem><MenuItem value="custom">Custom date range</MenuItem></TextField>
  {period!=="custom"?<TextField type="date" label={period==="daily"?"Report date":period==="weekly"?"Select a day in the week":"Select a day in the month"} size="small" value={anchor} disabled={busy} onChange={e=>changeAnchor(e.target.value)} InputLabelProps={{shrink:true}} inputProps={{max:today}}/>:<Stack direction={{xs:"column",sm:"row"}} spacing={1}><TextField fullWidth type="date" label="From date" size="small" value={range.from} disabled={busy} onChange={e=>{setRange(old=>({...old,from:e.target.value}));invalidate();}} InputLabelProps={{shrink:true}} inputProps={{max:today}}/><TextField fullWidth type="date" label="To date" size="small" value={range.to} disabled={busy} onChange={e=>{setRange(old=>({...old,to:e.target.value}));invalidate();}} InputLabelProps={{shrink:true}} inputProps={{min:range.from,max:today}}/></Stack>}
  <Typography variant="body2" color="text.secondary">Period: {range.from||"—"} to {range.to||"—"} · inclusive. Current week/month ends today; maximum 366 days.</Typography>
  {validation&&<Alert severity="warning">{validation}</Alert>}{error&&<Alert severity="error">{error}</Alert>}
  <Button variant="contained" disabled={busy||Boolean(validation)} onClick={()=>void generate()}>{busy?"Generating report…":"Generate preview"}</Button>
  {busy&&<LinearProgress/>}
  {report&&<>
   <Typography variant="subtitle2" fontWeight={750}>Attendance summary</Typography>
   <Box sx={{display:"grid",gridTemplateColumns:{xs:"repeat(2,minmax(0,1fr))",sm:"repeat(3,minmax(0,1fr))"},gap:1}}>{[{label:"Total duties",count:report.total},...report.categories,{label:"Check-in confirmed",count:report.checkIn.confirmed+" / "+report.checkIn.total},{label:"Check-out confirmed",count:report.checkOut.confirmed+" / "+report.checkOut.total}].map(m=><Card key={m.label} variant="outlined" sx={{p:{xs:.75,sm:1.25},borderRadius:1.5,boxShadow:"none"}}><Typography variant="caption" color="text.secondary">{m.label}</Typography><Typography variant="h6" fontWeight={750}>{m.count}</Typography></Card>)}</Box>
   <Typography variant="caption" color="text.secondary">Latest recorded status, not a historical snapshot. Imported duties overlapping the range count once. Confirmation totals use scheduled stage dates.</Typography>
   <Typography variant="subtitle2" fontWeight={750}>Duty details · {report.rows.length.toLocaleString()} caregiver rows</Typography>
   <OperationsTable sx={{maxHeight:360,overflow:"auto"}}><Table stickyHeader size="small" sx={{minWidth:840}}><TableHead><TableRow>{["Patient / schedule","Caregiver / branch","Scheduled duty","Check-in","Check-out","Duty status","Backend delivery"].map(h=><TableCell key={h}>{h}</TableCell>)}</TableRow></TableHead><TableBody>{report.rows.slice(page*limit,(page+1)*limit).map(r=><TableRow key={r.id}><TableCell>{r.patient}<Typography variant="caption" display="block">{r.assignment}</Typography></TableCell><TableCell>{r.caregiver}<Typography variant="caption" display="block">{r.branch}</Typography></TableCell><TableCell>{r.start}<Typography variant="caption" display="block">to {r.end}</Typography></TableCell><TableCell>{r.checkIn}<Typography variant="caption" display="block">{r.actualIn}</Typography></TableCell><TableCell>{r.checkOut}<Typography variant="caption" display="block">{r.actualOut}</Typography></TableCell><TableCell>{r.status}</TableCell><TableCell>{r.delivery}</TableCell></TableRow>)}{!report.rows.length&&<TableRow><TableCell colSpan={7} align="center">No matching duties</TableCell></TableRow>}</TableBody></Table></OperationsTable>
   <TablePagination component="div" count={report.rows.length} page={page} rowsPerPage={limit} onPageChange={(_,v)=>setPage(v)} onRowsPerPageChange={e=>{setLimit(Number(e.target.value));setPage(0);}} rowsPerPageOptions={[10,25,50,100]} sx={{overflowX:"auto"}}/>
  </>}
 </Stack>
 </DialogContent>
 <DialogActions sx={{flexWrap:"wrap"}}><Button disabled={busy} onClick={onClose}>Close</Button><Button disabled={!report||busy} startIcon={<DownloadRoundedIcon/>} onClick={()=>{if(report)downloadReportCsv(report);}}>Download CSV</Button><Button variant="contained" disabled={!report||busy} startIcon={<PictureAsPdfOutlinedIcon/>} onClick={pdf}>Generate PDF</Button></DialogActions>
 </Dialog>;
}
