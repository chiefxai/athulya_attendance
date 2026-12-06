import { attendanceClosureLabel } from "../utils/attendanceDuty";
import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Alert, Avatar, Box, Button, ButtonBase, Card, CardContent, Chip, DialogTitle, Drawer, IconButton, InputAdornment, Menu, MenuItem, Popover, Stack, TableContainer, TextField, Typography, useMediaQuery } from "@mui/material";
import type { TableContainerProps } from "@mui/material/TableContainer";
import FilterListRoundedIcon from "@mui/icons-material/FilterListRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import MoreVertRoundedIcon from "@mui/icons-material/MoreVertRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import PhoneRoundedIcon from "@mui/icons-material/PhoneRounded";
import CalendarMonthRoundedIcon from "@mui/icons-material/CalendarMonthRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import ArrowBackRoundedIcon from "@mui/icons-material/ArrowBackRounded";

export function DemoDataNotice({ children = "Illustrative preview data — live feeds will appear when the backend list and analytics APIs are connected." }: { children?: string }) {
  return <Alert severity="info" icon={false} sx={{ py: 0, border: "1px solid #dbe6ff", bgcolor: "#f2f6ff", color: "#49618a", "& .MuiAlert-message": { py: 0.85, fontSize: 12 } }}>{children}</Alert>;
}

export const PageHeaderTargetContext = createContext<HTMLElement | null>(null);

