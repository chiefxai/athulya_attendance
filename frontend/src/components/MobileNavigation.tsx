import {useEffect,useState,type ReactNode} from "react";
import {NavLink,useLocation} from "react-router-dom";
import {Avatar,Box,ButtonBase,Divider,Drawer,IconButton,List,ListItemButton,ListItemIcon,ListItemText,Stack,Typography,useMediaQuery} from "@mui/material";
import MoreHorizRoundedIcon from "@mui/icons-material/MoreHorizRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import LockResetRoundedIcon from "@mui/icons-material/LockResetRounded";
import LogoutRoundedIcon from "@mui/icons-material/LogoutRounded";
import {navigationMatches,splitMobileNavigation} from "../utils/mobileNavigation";
export interface MobileNavItem {path:string;label:string;icon:ReactNode}
const shortLabels:Record<string,string>={"/":"Home","/attendance":"Attendance","/scheduled-calls":"Calls","/staff":"Caregivers","/patients":"Patients"};
const tabSx={flex:"1 1 0",minWidth:0,minHeight:60,display:"flex",flexDirection:"column",justifyContent:"center",gap:.25,color:"text.secondary",borderRadius:0,px:.25,"& .MuiSvgIcon-root":{fontSize:22},"&:focus-visible":{outline:"2px solid",outlineColor:"primary.main",outlineOffset:-3}} as const;
export function MobileNavigation({items,userName,userContact,onChangePassword,onLogout}:{items:MobileNavItem[];userName:string;userContact?:string|null;onChangePassword:()=>void;onLogout:()=>void}){
 const [open,setOpen]=useState(false);
 const {pathname}=useLocation();
 const mobile=useMediaQuery(theme=>theme.breakpoints.down("md"));
 const {primary,more}=splitMobileNavigation(items);
 const moreActive=more.some(item=>navigationMatches(pathname,item.path));
 useEffect(()=>{setOpen(false);},[pathname,mobile]);
 if(!mobile)return null;
 return <>
  <Box component="nav" aria-label="Mobile navigation" sx={{position:"fixed",left:0,right:0,bottom:0,zIndex:1100,bgcolor:"background.paper",borderTop:"1px solid",borderColor:"divider",pb:"env(safe-area-inset-bottom, 0px)",pl:"env(safe-area-inset-left, 0px)",pr:"env(safe-area-inset-right, 0px)",display:"flex",height:"var(--mobile-nav-height)",boxSizing:"border-box"}}>
   {primary.map(item=>{const active=navigationMatches(pathname,item.path);return <ButtonBase key={item.path} component={NavLink} to={item.path} end={item.path==="/"} aria-current={active?"page":undefined} aria-label={item.label} sx={{...tabSx,color:active?"primary.main":"text.secondary",bgcolor:active?"action.selected":"transparent"}}>
    <Box sx={{display:"grid",placeItems:"center",width:40,height:28,borderRadius:1,bgcolor:active?"primary.light":"transparent"}}>{item.icon}</Box>
    <Typography component="span" sx={{fontSize:{xs:10,sm:12},fontWeight:active?750:550,lineHeight:1.2,whiteSpace:"nowrap"}}>{shortLabels[item.path]||item.label}</Typography>
   </ButtonBase>})}
   <ButtonBase onClick={()=>setOpen(true)} aria-haspopup="dialog" aria-expanded={open} aria-label="More navigation and account options" sx={{...tabSx,color:moreActive?"primary.main":"text.secondary",bgcolor:moreActive?"action.selected":"transparent"}}><MoreHorizRoundedIcon/><Typography component="span" sx={{fontSize:{xs:10,sm:12},fontWeight:moreActive?750:550}}>More</Typography></ButtonBase>
  </Box>
  <Drawer anchor="bottom" open={open} onClose={()=>setOpen(false)} PaperProps={{sx:{borderRadius:"16px 16px 0 0",maxHeight:"min(78dvh, 640px)",pb:"max(8px, env(safe-area-inset-bottom, 0px))",maxWidth:640,mx:"auto",width:"100%"}}}>
   <Box role="dialog" aria-label="More navigation and account options" sx={{p:1,overflowY:"auto",overscrollBehavior:"contain"}}>
    <Box sx={{width:32,height:4,borderRadius:2,bgcolor:"divider",mx:"auto",mb:1}}/>
    <Stack direction="row" alignItems="center" justifyContent="space-between"><Typography variant="h6">More</Typography><IconButton aria-label="Close more menu" onClick={()=>setOpen(false)} sx={{width:44,height:44}}><CloseRoundedIcon/></IconButton></Stack>
    {!!more.length&&<><Typography variant="caption" color="text.secondary" sx={{px:1}}>Workspace</Typography><List disablePadding>{more.map(item=><ListItemButton key={item.path} component={NavLink} to={item.path} selected={navigationMatches(pathname,item.path)} onClick={()=>setOpen(false)} sx={{minHeight:48,borderRadius:1}}><ListItemIcon sx={{minWidth:38,color:"inherit"}}>{item.icon}</ListItemIcon><ListItemText primary={item.label}/></ListItemButton>)}</List><Divider sx={{my:1}}/></>}
    <Stack direction="row" alignItems="center" spacing={1} sx={{p:1}}><Avatar sx={{width:36,height:36,bgcolor:"primary.light",color:"primary.main"}}>{(userName||"U").slice(0,2).toUpperCase()}</Avatar><Box sx={{minWidth:0,flex:1}}><Typography fontWeight={700} noWrap>{userName}</Typography><Typography variant="caption" color="text.secondary" noWrap>{userContact}</Typography></Box></Stack>
    <List disablePadding><ListItemButton onClick={()=>{setOpen(false);onChangePassword();}} sx={{minHeight:48,borderRadius:1}}><ListItemIcon sx={{minWidth:38}}><LockResetRoundedIcon/></ListItemIcon><ListItemText primary="Change password"/></ListItemButton><ListItemButton onClick={()=>{setOpen(false);onLogout();}} sx={{minHeight:48,borderRadius:1,color:"error.main"}}><ListItemIcon sx={{minWidth:38,color:"inherit"}}><LogoutRoundedIcon/></ListItemIcon><ListItemText primary="Sign out"/></ListItemButton></List>
   </Box>
  </Drawer>
 </>;
}
