import type {Cell,ReportTable} from "./reportModel";
const encoder=new TextEncoder();
const xml=(value:unknown)=>String(value??"").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[c]!));
const header='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRel='http://schemas.openxmlformats.org/package/2006/relationships';
const crcTable=Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc32(data:Uint8Array){let c=0xffffffff;for(const n of data)c=crcTable[(c^n)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
// Small dependency-free ZIP store writer; all workbook parts are UTF-8 XML.
export function zipReportParts(parts:{name:string;content:string}[]):Uint8Array<ArrayBuffer>{
 const chunks:Uint8Array<ArrayBuffer>[]=[],central:Uint8Array<ArrayBuffer>[]=[];
 let offset=0,centralSize=0;
 for(const part of parts){
  const name=encoder.encode(part.name),data=encoder.encode(part.content),crc=crc32(data);
  const local=new Uint8Array(30+name.length),l=new DataView(local.buffer);
  l.setUint32(0,0x04034b50,true);l.setUint16(4,20,true);l.setUint16(6,0x800,true);l.setUint16(12,33,true);l.setUint32(14,crc,true);l.setUint32(18,data.length,true);l.setUint32(22,data.length,true);l.setUint16(26,name.length,true);local.set(name,30);
  const entry=new Uint8Array(46+name.length),e=new DataView(entry.buffer);
  e.setUint32(0,0x02014b50,true);e.setUint16(4,20,true);e.setUint16(6,20,true);e.setUint16(8,0x800,true);e.setUint16(14,33,true);e.setUint32(16,crc,true);e.setUint32(20,data.length,true);e.setUint32(24,data.length,true);e.setUint16(28,name.length,true);e.setUint32(42,offset,true);entry.set(name,46);
  chunks.push(local,data);central.push(entry);offset+=local.length+data.length;centralSize+=entry.length;
 }
 const end=new Uint8Array(22),v=new DataView(end.buffer);
 v.setUint32(0,0x06054b50,true);v.setUint16(8,parts.length,true);v.setUint16(10,parts.length,true);v.setUint32(12,centralSize,true);v.setUint32(16,offset,true);
 const output=new Uint8Array(offset+centralSize+end.length);let pos=0;
 for(const chunk of [...chunks,...central,end]){output.set(chunk,pos);pos+=chunk.length;}
 return output;
}
const col=(index:number)=>{let n=index+1,s="";while(n){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26);}return s;};
function cell(value:Cell,index:number,row:number,heading=false){
 const attrs=' r="'+col(index)+row+'"'+(heading?' s="1"':'');
 return typeof value==="number"&&Number.isFinite(value)?'<c'+attrs+'><v>'+value+'</v></c>':'<c'+attrs+' t="inlineStr"><is><t xml:space="preserve">'+xml(String(value).slice(0,32767))+'</t></is></c>';
}
function sheet(table:ReportTable){
 const rows=[table.columns,...table.rows],last=col(Math.max(0,table.columns.length-1))+rows.length;
 const cols=table.columns.map((c,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+Math.min(38,Math.max(14,c.length+3))+'" customWidth="1"/>').join("");
 return header+'<worksheet xmlns="'+ns+'"><dimension ref="A1:'+last+'"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>'+cols+'</cols><sheetData>'+rows.map((r,i)=>'<row r="'+(i+1)+'">'+r.map((c,j)=>cell(c,j,i+1,i===0)).join("")+'</row>').join("")+'</sheetData><autoFilter ref="A1:'+last+'"/></worksheet>';
}
export function reportWorkbook(tables:ReportTable[]){
 const names=new Set<string>();
 const sheets=tables.map((t,i)=>{let name=t.name.replace(/[\[\]:*?/\\]/g," ").slice(0,31)||"Sheet";if(names.has(name.toLowerCase()))name=name.slice(0,25)+" "+(i+1);names.add(name.toLowerCase());return {...t,name};});
 const parts=[
  {name:"[Content_Types].xml",content:header+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'+sheets.map((_,i)=>'<Override PartName="/xl/worksheets/sheet'+(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join("")+'</Types>'},
  {name:"_rels/.rels",content:header+'<Relationships xmlns="'+packageRel+'"><Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/></Relationships>'},
  {name:"xl/workbook.xml",content:header+'<workbook xmlns="'+ns+'" xmlns:r="'+rel+'"><bookViews><workbookView/></bookViews><sheets>'+sheets.map((t,i)=>'<sheet name="'+xml(t.name)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join("")+'</sheets></workbook>'},
  {name:"xl/_rels/workbook.xml.rels",content:header+'<Relationships xmlns="'+packageRel+'">'+sheets.map((_,i)=>'<Relationship Id="rId'+(i+1)+'" Type="'+rel+'/worksheet" Target="worksheets/sheet'+(i+1)+'.xml"/>').join("")+'<Relationship Id="rId'+(sheets.length+1)+'" Type="'+rel+'/styles" Target="styles.xml"/></Relationships>'},
  {name:"xl/styles.xml",content:header+'<styleSheet xmlns="'+ns+'"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1557C0"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'},
  ...sheets.map((t,i)=>({name:"xl/worksheets/sheet"+(i+1)+".xml",content:sheet(t)}))
 ];
 return zipReportParts(parts);
}