export function PageHeader({ title, actions, titleActions, showOutboundOnly = false, inlineMobileActions = false }: { eyebrow?: string; title: string; description?: string; actions?: ReactNode; titleActions?: ReactNode; showOutboundOnly?: boolean; inlineMobileActions?: boolean }) {
  const target = useContext(PageHeaderTargetContext);
  if (!target) return null;
  return createPortal(
    <Box sx={{ display: "flex", flexDirection: { xs: inlineMobileActions ? "row" : "column", md: "row" }, justifyContent: "space-between", alignItems: { xs: inlineMobileActions ? "center" : "stretch", md: "center" }, gap: { xs: inlineMobileActions ? 0.5 : 0.75, md: 2 }, width: "100%", minWidth: 0 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: { xs: 0.5, md: 1 }, minWidth: 0, flex: { xs: inlineMobileActions ? "1 1 0" : "0 0 auto", md: 1 }, minHeight: { xs: 44, md: "auto" } }}>
        <Typography component="h1" variant="h5" sx={{ fontWeight: 750, fontSize: { xs: inlineMobileActions ? 17 : 19, sm: 21, md: 24 }, lineHeight: 1.25, minWidth: 0, flex: { xs: 1, md: "0 1 auto" }, overflowWrap: "anywhere", whiteSpace: { xs: inlineMobileActions ? "nowrap" : "normal", md: "normal" }, overflow: { xs: inlineMobileActions ? "hidden" : "visible", md: "visible" }, textOverflow: "ellipsis" }} title={title}>{title}</Typography>
        {showOutboundOnly && <Chip label="Outbound only" size="small" sx={{ bgcolor: "#edf6f2", color: "#246b59", fontWeight: 650, flexShrink: 0 }} />}
        {titleActions && <Box sx={{ display: "flex", alignItems: "center", flexShrink: 0, gap: { xs: inlineMobileActions ? 0 : 0.25, md: 0.25 }, ml: { xs: "auto", md: 0 }, "& .MuiIconButton-root": { width: { xs: inlineMobileActions ? 40 : 44, md: 36 }, height: { xs: 44, md: 36 } } }}>{titleActions}</Box>}
      </Box>
      {actions && <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap", minWidth: 0, maxWidth: "100%", width: { xs: inlineMobileActions ? "auto" : "100%", md: "auto" }, justifyContent: { xs: inlineMobileActions ? "flex-end" : "flex-start", md: "flex-end" }, flexShrink: { xs: inlineMobileActions ? 0 : 1, md: 0 }, "& > *": { minWidth: 0, maxWidth: "100%" } }}>{actions}</Box>}
    </Box>,
    target,
  );
}

// MUI's default input height is a content-box line height. Adding border-box
// without replacing that height leaves insufficient space for native date text.
// Give the input a full-height content area and reset Safari's date value layout.
const headerDateFieldSx = {
  minWidth: 0,
  "& .MuiOutlinedInput-root": {
    height: 44,
    minWidth: 0,
    alignItems: "center",
    borderRadius: 1,
    boxSizing: "border-box",
  },
  "& .MuiInputBase-input": {
    height: "100%",
    minWidth: 0,
    width: "100%",
    boxSizing: "border-box",
    padding: "0 10px",
    fontSize: 16,
    lineHeight: 1.5,
    color: "text.primary",
    fontVariantNumeric: "tabular-nums",
    "&::-webkit-date-and-time-value": {
      textAlign: "left",
      margin: 0,
      minHeight: "1.5em",
      lineHeight: 1.5,
    },
    "&::-webkit-datetime-edit": { padding: 0, lineHeight: 1.5 },
    "&::-webkit-datetime-edit-fields-wrapper": { padding: 0 },
    "&::-webkit-calendar-picker-indicator": { margin: 0, flexShrink: 0 },
  },
  "& .MuiInputLabel-root": { fontSize: 14 },
} as const;

/** Compact mobile date control; desktop retains its existing date field and Today button. */
export function HeaderDateControls({ label, value, today, onChange, max, desktopWidth = 190, desktopActions }: { label: string; value: string; today: string; onChange: (value: string) => void; max?: string; desktopWidth?: number; desktopActions?: ReactNode }) {
  const mobile = useMediaQuery(theme => theme.breakpoints.down("md"));
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const date = new Date(value + "T00:00:00Z");
  const shortDate = Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" }).format(date);
  const select = (next: string) => { onChange(next || today); setAnchor(null); };
  if (mobile) return <>
    <Button variant="outlined" color="inherit" aria-label={label + ": " + value} aria-haspopup="dialog" aria-expanded={Boolean(anchor)} onClick={event => setAnchor(event.currentTarget)}
      sx={{ minWidth: 0, minHeight: 44, px: 0.75, gap: 0.5, fontSize: 12, fontWeight: 650, whiteSpace: "nowrap", borderColor: "divider", borderRadius: 1, color: "text.primary" }}>
      <CalendarMonthRoundedIcon sx={{ fontSize: 17, color: "text.secondary" }} />{shortDate}
    </Button>
    <Popover open={Boolean(anchor)} anchorEl={anchor} onClose={() => setAnchor(null)}
      anchorOrigin={{ vertical: "bottom", horizontal: "right" }} transformOrigin={{ vertical: "top", horizontal: "right" }}
      PaperProps={{ sx: { p: 1.5, mt: 0.5, width: "min(280px, calc(100vw - 24px))", borderRadius: 1.5 } }}>
      <Stack role="dialog" aria-label={label} spacing={1}>
        <TextField type="date" size="small" fullWidth label={label} value={value} onChange={event => { if (event.target.value) select(event.target.value); }}
          InputLabelProps={{ shrink: true }} inputProps={max ? { max } : undefined} sx={headerDateFieldSx} />
        <Button variant="outlined" fullWidth onClick={() => select(today)} disabled={value === today} sx={{ minHeight: 44, borderRadius: 1 }}>Today</Button>
      </Stack>
    </Popover>
  </>;
  return <Box sx={{ display: "flex", alignItems: "center", gap: 1, width: "auto", minWidth: 0 }}>
    {desktopActions && <Box sx={{ display: "flex", alignItems: "center", flexShrink: 0 }}>{desktopActions}</Box>}
    <TextField type="date" size="small" label={label} value={value} onChange={event => onChange(event.target.value || today)} InputLabelProps={{ shrink: true }} inputProps={max ? { max } : undefined}
      sx={{ ...headerDateFieldSx, flex: "0 0 auto", width: desktopWidth }} />
    <Button size="small" onClick={() => onChange(today)} disabled={value === today} variant="outlined" sx={{ minHeight: 44, flexShrink: 0, px: 1.5, whiteSpace: "nowrap", borderRadius: 1 }}>Today</Button>
  </Box>;
}

// Shared directory list styles: all four operational lists use the same shell,
// scroll region and footer rather than independently sized table cards.
export const operationsListCardSx={display:"flex",flexDirection:"column",flex:{xs:"0 0 auto",md:"1 1 0"},minHeight:0,minWidth:0,overflow:{xs:"visible",md:"hidden"},borderRadius:{xs:1,md:1}} as const;
export const operationsListTableSx={flex:1,minHeight:0,overflow:"auto"} as const;
export const operationsListMobileSx={p:0.5,minHeight:0,minWidth:0,display:"grid",gridTemplateColumns:{xs:"minmax(0,1fr)",sm:"repeat(2,minmax(0,1fr))"},gap:0.75,"& > *":{m:"0 !important",minWidth:0}} as const;
export const operationsListPaginationSx={flexShrink:0,overflowX:"auto","& .MuiTablePagination-toolbar":{px:{xs:0.5,md:2},minHeight:{xs:44,md:52}},"& .MuiTablePagination-selectLabel, & .MuiTablePagination-displayedRows":{fontSize:{xs:12,sm:14}}} as const;

export function OperationsTable({ children, sx, ...props }: TableContainerProps) {
  return <TableContainer
    {...props}
    sx={[
      {
        width: "100%",
        overflowX: "auto",
        "& .MuiTableHead-root .MuiTableCell-root": {
          bgcolor: "#f7f9fc",
          fontWeight: 750,
          whiteSpace: "nowrap",
        },
        "& .MuiTableBody-root .MuiTableRow-root:hover": { bgcolor: "action.hover" },
      },
      ...(Array.isArray(sx) ? sx : sx ? [sx] : []),
    ]}
  >{children}</TableContainer>;
}

const DirectoryMobileCardContext = createContext(false);

export function DirectoryMobileCard({ children }: { children: ReactNode }) {
  return <Card variant="outlined" sx={{ minWidth: 0, borderColor: "#e2e8f0", borderRadius: 1, bgcolor: "#fff", boxShadow: "none", overflow: "hidden" }}>
    <CardContent sx={{ p: { xs: 1, sm: 1.25 }, "&:last-child": { pb: { xs: 1, sm: 1.25 } } }}>
      <DirectoryMobileCardContext.Provider value={true}>{children}</DirectoryMobileCardContext.Provider>
    </CardContent>
  </Card>;
}

/** The detail trigger is a button, not a clickable card containing other buttons.
 * Status chips, phone links and menus remain independent keyboard/touch targets.
 */
export function DirectoryMobileHeader({ name, subtitle, avatar = false, status, actions, onOpen }: { name: string; subtitle?: ReactNode; avatar?: boolean; status?: ReactNode; actions?: ReactNode; onOpen: () => void }) {
  const initials = (name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("") || "?").toUpperCase();
  return <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, minWidth: 0 }}>
    <ButtonBase onClick={onOpen} aria-label={"View details for " + name}
      sx={{ flex: "1 1 0", minWidth: 0, minHeight: 44, borderRadius: 1, textAlign: "left", justifyContent: "flex-start", alignItems: "center", gap: 0.75, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 1 } }}>
      {avatar && <Avatar aria-hidden="true" variant="rounded" sx={{ width: 34, height: 34, flexShrink: 0, bgcolor: "primary.light", color: "primary.main", fontSize: 12, fontWeight: 750, borderRadius: 1 }}>{initials}</Avatar>}
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography component="span" display="block" sx={{ fontSize: 14, lineHeight: 1.3, fontWeight: 750, overflowWrap: "anywhere" }}>{name}</Typography>
        {subtitle != null && <Typography component="span" display="block" variant="caption" color="text.secondary" sx={{ lineHeight: 1.35, fontSize: 11, overflowWrap: "anywhere" }}>{subtitle}</Typography>}
      </Box>
      {status != null && <Box component="span" sx={{ maxWidth: "46%", minWidth: 0, flexShrink: 1, "& .MuiChip-root": { maxWidth: "100%", height: "auto", minHeight: 22 }, "& .MuiChip-label": { whiteSpace: "normal", overflowWrap: "anywhere", px: 0.75, py: 0.25, fontSize: 11, lineHeight: 1.2 } }}>{status}</Box>}
      <ChevronRightRoundedIcon aria-hidden="true" sx={{ color: "text.secondary", fontSize: 19, flexShrink: 0 }} />
    </ButtonBase>
    {actions && <Box sx={{ flexShrink: 0, "& .MuiIconButton-root": { width: 40, height: 44 } }}>{actions}</Box>}
  </Box>;
}

