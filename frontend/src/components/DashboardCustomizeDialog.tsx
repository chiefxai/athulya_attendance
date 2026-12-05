import {useState} from "react";
import {Alert,Box,Button,Checkbox,Dialog,DialogActions,DialogContent,DialogTitle,FormControlLabel,IconButton,MenuItem,Stack,TextField,Typography} from "@mui/material";
import KeyboardArrowUpRoundedIcon from "@mui/icons-material/KeyboardArrowUpRounded";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import {directoryProfileDialogSx,directoryProfilePaperSx} from "./OperationsUI";
import {dashboardSections,defaultDashboardPreferences,moveDashboardSection,widgetVisible,type DashboardPreferences,type DashboardWidgetId,type WidgetWidth} from "../utils/dashboardPreferences";
export function DashboardCustomizeDialog({value,onClose,onSave}:{value:DashboardPreferences;onClose:()=>void;onSave:(value:DashboardPreferences)=>boolean}){
 const [draft,setDraft]=useState(value),[error,setError]=useState(false);
 const toggle=(id:DashboardWidgetId,checked:boolean)=>setDraft(old=>({...old,hidden:checked?old.hidden.filter(w=>w!==id):[...new Set([...old.hidden,id])]}));
 const width=(id:DashboardWidgetId,value:WidgetWidth)=>setDraft(old=>({...old,widths:{...old.widths,[id]:value}}));
 return <Dialog open onClose={onClose} maxWidth={false} sx={directoryProfileDialogSx} PaperProps={{sx:directoryProfilePaperSx}}>
 <DialogTitle>Customize Dashboard<Typography variant="body2" color="text.secondary">Choose widgets, section order and desktop widths. Changes apply when saved.</Typography></DialogTitle>
 <DialogContent dividers><Stack spacing={{xs:1,sm:1.5}}>
 {error&&<Alert severity="warning">Browser storage is unavailable. Preferences could not be saved.</Alert>}
 <Typography variant="caption" color="text.secondary">Saved for your account in this browser only. Mobile widgets remain responsive.</Typography>
 {draft.order.map((id,index)=>{const section=dashboardSections.find(s=>s.id===id)!;return <Box key={id} sx={{border:"1px solid",borderColor:"divider",borderRadius:1.5,p:{xs:.75,sm:1.5}}}>
 <Stack direction="row" alignItems="center" justifyContent="space-between"><Typography variant="subtitle2" fontWeight={750}>{section.label}</Typography><Stack direction="row"><IconButton size="small" aria-label={"Move "+section.label+" up"} disabled={index===0} onClick={()=>setDraft(old=>moveDashboardSection(old,id,-1))}><KeyboardArrowUpRoundedIcon/></IconButton><IconButton size="small" aria-label={"Move "+section.label+" down"} disabled={index===draft.order.length-1} onClick={()=>setDraft(old=>moveDashboardSection(old,id,1))}><KeyboardArrowDownRoundedIcon/></IconButton></Stack></Stack>
 {section.widgets.map(w=><Stack key={w.id} direction="row" alignItems="center" justifyContent="space-between" spacing={1} sx={{minHeight:44}}><FormControlLabel sx={{flex:1,mr:0}} control={<Checkbox size="small" checked={widgetVisible(draft,w.id)} onChange={e=>toggle(w.id,e.target.checked)}/>} label={<Typography variant="body2">{w.label}</Typography>}/>{!w.fixed&&<TextField select size="small" value={draft.widths[w.id]||"default"} onChange={e=>width(w.id,e.target.value as WidgetWidth)} disabled={!widgetVisible(draft,w.id)} inputProps={{"aria-label":w.label+" width"}} sx={{width:118,flexShrink:0}}><MenuItem value="default">Default</MenuItem><MenuItem value="half">Half width</MenuItem><MenuItem value="full">Full width</MenuItem></TextField>}</Stack>)}
 </Box>;})}</Stack></DialogContent>
 <DialogActions sx={{flexWrap:"wrap"}}><Button onClick={()=>{setDraft(defaultDashboardPreferences());setError(false);}}>Restore default</Button><Box sx={{flex:1}}/><Button onClick={onClose}>Cancel</Button><Button variant="contained" onClick={()=>{if(onSave(draft))onClose();else setError(true);}}>Save layout</Button></DialogActions></Dialog>;
}
