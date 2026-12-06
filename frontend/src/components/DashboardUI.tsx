import type {ReactNode} from "react";
import {Box,Card,CardContent,Stack,Typography} from "@mui/material";
import {dashboardGridHeights,dashboardGridColumn,type DashboardGridKind,type DashboardGridSpan} from "../utils/dashboardPreferences";
// Mobile dashboard spacing is local to dashboard widgets, not directory cards.
export const dashboardSectionSpacing={xs:1.25,sm:1.5} as const;
export const dashboardKpiSx={display:"block",width:"100%",height:{xs:"auto",md:"100%"},minWidth:0,minHeight:0,textAlign:"left",p:{xs:1.5,sm:1.5},boxSizing:"border-box",fontFamily:"inherit",border:"1px solid",borderColor:"divider",borderRadius:1.5,boxShadow:"none",bgcolor:"background.paper",overflow:"auto","&:focus-visible":{outline:"2px solid",outlineColor:"primary.main",outlineOffset:2}} as const;
// Fixed track heights, independent of content. Preserve DOM/keyboard order.
export function DashboardWidgetGrid({children,kind="widget"}:{children:ReactNode;kind?:DashboardGridKind}){
 return <Box sx={{display:"grid",gridTemplateColumns:"repeat(12,minmax(0,1fr))",gridAutoRows:{xs:"auto",md:dashboardGridHeights[kind]+"px"},alignItems:"stretch",gap:{xs:1,sm:1.25,md:1.5},minWidth:0,"&:empty":{display:"none"}}}>{children}</Box>;
}
export function DashboardWidget({children,size}:{children:ReactNode;size:DashboardGridSpan}){
 return <Box sx={{gridColumn:dashboardGridColumn(size),minWidth:0,minHeight:0,display:"flex",flexDirection:"column","& > *":{flex:"1 1 auto",minWidth:0,minHeight:0}}}>{children}</Box>;
}
export function DashboardSectionCard({title,subtitle,action,children,center=false}:{title:string;subtitle?:string;action?:ReactNode;children:ReactNode;center?:boolean}){
 return <Card sx={{minWidth:0,minHeight:0,border:"1px solid",borderColor:"divider",borderRadius:1.5,boxShadow:"none",height:{xs:"auto",md:"100%"},display:"flex",flexDirection:"column",overflow:"hidden"}}>
  <CardContent sx={{p:{xs:1.75,md:2},minWidth:0,minHeight:0,boxSizing:"border-box",flex:"1 1 auto",display:"flex",flexDirection:"column","&:last-child":{pb:{xs:1.75,md:2}}}}>
   <Stack direction="row" justifyContent="space-between" alignItems="flex-start" useFlexGap flexWrap="wrap" gap={1} sx={{mb:{xs:1.5,sm:1.5},flexShrink:0}}>
    <Box sx={{flex:"1 1 150px",minWidth:0}}><Typography variant="subtitle1" sx={{fontSize:15,fontWeight:750,lineHeight:1.3}}>{title}</Typography>{subtitle&&<Typography variant="caption" color="text.secondary" sx={{display:"block",mt:.35,lineHeight:1.4}}>{subtitle}</Typography>}</Box>
    {action&&<Box sx={{flexShrink:0,maxWidth:"100%","& .MuiButton-root":{maxWidth:"100%",whiteSpace:"normal",textAlign:"right"}}}>{action}</Box>}
   </Stack>
   <Box role="region" aria-label={title+" content"} tabIndex={0} sx={{minWidth:0,minHeight:0,flex:"1 1 auto",overflow:{xs:"visible",md:"auto"},maxWidth:"100%",overflowWrap:"anywhere","&:focus-visible":{outline:"2px solid",outlineColor:"primary.main",outlineOffset:-2},...(center?{display:"flex",flexDirection:"column"}:{})}}>
    {center?<Box sx={{my:"auto",width:"100%",minWidth:0}}>{children}</Box>:children}
   </Box>
  </CardContent>
 </Card>;
}
