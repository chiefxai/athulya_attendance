import type {ReactNode} from "react";
import {Box,Card,CardContent,Stack,Typography} from "@mui/material";
export const dashboardKpiSx={display:"block",width:"100%",minWidth:0,textAlign:"left",p:{xs:1.25,sm:1.5},border:"1px solid",borderColor:"divider",borderRadius:1.5,boxShadow:"none",bgcolor:"background.paper","&:focus-visible":{outline:"2px solid",outlineColor:"primary.main",outlineOffset:2}} as const;
export function DashboardSectionCard({title,subtitle,action,children}:{title:string;subtitle?:string;action?:ReactNode;children:ReactNode}){
 return <Card sx={{minWidth:0,border:"1px solid",borderColor:"divider",borderRadius:1.5,boxShadow:"none",height:"auto"}}>
  <CardContent sx={{p:{xs:1.5,sm:2},minWidth:0,"&:last-child":{pb:{xs:1.5,sm:2}}}}>
   <Stack direction="row" justifyContent="space-between" alignItems="flex-start" useFlexGap flexWrap="wrap" gap={.75} sx={{mb:1.5}}>
    <Box sx={{flex:"1 1 150px",minWidth:0}}><Typography variant="subtitle1" sx={{fontSize:15,fontWeight:750,lineHeight:1.3}}>{title}</Typography>{subtitle&&<Typography variant="caption" color="text.secondary" sx={{display:"block",mt:.35,lineHeight:1.4}}>{subtitle}</Typography>}</Box>
    {action&&<Box sx={{flexShrink:0}}>{action}</Box>}
   </Stack>{children}
  </CardContent>
 </Card>;
}
