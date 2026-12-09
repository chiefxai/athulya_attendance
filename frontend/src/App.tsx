import { refresh } from "./utils/queryPolicy";
import { ToastProvider } from "./components/ToastProvider";
import { useEffect, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AppBar, Avatar, Box, Divider, Drawer, IconButton, List, ListItemButton, ListItemIcon, ListItemText, Menu, MenuItem, Stack, Toolbar, Tooltip, Typography } from "@mui/material";
import GridViewRoundedIcon from "@mui/icons-material/GridViewRounded";
import KeyboardDoubleArrowLeftRoundedIcon from "@mui/icons-material/KeyboardDoubleArrowLeftRounded";
import KeyboardDoubleArrowRightRoundedIcon from "@mui/icons-material/KeyboardDoubleArrowRightRounded";
import FactCheckRoundedIcon from "@mui/icons-material/FactCheckRounded";
import PersonSearchRoundedIcon from "@mui/icons-material/PersonSearchRounded";
import ElderlyRoundedIcon from "@mui/icons-material/ElderlyRounded";
import SettingsRoundedIcon from "@mui/icons-material/SettingsRounded";
import SupervisorAccountRoundedIcon from "@mui/icons-material/SupervisorAccountRounded";
import LogoutRoundedIcon from "@mui/icons-material/LogoutRounded";
import MoreVertRoundedIcon from "@mui/icons-material/MoreVertRounded";
import LockResetRoundedIcon from "@mui/icons-material/LockResetRounded";
import ScienceRoundedIcon from "@mui/icons-material/ScienceRounded";
import PhoneInTalkRoundedIcon from "@mui/icons-material/PhoneInTalkRounded";
import { SettingsPage } from "./pages/SettingsPage";
import { OverviewPage } from "./pages/OverviewPage";
import { StaffRecordsPage } from "./pages/StaffRecordsPage";
import { PatientRecordsPage } from "./pages/PatientRecordsPage";
import { AttendanceSchedulesPage } from "./pages/AttendanceSchedulesPage";
import { ScheduledCallsPage } from "./pages/ScheduledCallsPage";
import { MobileNavigation } from "./components/MobileNavigation";
import { PageHeaderTargetContext } from "./components/OperationsUI";
import { LoginPage } from "./pages/LoginPage";
import { StartupLoading } from "./components/StartupLoading";
import { CareManagersPage } from "./pages/CareManagersPage";
import { OperationsPage } from "./pages/OperationsPage";
import { ChangePasswordPage } from "./pages/ChangePasswordPage";
import MockSchedulesPage from "./pages/MockSchedulesPage";
import { fetchCurrentUser, fetchMockPlatformServerSettings, signOut, type WebUser } from "./api/client";

const EXPANDED_DRAWER_WIDTH = 252;
const COLLAPSED_DRAWER_WIDTH = 72;
const SIDEBAR_STORAGE_KEY = "athulya.sidebar-collapsed";
const navigation: Array<{ label: string; path: string; icon: ReactNode; adminOnly?: boolean; mockOnly?: boolean }> = [
  { label: "Overview", path: "/", icon: <GridViewRoundedIcon /> },
  { label: "Care Managers", path: "/care-managers", icon: <SupervisorAccountRoundedIcon />, adminOnly: true },
  { label: "Care Givers", path: "/staff", icon: <PersonSearchRoundedIcon /> },
  { label: "Patients", path: "/patients", icon: <ElderlyRoundedIcon /> },
  { label: "Attendance", path: "/attendance", icon: <FactCheckRoundedIcon /> },
  { label: "Scheduled calls", path: "/scheduled-calls", icon: <PhoneInTalkRoundedIcon />, adminOnly: true },
  { label: "Mock schedules", path: "/mock-schedules", icon: <ScienceRoundedIcon />, adminOnly: true, mockOnly: true },
];