export function DirectoryMobileField({ label, children }: { label: string; children: ReactNode }) {
  const flat = useContext(DirectoryMobileCardContext);
  return <Box sx={flat ? { minWidth: 0, height: "100%", "& .MuiButton-root": { maxWidth: "100%", minWidth: 0, justifyContent: "flex-start", overflowWrap: "anywhere", whiteSpace: "normal", minHeight: 36 } } : { minWidth: 0, height: "100%", p: { xs: 0.75, sm: 1.15 }, border: "1px solid #edf1f5", borderRadius: 1, bgcolor: "#f8fafc" }}>
    <Typography variant="caption" color="text.secondary" fontWeight={flat ? 500 : 700} sx={{ display: "block", mb: flat ? 0.25 : 0.35, fontSize: flat ? 11 : undefined, letterSpacing: flat ? 0 : ".025em" }}>{label}</Typography>
    <Typography component="div" variant="body2" fontWeight={600} sx={{ fontSize: flat ? 13 : undefined, overflowWrap: "anywhere" }}>{children || "—"}</Typography>
  </Box>;
}

/** Existing full-screen mobile detail panels get an immediate, labelled back control. */
export function DirectoryProfileTitle({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return <DialogTitle><Box sx={{ display: "flex", alignItems: "center", gap: { xs: 0.5, md: 0 }, minWidth: 0 }}>
    <IconButton aria-label="Back to records" onClick={onClose} sx={{ display: { xs: "inline-flex", md: "none" }, width: 44, height: 44, flexShrink: 0 }}><ArrowBackRoundedIcon /></IconButton>
    <Box sx={{ minWidth: 0, flex: 1, overflowWrap: "anywhere" }}>{children}</Box>
  </Box></DialogTitle>;
}

export function MetricCard({ label, value, detail, icon, tint = "#e9efff", accent = "#1557c0", tag, onClick, compact = false }: { label: string; value: string; detail?: string; icon: ReactNode; tint?: string; accent?: string; tag?: string; onClick?: () => void; compact?: boolean }) {
  return <Card onClick={onClick} role={onClick ? "button" : undefined} tabIndex={onClick ? 0 : undefined} onKeyDown={onClick ? (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onClick(); } } : undefined} sx={{ height: "100%", minWidth: 0, cursor: onClick ? "pointer" : undefined, transition: "box-shadow .18s ease, transform .18s ease", "&:hover": onClick ? { transform: "translateY(-2px)", boxShadow: 4 } : undefined, "&:focus-visible": onClick ? { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 } : undefined }}>
    <CardContent sx={{ p: compact ? { xs: 1, sm: 1.5 } : { xs: 1, sm: 2.25 }, minWidth: 0, "&:last-child": { pb: compact ? { xs: 1, sm: 1.5 } : undefined } }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}><Box sx={{ width: compact ? 30 : 38, height: compact ? 30 : 38, display: "grid", placeItems: "center", borderRadius: 2.5, bgcolor: tint, color: accent, "& .MuiSvgIcon-root": { fontSize: compact ? 18 : 24 } }}>{icon}</Box>{tag && <Chip size="small" label={tag} sx={{ height: 22, bgcolor: tint, color: accent, fontSize: 10, fontWeight: 700 }} />}</Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mt: compact ? 1 : 2, fontSize: compact ? 12 : undefined }}>{label}</Typography>
      <Typography sx={{ fontSize: compact ? 23 : 27, lineHeight: 1.15, fontWeight: 750, letterSpacing: "-.035em", mt: .25 }}>{value}</Typography>
      {detail && <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: compact ? .35 : .65, lineHeight: compact ? 1.25 : undefined }}>{detail}</Typography>}
    </CardContent>
  </Card>;
}

