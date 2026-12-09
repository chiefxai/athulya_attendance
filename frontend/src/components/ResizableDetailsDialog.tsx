import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Box, Button, Dialog, DialogActions, Stack, Typography, type DialogProps } from "@mui/material";
import { directoryProfileDialogSx, directoryProfilePaperSx } from "./OperationsUI";

const MIN = 45, DEFAULT = 70, MAX = 95;
const STORAGE_KEY = "athulya.details-panel-width";
const clamp = (width: number) => Math.round(Math.max(MIN, Math.min(MAX, width)) * 10) / 10;
function readWidth() {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored !== null && Number.isFinite(Number(stored)) ? clamp(Number(stored)) : DEFAULT;
  } catch { return DEFAULT; }
}
type Props = Omit<DialogProps, "sx" | "PaperProps" | "maxWidth" | "fullWidth" | "scroll"> & { mobileBottomSheet?: boolean };

export function ResizableDetailsDialog({ children, mobileBottomSheet = false, ...props }: Props) {
  const [width, setWidth] = useState(readWidth);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ id: number; x: number; width: number } | null>(null);
  useEffect(() => {
    if (props.open) setWidth(readWidth());
    else { drag.current = null; setDragging(false); }
  }, [props.open]);

  const resize = (next: number) => {
    const value = clamp(next);
    setWidth(value);
    try { window.localStorage.setItem(STORAGE_KEY, String(value)); } catch { /* Optional preference. */ }
  };
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, width };
    setDragging(true);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    resize(active.width + (active.x - event.clientX) / window.innerWidth * 100);
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const keyboardResize = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 5 : 1;
    const next = event.key === "ArrowLeft" ? width + step :
      event.key === "ArrowRight" ? width - step :
      event.key === "Home" ? MIN : event.key === "End" ? MAX :
      event.key === "Enter" ? DEFAULT : null;
    if (next === null) return;
    event.preventDefault();
    resize(next);
  };
  return <Dialog {...props} fullWidth maxWidth={false} scroll="paper"
    sx={mobileBottomSheet ? { "& .MuiDialog-container": { justifyContent:"flex-end", alignItems:{xs:"flex-end",md:"stretch"} } } : directoryProfileDialogSx}
    PaperProps={{ sx: { ...directoryProfilePaperSx,
      width: { xs: "100%", md: width + "vw" },
      maxWidth: { xs: 1200, md: "none" },
      ...(mobileBottomSheet ? { height:{xs:"92dvh",md:"100dvh"}, maxHeight:{xs:"92dvh",md:"100dvh"}, borderRadius:{xs:"12px 12px 0 0",md:0} } : {}),
      position: "relative", display: "flex", flexDirection: "column",
      bgcolor:"background.paper",
      "& > .MuiDialogTitle-root": { px:{xs:1.5,md:2.5}, py:1.5, fontSize:"1.125rem", fontWeight:750, flexShrink:0, overflowWrap:"anywhere" },
      "& > .MuiDialogContent-root": { px:{xs:1.5,md:2.5}, py:1.5, bgcolor:"background.paper", minHeight:0, overflowY:"auto", flex:"1 1 auto" },
      "& > .MuiTabs-root": { flexShrink:0, minHeight:44, "& .MuiTab-root":{minHeight:44,textTransform:"none",fontSize:"0.8125rem",fontWeight:650} },
    } }}>
    <Box role="separator" aria-label="Resize details panel" aria-orientation="vertical"
      aria-valuemin={MIN} aria-valuemax={MAX} aria-valuenow={Math.round(width)}
      aria-valuetext={Math.round(width) + "% of viewport"} tabIndex={0}
      title="Drag to resize. Double-click or press Enter to reset."
      onPointerDown={start} onPointerMove={move} onPointerUp={finish}
      onPointerCancel={finish} onLostPointerCapture={finish}
      onDoubleClick={() => resize(DEFAULT)} onKeyDown={keyboardResize}
      sx={{
        display: { xs: "none", md: "block" },
        position: "absolute", top: 0, bottom: 0, left: 0, width: 8, zIndex: 2,
        cursor: "ew-resize", touchAction: "none", userSelect: "none",
        bgcolor: dragging ? "primary.main" : "transparent",
        outline: "none",
        "&:hover, &:focus-visible": { bgcolor: "primary.main" },
        "&::after": { content: '""', position: "absolute", top: "50%", left: 2,
          width: 4, height: 40, borderRadius: 2, transform: "translateY(-50%)",
          bgcolor: dragging ? "common.white" : "divider",
        },
        "&:hover::after, &:focus-visible::after": { bgcolor: "common.white" },
      }}
    />
    {children}
  </Dialog>;
}

/** Non-scrolling footer. The paper already supplies the mobile safe-area inset. */
export function DetailsFooter({onClose,disabled=false,mobileOnly=false,closeLabel="Close",children}:{onClose:()=>void;disabled?:boolean;mobileOnly?:boolean;closeLabel?:string;children?:ReactNode}) {
  return <DialogActions disableSpacing sx={{display:{xs:"flex",md:mobileOnly?"none":"flex"},flexShrink:0,flexWrap:"wrap",gap:1,justifyContent:"flex-end",px:{xs:1.5,md:2},py:1,bgcolor:"background.paper",borderTop:"1px solid",borderColor:"divider"}}>
    {children && <Box sx={{display:"flex",alignItems:"center",flexWrap:"wrap",gap:1,flex:"1 1 auto",minWidth:0}}>{children}</Box>}
    <Button variant="outlined" color="inherit" size="small" onClick={onClose} disabled={disabled} sx={{width:"auto",minWidth:76,minHeight:{xs:44,md:32},px:1.5,flexShrink:0}}>{closeLabel}</Button>
  </DialogActions>;
}

/** Flat, readable sections inside a detail panel; no nested card chrome. */
export function DetailsSection({title,subtitle,children}:{title:string;subtitle?:string;children:ReactNode}) {
  return <Box component="section" sx={{minWidth:0,pb:1.5,borderBottom:"1px solid",borderColor:"divider"}}>
    <Stack spacing={1.25}>
      <Box><Typography variant="subtitle2" component="h3" fontWeight={750}>{title}</Typography>{subtitle&&<Typography variant="caption" color="text.secondary">{subtitle}</Typography>}</Box>
      {children}
    </Stack>
  </Box>;
}
export function DetailsField({label,children}:{label:string;children:ReactNode}) {
  return <Stack spacing={0.25} sx={{minWidth:0}}><Typography variant="caption" color="text.secondary">{label}</Typography><Box sx={{fontSize:"0.875rem",fontWeight:550,overflowWrap:"anywhere"}}>{children ?? "—"}</Box></Stack>;
}
export function DetailsAdditional({title="Additional information",children}:{title?:string;children:ReactNode}) {
  return <Box component="details" sx={{borderBottom:"1px solid",borderColor:"divider",pb:1}}>
    <Box component="summary" sx={{cursor:"pointer",py:1.25,fontSize:"0.875rem",fontWeight:650,color:"text.secondary","&:focus-visible":{outline:"2px solid",outlineColor:"primary.main"}}}>{title}</Box>
    <Box sx={{pt:0.5,pb:1}}>{children}</Box>
  </Box>;
}
