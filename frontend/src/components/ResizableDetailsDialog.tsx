import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Box, Dialog, type DialogProps } from "@mui/material";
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
type Props = Omit<DialogProps, "sx" | "PaperProps" | "maxWidth" | "fullWidth" | "scroll">;

export function ResizableDetailsDialog({ children, ...props }: Props) {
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
    sx={directoryProfileDialogSx}
    PaperProps={{ sx: { ...directoryProfilePaperSx,
      width: { xs: "100%", md: width + "vw" },
      maxWidth: { xs: 1200, md: "none" },
      position: "relative", display: "flex", flexDirection: "column",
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
