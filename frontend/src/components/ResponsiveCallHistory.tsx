import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Box, Button, Card, Stack, Typography } from "@mui/material";
import ArrowBackRoundedIcon from "@mui/icons-material/ArrowBackRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import PhoneRoundedIcon from "@mui/icons-material/PhoneRounded";
import { StatusChip } from "./OperationsUI";
import { buildCallTimeline, callOutcomeLabel } from "../utils/attendanceCallTimeline";
import { formatAppDateTime } from "../utils/dateTime";

type Timeline = ReturnType<typeof buildCallTimeline>;
type Props = {
  timeline: Timeline;
  selectedId?: string;
  onSelect: (id: string) => void;
  filterControl: ReactNode;
  evidence: ReactNode;
};
export const CALL_HISTORY_SPLIT_MIN_WIDTH = 720;
const paneHeight = "clamp(280px, 55dvh, 640px)";
const scrollSx = { minHeight:0, minWidth:0, overflowY:"auto", overscrollBehaviorY:"contain", scrollbarGutter:"stable" } as const;

function timeLabel(value: string | null) {
  if (!value) return "Time unavailable";
  const instant = new Date(value);
  return Number.isFinite(instant.getTime()) ? formatAppDateTime(instant, {day:"numeric",month:"short",year:"numeric",hour:"numeric",minute:"2-digit",timeZone:"Asia/Kolkata"}) : value;
}

