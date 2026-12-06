export function navigationMatches(path:string,destination:string){
 if(destination==="/")return path==="/";
 if(destination==="/attendance")return path==="/schedules"||path==="/call-center"||path==="/assignments/new"||path===destination||path.startsWith(destination+"/");
 if(destination==="/settings/calling")return path==="/settings"||path.startsWith("/settings/");
 return path===destination||path.startsWith(destination+"/");
}
export function splitMobileNavigation<T extends {path:string}>(items:T[]){
 const order=["/","/attendance","/scheduled-calls","/staff","/patients"];
 const primary=order.flatMap(path=>items.filter(item=>item.path===path)).slice(0,4);
 return {primary,more:items.filter(item=>!primary.some(p=>p.path===item.path))};
}