export function StatusChip({ status, compact = false, labelOverride, onClick }: { status: string; compact?: boolean; labelOverride?: string; onClick?: () => void }) {
  const normalized = String(status || "unknown").toLowerCase().trim().replaceAll(/[_-]+/g, " ").replaceAll(/\s+/g, " ");
  const compactLabels: Record<string, string> = {
    "attention required": "Review",
    "needs review": "Review",
    "call not placed": "Not placed",
    "not attempted": "Not attempted",
    "call scheduled": "Scheduled",
    "not placed": "Not placed",
    "not answered": "No answer",
    "no answer": "No answer",
    "retry scheduled": "Retry",
    retry: "Retry",
    escalated: "Escalated",
    unresolved: "Follow-up",
    delayed: "Callback",
    completed: "Done",
    confirmed: "Done",
    "checked in": "Checked In",
    "checked out": "Checked Out",
    "check in": "Check-in",
    "check out": "Check-out",
    "in progress": "In progress",
    "pending check in": "Pending check-in",
    "missing check out": "Missing check-out",
  };
  const label = compact ? compactLabels[normalized] || normalized : ["not placed", "call not placed"].includes(normalized) ? "Call Not Placed" : normalized === "call scheduled" ? "Call Scheduled" : normalized === "not answered" ? "Not Answered" : normalized === "unresolved" ? "Needs manual follow-up" : normalized === "check in" ? "Check-in" : normalized === "check out" ? "Check-out" : normalized;
  const color = ["verified", "confirmed", "completed", "checked in", "checked out", "active", "synced", "delivered", "check in", "check out"].includes(normalized) ? "success"
    : ["not placed", "not attempted", "not answered", "no answer", "call not placed", "missed", "needs review", "attention required", "critical", "failed", "exception", "unreachable", "retry", "retry scheduled", "unresolved", "missing check out"].includes(normalized) ? "error"
      : ["delayed", "late", "retrying", "retry scheduled", "call scheduled", "escalated", "pending", "pending check in", "queued", "in progress", "calling", "processing", "high"].includes(normalized) ? "warning" : "default";
  const escalationColors = normalized === "retry" || normalized === "retry scheduled" || normalized === "unresolved"
    ? { bgcolor: "#DC2626", color: "#fff", "&.MuiChip-filled": { bgcolor: "#DC2626" } }
    : normalized === "escalated" ? { bgcolor: "#F59E0B", color: "#1f2937", "&.MuiChip-filled": { bgcolor: "#F59E0B" } } : {};
  return <Chip size="small" color={color} variant={color === "default" ? "outlined" : "filled"} label={labelOverride ?? label} onClick={onClick} clickable={onClick ? true : undefined} sx={{ textTransform: "capitalize", fontWeight: 650, ...escalationColors, ...(compact ? { height: 22, fontSize: "0.72rem", "& .MuiChip-label": { px: 0.8 } } : {}) }} />;
}