export function ResponsiveCallHistory({timeline,selectedId,onSelect,filterControl,evidence}:Props) {
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const navigation = useRef<"open"|"back"|null>(null);
  const savedPosition = useRef({list:0,outer:0,id:""});
  const [wide,setWide] = useState(false);
  const [detailOpen,setDetailOpen] = useState(false);
  const selected = timeline.find(item=>item.attempt.id===selectedId);
  const mobileDetails = !wide && detailOpen && Boolean(selected);
  const showEvidence = Boolean(selected) && (wide || mobileDetails);

  // The drawer is resizable. Use its actual content width, not the viewport breakpoint.
  useLayoutEffect(()=>{
    const element=root.current;
    if(!element)return;
    const measure=()=>setWide(element.clientWidth>=CALL_HISTORY_SPLIT_MIN_WIDTH);
    measure();
    if(typeof ResizeObserver!=="undefined"){
      const observer=new ResizeObserver(measure);
      observer.observe(element);
      return ()=>observer.disconnect();
    }
    window.addEventListener("resize",measure);
    return ()=>window.removeEventListener("resize",measure);
  },[]);
  const outerScroller=()=>root.current?.closest<HTMLElement>(".MuiDialogContent-root");
  const selectCall=(id:string)=>{
    if(!wide){
      savedPosition.current={list:list.current?.scrollTop||0,outer:outerScroller()?.scrollTop||0,id};
      navigation.current="open";
      setDetailOpen(true);
    }else{
      setDetailOpen(false);
    }
    onSelect(id);
  };
  const returnToList=()=>{
    navigation.current="back";
    setDetailOpen(false);
  };

  // Reset only the evidence scroll on a different attempt, never the history scroll.
  useLayoutEffect(()=>{
    if(details.current) details.current.scrollTop=0;
  },[selectedId,showEvidence]);
  useLayoutEffect(()=>{
    const action=navigation.current;
    if(action==="open"&&mobileDetails){
      const scroller=outerScroller();
      if(scroller&&root.current)scroller.scrollTop+=root.current.getBoundingClientRect().top-scroller.getBoundingClientRect().top;
      back.current?.focus({preventScroll:true});
      navigation.current=null;
    }else if(action==="back"&&!mobileDetails){
      if(list.current)list.current.scrollTop=savedPosition.current.list;
      const scroller=outerScroller();
      if(scroller)scroller.scrollTop=savedPosition.current.outer;
      Array.from(list.current?.querySelectorAll<HTMLButtonElement>("button[data-call-id]")||[])
        .find(button=>button.dataset.callId===savedPosition.current.id)?.focus({preventScroll:true});
      navigation.current=null;
    }
  },[mobileDetails]);

  return <Box ref={root} sx={{minWidth:0}}>
    <Stack spacing={1}>
      <Box sx={{display:mobileDetails?"none":"block"}}>{filterControl}</Box>
      <Box sx={{display:"grid",gridTemplateColumns:wide?"minmax(260px, 2fr) minmax(0, 3fr)":"minmax(0, 1fr)",border:"1px solid",borderColor:"divider",borderRadius:1.5,overflow:"hidden",height:paneHeight}}>
        <Stack sx={{display:mobileDetails?"none":"flex",minWidth:0,minHeight:0,borderRight:wide?"1px solid":"none",borderColor:"divider"}}>
          <Box sx={{flexShrink:0,px:1.5,py:1,bgcolor:"background.paper",borderBottom:"1px solid",borderColor:"divider"}}>
            <Typography variant="subtitle2" fontWeight={750}>Call history ({timeline.length})</Typography>
            <Typography variant="caption" color="text.secondary">Latest first · IST</Typography>
          </Box>
          <Box ref={list} role="region" aria-label="Call history list" tabIndex={0} sx={{...scrollSx,flex:1,p:1}}>
            {!timeline.length?<Alert severity="info">No recorded attempts for this stage and recipient.</Alert>:<Stack spacing={0.75}>
              {[...timeline].reverse().map(item=><Fragment key={item.attempt.id}>
                <Card component="button" type="button" variant="outlined" data-call-id={item.attempt.id} aria-pressed={selectedId===item.attempt.id} onClick={()=>selectCall(item.attempt.id)} sx={{textAlign:"left",fontFamily:"inherit",cursor:"pointer",p:1,minWidth:0,bgcolor:selectedId===item.attempt.id?"action.selected":"background.paper",borderColor:selectedId===item.attempt.id?"primary.main":"divider","&:focus-visible":{outline:"2px solid",outlineColor:"primary.main",outlineOffset:-2}}}>
                  <Stack direction="row" spacing={1} alignItems="flex-start">
                    <PhoneRoundedIcon fontSize="small" color="action"/>
                    <Box sx={{flex:1,minWidth:0}}>
                      <Typography variant="body2" fontWeight={700} sx={{overflowWrap:"anywhere"}}>{item.label}</Typography>
                      <Typography variant="caption" display="block" color="text.secondary">{item.role} · {timeLabel(item.attempt.scheduledAt)}</Typography>
                      {item.escalation&&<Typography variant="caption" display="block" color="warning.main">Care Manager escalation</Typography>}
                      {callOutcomeLabel(item.attempt)&&<Typography variant="caption" display="block" color="text.secondary" sx={{overflowWrap:"anywhere"}}>{callOutcomeLabel(item.attempt)}</Typography>}
                      <Stack direction="row" alignItems="center" spacing={0.5} flexWrap="wrap" useFlexGap sx={{mt:0.5}}><StatusChip compact status={item.attempt.status}/>{item.attempt.durationSeconds!=null&&<Typography variant="caption" color="text.secondary">{item.attempt.durationSeconds}s</Typography>}</Stack>
                    </Box>
                    <ChevronRightRoundedIcon fontSize="small" color={selectedId===item.attempt.id?"primary":"action"}/>
                  </Stack>
                </Card>
              </Fragment>)}
            </Stack>}
          </Box>
        </Stack>
        {(wide||mobileDetails)&&<Stack sx={{minWidth:0,minHeight:0}}>
          <Box sx={{flexShrink:0,px:1.5,py:1,bgcolor:"background.paper",borderBottom:"1px solid",borderColor:"divider"}}>
            {!wide&&<Button ref={back} size="small" startIcon={<ArrowBackRoundedIcon/>} onClick={returnToList} sx={{mb:0.5}}>Back to call history</Button>}
            <Typography variant="subtitle2" fontWeight={750}>{selected?.label||"Selected call details"}</Typography>
            {selected&&<Typography variant="caption" color="text.secondary">{selected.role} · {timeLabel(selected.attempt.scheduledAt)}</Typography>}
          </Box>
          <Box ref={details} role="region" aria-label="Selected call details" tabIndex={0} sx={{...scrollSx,flex:1,p:{xs:1.25,sm:1.75}}}>
            {showEvidence?<Box key={selectedId}>{evidence}</Box>:<Typography variant="body2" color="text.secondary">Select a call to review its details.</Typography>}
          </Box>
        </Stack>}
      </Box>
    </Stack>
  </Box>;
}