function App() {
  const queryClient = useQueryClient();
  const location = useLocation();
  const [authChecked, setAuthChecked] = useState(false);
  const [user, setUser] = useState<WebUser | null>(null);
  const [profileMenuAnchor, setProfileMenuAnchor] = useState<HTMLElement | null>(null);
  const closeProfileMenu = () => setProfileMenuAnchor(null);
  const mockPlatform = useQuery({ queryKey: ["mock-platform-server"], queryFn: fetchMockPlatformServerSettings, enabled: user?.role === "admin", retry: false, staleTime: refresh.settings, refetchOnWindowFocus: true });
  const mockSchedulesEnabled = mockPlatform.data?.enabled === true;
  const settingsSectionOpen = location.pathname.startsWith("/settings");
  const visibleNavigation = navigation.filter(item=>(!item.adminOnly||user?.role==="admin")&&(!item.mockOnly||mockSchedulesEnabled));
  const mobileItems = [...visibleNavigation,...(user?.role==="admin"?[{label:"Settings",path:"/settings/calling",icon:<SettingsRoundedIcon/>}]:[])];
  useEffect(()=>{window.scrollTo({top:0,left:0,behavior:"auto"});},[location.pathname]);
  useEffect(() => {
    const onUnauthorized = () => {
      setProfileMenuAnchor(null);
      setUser(null);
      setAuthChecked(true);
      queryClient.clear();
    };
    window.addEventListener("attendance:unauthorized", onUnauthorized);
    fetchCurrentUser().then((result) => setUser(result.user)).catch(() => setUser(null)).finally(() => setAuthChecked(true));
    return () => window.removeEventListener("attendance:unauthorized", onUnauthorized);
  }, [queryClient]);
  const logout = async () => {
    closeProfileMenu();
    try { await signOut(); } catch { /* Clear the local UI even if the session already expired. */ }
    setUser(null);
    queryClient.clear();
  };
  const [headerTarget, setHeaderTarget] = useState<HTMLElement | null>(null);
  const [headerElement, setHeaderElement] = useState<HTMLElement | null>(null);
  const [headerHeight, setHeaderHeight] = useState(72);
  // The header can grow when date controls wrap or settings tabs are visible.
  // Use its actual height instead of reserving a fixed amount on every page.
  useLayoutEffect(() => {
    if (!headerElement) return;
    const measure = () => {
      const height = Math.ceil(headerElement.getBoundingClientRect().height);
      if (height > 0) setHeaderHeight(current => current === height ? current : height);
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(headerElement);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [headerElement, headerTarget, location.pathname]);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "true"; }
    catch { return false; }
  });
  const drawerWidth = sidebarCollapsed ? COLLAPSED_DRAWER_WIDTH : EXPANDED_DRAWER_WIDTH;
  const toggleSidebar = () => {
    closeProfileMenu();
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    try { window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next)); } catch { /* Optional preference. */ }
  };
  const drawer = (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", px: sidebarCollapsed ? 1 : { xs: 1, sm: 2 }, py: { xs: 1, sm: 2.5 }, overflowY: "auto", overflowX: "hidden" }}>
      <Stack direction="row" spacing={{xs:1,sm:1.25}} alignItems="center" justifyContent={sidebarCollapsed ? "center" : "flex-start"} sx={{ px: sidebarCollapsed ? 0 : 1, mb: { xs: 1, sm: 4 } }}>
        <Tooltip title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} placement="right">
          <IconButton aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!sidebarCollapsed} onClick={toggleSidebar}
            sx={{ width: 38, height: 38, flexShrink: 0, p: 0, borderRadius: 2.5, display: "grid", placeItems: "center", bgcolor: "primary.main", color: "white", fontWeight: 800, fontSize: 18,
              "&:hover, &.Mui-focusVisible": { bgcolor: "primary.main" },
              "& .sidebar-logo-toggle": { display: "none" },
              "&:hover .sidebar-logo-letter, &.Mui-focusVisible .sidebar-logo-letter": { display: "none" },
              "&:hover .sidebar-logo-toggle, &.Mui-focusVisible .sidebar-logo-toggle": { display: "block" },
              "&:focus-visible": { outline: "2px solid", outlineColor: "primary.dark", outlineOffset: 2 } }}>
            <Box component="span" className="sidebar-logo-letter" aria-hidden="true">A</Box>
            {sidebarCollapsed ? <KeyboardDoubleArrowRightRoundedIcon className="sidebar-logo-toggle" aria-hidden="true" /> : <KeyboardDoubleArrowLeftRoundedIcon className="sidebar-logo-toggle" aria-hidden="true" />}
          </IconButton>
        </Tooltip>
        {!sidebarCollapsed && <Box><Typography fontWeight={750} lineHeight={1.15}>ATHULYA AI <Typography component="span" variant="caption" color="text.secondary">v2.4</Typography></Typography><Typography variant="caption" color="text.secondary">Workforce intelligence</Typography></Box>}
      </Stack>
      {!sidebarCollapsed && <Typography variant="overline" color="text.secondary" sx={{ px: 1.5, letterSpacing: ".12em", fontWeight: 700 }}>WORKSPACE</Typography>}
      <List sx={{ mt: 1, p: 0 }}>
        {visibleNavigation.map((item) => (
          <Tooltip key={item.path} title={sidebarCollapsed ? item.label : ""} placement="right">
          <ListItemButton component={NavLink} to={item.path} aria-label={item.label}
            sx={{ borderRadius: 2.5, mb: 0.5, py: 1.15, px: sidebarCollapsed ? 0 : 2, justifyContent: sidebarCollapsed ? "center" : "flex-start", color: "text.secondary", "&.active": { color: "primary.dark", bgcolor: "#eaf3ef", "& .MuiListItemIcon-root": { color: "primary.main" } } }}>
            <ListItemIcon sx={{ minWidth: sidebarCollapsed ? 0 : 38, color: "inherit" }}>{item.icon}</ListItemIcon>
            {!sidebarCollapsed && <ListItemText primary={item.label} primaryTypographyProps={{ fontSize: 14, fontWeight: 650 }} />}
          </ListItemButton>
          </Tooltip>
        ))}
        {user?.role === "admin" && <Tooltip title={sidebarCollapsed ? "Settings" : ""} placement="right"><ListItemButton component={NavLink} to="/settings/calling" selected={settingsSectionOpen} aria-label="Settings"
          sx={{ borderRadius: 2.5, mb: 0.5, py: 1.15, px: sidebarCollapsed ? 0 : 2, justifyContent: sidebarCollapsed ? "center" : "flex-start", color: settingsSectionOpen ? "primary.dark" : "text.secondary", "&.Mui-selected": { bgcolor: "#eaf3ef", "&:hover": { bgcolor: "#eaf3ef" } } }}>
          <ListItemIcon sx={{ minWidth: sidebarCollapsed ? 0 : 38, color: settingsSectionOpen ? "primary.main" : "inherit" }}><SettingsRoundedIcon /></ListItemIcon>
          {!sidebarCollapsed && <ListItemText primary="Settings" primaryTypographyProps={{ fontSize: 14, fontWeight: 650 }} />}
        </ListItemButton></Tooltip>}
      </List>
      <Box sx={{ flexGrow: 1 }} />
      <Divider sx={{ my: { xs: 1, sm: 2 } }} />
      <Stack direction={sidebarCollapsed ? "column" : "row"} spacing={{xs:1,sm:1.25}} alignItems="center" sx={{ px: sidebarCollapsed ? 0 : 1 }}>
        <Tooltip title={sidebarCollapsed ? (user?.displayName || user?.email || user?.phone || "Operations user") : ""} placement="right"><Avatar sx={{ width: 34, height: 34, bgcolor: "#dcebe5", color: "primary.dark", fontSize: 13, fontWeight: 700 }}>{(user?.displayName || user?.email || user?.phone || "U").slice(0, 2).toUpperCase()}</Avatar></Tooltip>
        {!sidebarCollapsed && <Box sx={{ flex: 1, minWidth: 0 }}><Typography variant="body2" fontWeight={650} noWrap>{user?.displayName || "Operations user"}</Typography><Typography variant="caption" color="text.secondary" noWrap>{user?.email || user?.phone}</Typography></Box>}
        <Tooltip title="Account options" placement="right">
          <IconButton id="sidebar-profile-menu-button" aria-label="Account options" aria-haspopup="menu" aria-expanded={Boolean(profileMenuAnchor)} aria-controls={profileMenuAnchor ? "sidebar-profile-menu" : undefined} size="small" onClick={(event) => setProfileMenuAnchor(event.currentTarget)} sx={{ flexShrink: 0 }}>
            <MoreVertRoundedIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Menu id="sidebar-profile-menu" anchorEl={profileMenuAnchor} open={Boolean(profileMenuAnchor)} onClose={closeProfileMenu}
          anchorOrigin={{ vertical: "top", horizontal: "right" }} transformOrigin={{ vertical: "bottom", horizontal: "left" }}
          slotProps={{ list: { "aria-labelledby": "sidebar-profile-menu-button" }, paper: { sx: { minWidth: 180 } } }}>
          <MenuItem onClick={() => { closeProfileMenu(); setChangePasswordOpen(true); }}>
            <ListItemIcon><LockResetRoundedIcon fontSize="small" /></ListItemIcon><ListItemText>Change password</ListItemText>
          </MenuItem>
          <Divider />
          <MenuItem onClick={() => { closeProfileMenu(); void logout(); }} sx={{ color: "error.main" }}>
            <ListItemIcon sx={{ color: "inherit" }}><LogoutRoundedIcon fontSize="small" /></ListItemIcon><ListItemText>Sign out</ListItemText>
          </MenuItem>
        </Menu>
      </Stack>
    </Box>
  );

  if (!authChecked) return <StartupLoading />;
  if (!user) return <LoginPage onSignedIn={setUser} />;
  if (user.mustChangePassword || changePasswordOpen) return <ChangePasswordPage user={user} required={user.mustChangePassword === true} onChanged={(updatedUser) => { setUser(updatedUser); setChangePasswordOpen(false); }} onCancel={user.mustChangePassword ? undefined : () => setChangePasswordOpen(false)} onSignOut={() => void logout()} />;

  return (
    <Box sx={{ display: "flex", minHeight: "100dvh", width: "100%", overflowX: { xs: "clip", md: "hidden" }, "--mobile-header-height": headerHeight + "px", "--mobile-page-top-gap": "4px", "--mobile-nav-height": "calc(61px + env(safe-area-inset-bottom, 0px))", "--mobile-page-bottom-gap": "calc(var(--mobile-nav-height) + 4px)" }}>
      <AppBar ref={setHeaderElement} position="fixed" elevation={0} color="inherit" sx={{ borderBottom: "1px solid #e8eeeb", bgcolor: "rgba(255,255,255,.9)", backdropFilter: "blur(10px)", width: { md: `calc(100% - ${drawerWidth}px)` }, ml: { md: `${drawerWidth}px` } }}>
        <Toolbar sx={{ minHeight: { xs: "52px !important", md: "72px !important" }, pl: { xs: "max(8px, env(safe-area-inset-left, 0px))", md: 4 }, pr: { xs: "max(8px, env(safe-area-inset-right, 0px))", md: 4 }, py: { xs: 0.75, md: 0 }, pt: { xs: "calc(6px + env(safe-area-inset-top, 0px))", md: 0 } }}>
          <Box ref={setHeaderTarget} sx={{ flex: 1, minWidth: 0, maxWidth: "100%" }} />
        </Toolbar>
      </AppBar>
      <Box component="nav" sx={{ width: { xs: 0, md: drawerWidth }, flex: { xs: "0 0 0px", md: `0 0 ${drawerWidth}px` }, minWidth: 0 }} aria-label="Primary navigation">
        <Drawer variant="permanent" open sx={{ display: { xs: "none", md: "block" }, "& .MuiDrawer-paper": { width: drawerWidth, boxSizing: "border-box", borderRight: "1px solid #e8eeeb" } }}>{drawer}</Drawer>
      </Box>
      <Box component="main" sx={{ flex: "1 1 auto", minWidth: 0, maxWidth: { xs: "100%", md: `calc(100% - ${drawerWidth}px)` }, boxSizing: "border-box", pl: { xs: "max(4px, env(safe-area-inset-left, 0px))", sm: "max(8px, env(safe-area-inset-left, 0px))", md: 3, lg: 5 }, pr: { xs: "max(4px, env(safe-area-inset-right, 0px))", sm: "max(8px, env(safe-area-inset-right, 0px))", md: 3, lg: 5 }, pt: { xs: "calc(var(--mobile-header-height) + var(--mobile-page-top-gap))", md: "104px" }, pb: { xs: "var(--mobile-page-bottom-gap)", md: 6 } }}>
        <ToastProvider key={user.id}>
        <PageHeaderTargetContext.Provider value={headerTarget}>
        <Routes>
          <Route path="/" element={<OperationsPage isAdmin={user.role === "admin"} userId={user.id} />} />
          <Route path="/attendance" element={<AttendanceSchedulesPage userRole={user.role} />} />
          <Route path="/mock-schedules" element={user.role === "admin" && mockSchedulesEnabled ? <MockSchedulesPage /> : <Navigate to="/settings" replace />} />
          <Route path="/scheduled-calls" element={user.role === "admin" ? <ScheduledCallsPage /> : <Navigate to="/" replace />} />
          <Route path="/schedules" element={<AttendanceSchedulesPage userRole={user.role} />} />
          <Route path="/call-center" element={<Navigate to="/attendance" replace />} />
          <Route path="/reports" element={<Navigate to="/" replace />} />
          <Route path="/staff" element={<StaffRecordsPage canEdit={user.role === "admin"} />} />
          <Route path="/patients" element={<PatientRecordsPage canEdit={user.role === "admin"} />} />
          <Route path="/care-managers" element={user.role === "admin" ? <CareManagersPage /> : <Navigate to="/" replace />} />
          <Route path="/assignments/new" element={<Navigate to="/attendance" replace />} />
          <Route path="/settings" element={user.role === "admin" ? <Navigate to="/settings/calling" replace /> : <Navigate to="/" replace />} />
          <Route path="/settings/calling" element={user.role === "admin" ? <SettingsPage section="calling" /> : <Navigate to="/" replace />} />
          <Route path="/settings/api" element={<Navigate to={user.role === "admin" ? "/settings/calling" : "/"} replace />} />
          <Route path="/settings/athulya" element={user.role === "admin" ? <SettingsPage section="athulya" /> : <Navigate to="/" replace />} />
          <Route path="/api-access" element={<Navigate to="/" replace />} />
          <Route path="*" element={<OverviewPage key={user.id+":"+user.role} isAdmin={user.role === "admin"} userId={user.id} />} />
        </Routes>
        </PageHeaderTargetContext.Provider>
        </ToastProvider>
      </Box>
      <MobileNavigation items={mobileItems} userName={user.displayName||"Operations user"} userContact={user.email||user.phone} onChangePassword={()=>setChangePasswordOpen(true)} onLogout={()=>void logout()}/>
    </Box>
  );
}

export default App;