export function SectionCard({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: ReactNode; children: ReactNode }) {
  return <Card sx={{ height: "100%", minWidth: 0 }}><CardContent sx={{ p: { xs: 1, sm: 2.75 }, minWidth: 0 }}><Stack direction={{ xs: "column", sm: "row" }} justifyContent="space-between" alignItems="flex-start" spacing={{xs:1,sm:1.5}} sx={{ mb: { xs: 1, sm: 2.25 }, minWidth: 0 }}><Box sx={{ minWidth: 0, flex: 1 }}><Typography variant="h6" sx={{ fontSize: 17 }}>{title}</Typography>{subtitle && <Typography variant="body2" color="text.secondary" sx={{ mt: .4 }}>{subtitle}</Typography>}</Box>{action}</Stack>{children}</CardContent></Card>;
}


export function SearchFilterBar({
  search,
  onSearchChange,
  searchLabel,
  filters,
  actions,
  activeFilters = 0,
  onClearFilters,
  resultCount,
  resultLabel = "results",
  showResultCount = true,
  filterSummary,
  showDone = false,
}: {
  search: string;
  onSearchChange: (value: string) => void;
  searchLabel: string;
  filters: ReactNode;
  actions?: ReactNode;
  activeFilters?: number;
  onClearFilters?: () => void;
  resultCount: number;
  resultLabel?: string;
  showResultCount?: boolean;
  filterSummary?: string;
  showDone?: boolean;
}) {
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const open = Boolean(anchorEl);
  const isMobile=useMediaQuery(theme=>theme.breakpoints.down("md"));
  const filterBody=<Stack spacing={1}>
    <Stack direction="row" justifyContent="space-between" alignItems="center"><Typography variant="subtitle2" fontWeight={750}>Filter records</Typography><Stack direction="row" alignItems="center">{onClearFilters&&<Button size="small" onClick={onClearFilters} disabled={!activeFilters}>Clear all</Button>}{isMobile&&<IconButton aria-label="Close filters" onClick={()=>setAnchorEl(null)} sx={{width:44,height:44}}><CloseRoundedIcon/></IconButton>}</Stack></Stack>
    {filters}
    {(showDone||isMobile)&&<Button variant="contained" fullWidth onClick={()=>setAnchorEl(null)} sx={{minHeight:44}}>Done</Button>}
  </Stack>;
  return <>
    <Stack direction="row" useFlexGap flexWrap="wrap" spacing={{xs:0.75,md:1.25}} alignItems="center" sx={{ p: { xs: 0.75, md: 2 }, borderBottom: "1px solid #e8edf3", minWidth: 0 }}>
      <TextField
        fullWidth
        size="small"
        label={isMobile?"Search":searchLabel}
        inputProps={{"aria-label":searchLabel}}
        value={search}
        onChange={(event) => onSearchChange(event.target.value)}
        sx={{ flex: { xs: "1 1 120px", md: "1 1 150px" }, minWidth: 0, "& .MuiInputBase-root": { minHeight: { xs: 44, md: 40 } } }}
        InputProps={{ startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" color="action" /></InputAdornment> }}
      />
      <Stack direction="row" useFlexGap spacing={0.5} alignItems="center" justifyContent="flex-end" flexWrap="wrap" sx={{ maxWidth: "100%", minWidth: 0, flexShrink: 0, "& > .MuiButton-root": { minHeight: { xs: 44, md: 36 } } }}>
        {actions}
        {isMobile?<IconButton color={activeFilters?"primary":"default"} aria-label={"Filters"+(activeFilters?", "+activeFilters+" active":"")} aria-haspopup="dialog" aria-expanded={open} onClick={event=>setAnchorEl(event.currentTarget)} sx={{width:44,height:44,border:"1px solid",borderColor:activeFilters?"primary.main":"divider",borderRadius:1,position:"relative"}}><FilterListRoundedIcon/>{activeFilters>0&&<Box component="span" sx={{position:"absolute",right:1,top:0,bgcolor:"primary.main",color:"primary.contrastText",borderRadius:10,minWidth:16,fontSize:10,lineHeight:"16px"}}>{activeFilters}</Box>}</IconButton>:<Button
          variant={activeFilters ? "contained" : "outlined"}
          color={activeFilters ? "primary" : "inherit"}
          startIcon={<FilterListRoundedIcon />}
          endIcon={activeFilters ? <Chip size="small" label={activeFilters} sx={{ height: 20, minWidth: 20, bgcolor: activeFilters ? "rgba(255,255,255,.22)" : undefined, color: activeFilters ? "inherit" : undefined }} /> : undefined}
          onClick={(event) => setAnchorEl(event.currentTarget)}
          aria-haspopup="dialog"
          aria-expanded={open}
          sx={{ whiteSpace: "nowrap" }}
        >
          Filters{filterSummary ? ` · ${filterSummary}` : ""}
        </Button>}
        {!isMobile&&showResultCount && <Chip size="small" label={resultCount + " " + resultLabel} variant="outlined" />}
      </Stack>
      {isMobile&&(showResultCount||filterSummary)&&<Typography variant="caption" color="text.secondary" sx={{width:"100%",px:0.5,overflowWrap:"anywhere"}}>{showResultCount?resultCount+" "+resultLabel:""}{showResultCount&&filterSummary?" · ":""}{filterSummary}</Typography>}
    </Stack>
    {isMobile?<Drawer anchor="bottom" open={open} onClose={()=>setAnchorEl(null)} PaperProps={{sx:{borderRadius:"16px 16px 0 0",maxHeight:"82dvh",p:1,pb:"max(8px, env(safe-area-inset-bottom, 0px))",overflowY:"auto"}}}><Box role="dialog" aria-label="Filter records">{filterBody}</Box></Drawer>:<Popover
      open={open}
      anchorEl={anchorEl}
      onClose={() => setAnchorEl(null)}
      anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
      transformOrigin={{ vertical: "top", horizontal: "right" }}
      PaperProps={{ sx: { width: "min(360px, calc(100vw - 16px))", p: { xs: 1, sm: 2 } } }}
    >
      {filterBody}
    </Popover>}
  </>;
}

export type DirectoryAction = { label: string; onClick: () => void; disabled?: boolean; danger?: boolean };

export function DirectoryActions({ actions, name }: { actions: DirectoryAction[]; name: string }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return <>
    <IconButton size="small" aria-label={`Actions for ${name}`} aria-haspopup="menu" aria-expanded={Boolean(anchor)} onClick={(event) => setAnchor(event.currentTarget)}><MoreVertRoundedIcon /></IconButton>
    <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
      {actions.map((action) => <MenuItem key={action.label} disabled={action.disabled} sx={{ color: action.danger ? "error.main" : undefined }} onClick={() => { setAnchor(null); action.onClick(); }}>{action.label}</MenuItem>)}
    </Menu>
  </>;
}

export function directoryDialNumber(phone?: string | null) {
  const dial = String(phone || "").trim().replace(/[\s().-]/g, "");
  return /^\+?\d{7,15}$/.test(dial) ? dial : "";
}

export function DirectoryPhone({ phone, masked }: { phone?: string | null; masked?: string | null }) {
  const dial = directoryDialNumber(phone);
  return dial ? <Button component="a" href={`tel:${dial}`} size="small" startIcon={<PhoneRoundedIcon />} sx={{ textTransform: "none", px: 0, whiteSpace: "nowrap" }}>{phone}</Button> : <>{masked || "—"}</>;
}

export const directoryProfileDialogSx = { "& .MuiDialog-container": { justifyContent: "flex-end", alignItems: "stretch" } };
export const directoryProfilePaperSx = { m: 0, width: { xs: "100%", md: "76vw" }, maxWidth: 1200, height: "100dvh", maxHeight: "100dvh", borderRadius: 0, pt: {xs:"env(safe-area-inset-top, 0px)",md:0}, pb:{xs:"env(safe-area-inset-bottom, 0px)",md:0} };

/** Distinguish source closure from verified attendance, including legacy audit rows. */
export { attendanceClosureLabel } from "../utils/attendanceDuty";

export function attendanceClosureReason(record: { sessionStatus?: string; closure?: { eventType: string; sourceStatus: string | null; closedAt: string } | null }, externalStatus?: string | null) {
  const label = attendanceClosureLabel(record, externalStatus);
  if (!label) return "";
  if (label === "completed in Athulya") return record.closure?.eventType === "attendance.athulya_schedule_cancelled" && !record.closure.sourceStatus
    ? "Athulya synchronization closed this session. The current source status is Completed; the historical source status was not recorded. Attendance is not independently verified."
    : "Athulya reported the duty completed. Remaining calls were stopped; this does not confirm actual attendance.";
  if (label === "cancelled in Athulya") return "Athulya synchronization closed this session.";
  if (label === "manually cancelled") return "The duty was manually cancelled.";
  if (label === "schedule replaced") return "The original schedule was replaced during synchronization.";
  return "This session was closed. The cancellation reason was not recorded.";
}
