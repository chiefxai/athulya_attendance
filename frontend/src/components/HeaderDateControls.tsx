import { useState, type ReactNode } from "react";
import { Box, Button, IconButton, Popover, Stack, Typography, useMediaQuery } from "@mui/material";
import CalendarMonthRoundedIcon from "@mui/icons-material/CalendarMonthRounded";
import ChevronLeftRoundedIcon from "@mui/icons-material/ChevronLeftRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import KeyboardDoubleArrowLeftRoundedIcon from "@mui/icons-material/KeyboardDoubleArrowLeftRounded";
import KeyboardDoubleArrowRightRoundedIcon from "@mui/icons-material/KeyboardDoubleArrowRightRounded";
import { calendarMonthDays, formatHeaderCalendarDate, shiftCalendarMonth } from "../utils/headerCalendar";

const controlSx = {
  height: 44, minHeight: 44, minWidth: 0, boxSizing: "border-box",
  borderRadius: 1, flexShrink: 0, py: 0, whiteSpace: "nowrap",
} as const;

export function HeaderDateControls({ label, value, today, onChange, max, desktopWidth = 190, desktopActions }: {
  label: string; value: string; today: string; onChange: (value: string) => void;
  max?: string; desktopWidth?: number; desktopActions?: ReactNode;
}) {
  const mobile = useMediaQuery(theme => theme.breakpoints.down("md"));
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [month, setMonth] = useState(() => shiftCalendarMonth(value || today, 0) || shiftCalendarMonth(today, 0) || "2026-01-01");
  const monthLabel = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(month + "T00:00:00Z"));
  const allowedMonth = (offset: number) => {
    const target = shiftCalendarMonth(month, offset);
    return target && (!max || target <= max) ? target : null;
  };
  const move = (offset: number) => { const next = allowedMonth(offset); if (next) setMonth(next); };
  const select = (next: string) => {
    if (!next || (max && next > max)) return;
    onChange(next); setAnchor(null);
  };

  return <Box sx={{ display: "flex", alignItems: "center", gap: 1, width: "auto", minWidth: 0 }}>
    {!mobile && desktopActions && <Box sx={{ display: "flex", alignItems: "center", flexShrink: 0 }}>{desktopActions}</Box>}
    <Button variant="outlined" color="inherit" aria-label={label + ": " + formatHeaderCalendarDate(value)} title={label} aria-haspopup="dialog" aria-expanded={Boolean(anchor)}
      onClick={event => {
        const selected = max && value > max ? max : (value || today);
        setMonth(shiftCalendarMonth(selected, 0) || shiftCalendarMonth(today, 0) || month);
        setAnchor(event.currentTarget);
      }}
      sx={{ ...controlSx, width: mobile ? "auto" : desktopWidth, px: mobile ? 0.75 : 1.25, display: "flex", alignItems: "center", justifyContent: mobile ? "center" : "space-between", gap: 0.75, borderColor: "divider", bgcolor: "background.paper", color: "text.primary" }}>
      <Box component="span" sx={{ display: "flex", alignItems: "center", lineHeight: 1, fontSize: mobile ? 12 : 14, fontWeight: 650, fontVariantNumeric: "tabular-nums" }}>{formatHeaderCalendarDate(value, mobile)}</Box>
      <CalendarMonthRoundedIcon aria-hidden="true" sx={{ fontSize: mobile ? 17 : 20, color: "text.secondary", flexShrink: 0 }} />
    </Button>
    {!mobile && <Button size="small" variant="outlined" onClick={() => select(today)} disabled={value === today || Boolean(max && today > max)} sx={{ ...controlSx, px: 1.5 }}>Today</Button>}
    <Popover open={Boolean(anchor)} anchorEl={anchor} onClose={() => setAnchor(null)}
      anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}
      PaperProps={{ sx: { p: 1.5, mt: 0.75, width: "min(344px, calc(100vw - 24px))", boxSizing: "border-box", borderRadius: 1.5 } }}>
      <Stack role="dialog" aria-label={label} spacing={1}>
        <Typography variant="caption" color="text.secondary">{label}</Typography>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 0.25 }}>
          <IconButton size="small" aria-label="Previous year" disabled={!allowedMonth(-12)} onClick={() => move(-12)}><KeyboardDoubleArrowLeftRoundedIcon fontSize="small" /></IconButton>
          <IconButton size="small" aria-label="Previous month" disabled={!allowedMonth(-1)} onClick={() => move(-1)}><ChevronLeftRoundedIcon fontSize="small" /></IconButton>
          <Typography variant="subtitle2" aria-live="polite" sx={{ flex: 1, textAlign: "center", lineHeight: 1.3 }}>{monthLabel}</Typography>
          <IconButton size="small" aria-label="Next month" disabled={!allowedMonth(1)} onClick={() => move(1)}><ChevronRightRoundedIcon fontSize="small" /></IconButton>
          <IconButton size="small" aria-label="Next year" disabled={!allowedMonth(12)} onClick={() => move(12)}><KeyboardDoubleArrowRightRoundedIcon fontSize="small" /></IconButton>
        </Box>
        <Box role="group" aria-label={monthLabel + " dates"} sx={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 0.25 }}>
          {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map(day => <Typography key={day} variant="caption" color="text.secondary" textAlign="center">{day}</Typography>)}
          {calendarMonthDays(month).map((day, index) => day ? <Button key={day} size="small" variant={day === value ? "contained" : day === today ? "outlined" : "text"}
            color={day === value || day === today ? "primary" : "inherit"} disabled={Boolean(max && day > max)} aria-label={formatHeaderCalendarDate(day)} aria-pressed={day === value} aria-current={day === today ? "date" : undefined}
            onClick={() => select(day)} sx={{ minWidth: 0, minHeight: 36, p: 0, borderRadius: 1, fontVariantNumeric: "tabular-nums" }}>{Number(day.slice(-2))}</Button> : <Box key={"blank-" + index} aria-hidden="true" />)}
        </Box>
        <Button fullWidth variant="outlined" onClick={() => select(today)} disabled={value === today || Boolean(max && today > max)} sx={{ ...controlSx, px: 1.5 }}>Today</Button>
      </Stack>
    </Popover>
  </Box>;
}
