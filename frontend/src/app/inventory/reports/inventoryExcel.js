// Small, uncompressed ZIP package for the six UTF-8 OOXML parts.
function packageXlsx(parts) {
  const bytes = new TextEncoder();
  const crcTable = Array.from({length:256}, (_, n) => {
    let v = n;
    for (let i=0; i<8; i++) v = (v >>> 1) ^ ((v & 1) ? 0xedb88320 : 0);
    return v;
  });
  const u16 = n => [n & 255, (n >>> 8) & 255];
  const u32 = n => [...u16(n), ...u16(n >>> 16)];
  const files = [], directory = [];
  let offset = 0;
  for (const [path, xml] of Object.entries(parts)) {
    const name = bytes.encode(path);
    const body = bytes.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+xml);
    let crc = -1;
    for (const b of body) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
    const fields = [...u16(20),0,0,0,0,0,0,33,0,...u32(~crc),...u32(body.length),
      ...u32(body.length),...u16(name.length),0,0];
    const header = new Uint8Array([80,75,3,4,...fields,...name]);
    files.push(header,body);
    directory.push(new Uint8Array([80,75,1,2,20,0,...fields,...new Array(10).fill(0),...u32(offset),...name]));
    offset += header.length + body.length;
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  const count = u16(directory.length);
  const end = new Uint8Array([80,75,5,6,0,0,0,0,...count,...count,...u32(size),...u32(offset),0,0]);
  return new Blob([...files,...directory,end], {type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
}

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006";
const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
const safe = value => String(value).replace(/[^\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu," ")
  .replace(/_x([0-9a-f]{4})_/gi,"_x005F_x$1_").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");

function styles() {
  const fonts = [["302A21",11],["494A24",18,true],["494A24",13,true],["FFFFFF",11,true],
    ["302A21",11,true],["126347",11,true],["A43E2D",11,true],["695F52",10]];
  const fills = ["494A24","FAF6ED","ECE4D6","FFFFFF"];
  const formats = [];
  function style(font,fill,border=0,number=false,align="center") {
    formats.push(`<xf xfId="0" fontId="${font}" fillId="${fill}" borderId="${border}" numFmtId="${number?3:0}"
      applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1">
      <alignment horizontal="${align}" vertical="center" shrinkToFit="1"/></xf>`);
  }
  style(0,0);
  style(1,5,2,false,"right");
  style(2,5,2,false,"left");
  style(7,5,0,false,"right");
  style(2,5,0,false,"right");
  style(3,2);
  // Each row band has text, number, green/red number, green/red text styles.
  for (const fill of [5,3,4]) {
    style(fill===4?4:0,fill,1);
    style(fill===4?4:0,fill,1,true);
    style(5,fill,1,true);
    style(6,fill,1,true);
    style(5,fill,1);
    style(6,fill,1);
  }
  return `<styleSheet xmlns="${main}">
    <fonts count="${fonts.length}">${fonts.map(([color,size,bold])=>`<font>${bold?"<b/>":""}<sz val="${size}"/><color rgb="FF${color}"/><name val="Arial"/></font>`).join("")}</fonts>
    <fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
    ${fills.map(c=>`<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/><bgColor indexed="64"/></patternFill></fill>`).join("")}</fills>
    <borders count="3"><border/><border><bottom style="thin"><color rgb="FFE3DCCC"/></bottom></border>
    <border><top style="medium"><color rgb="FFBE8A2E"/></top></border></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="${formats.length}">${formats.join("")}</cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

export function inventoryWorkbook(data) {
  const {from,to,items,totals,movements} = data;
  const rows = [], merges = [];
  function row(values, formats, height=24, spans=[]) {
    const n = rows.length+1;
    if(n>1048576) throw Error("Excel row limit");
    const cells = values.map((value,i)=>{
      const style = formats[i];
      const attrs = `r="${"ABCDE"[i]}${n}" s="${style}"`;
      if(value===null) return `<c ${attrs}/>`;
      if(typeof value==="number") {
        if(!Number.isFinite(value)) throw Error("Invalid quantity");
        return `<c ${attrs}><v>${value}</v></c>`;
      }
      return `<c ${attrs} t="inlineStr"><is><t>${safe(value)}</t></is></c>`;
    });
    rows.push(`<row r="${n}" ht="${height}" customHeight="1">${cells.join("")}</row>`);
    for(const [a,b] of spans) merges.push(`<mergeCell ref="${a}${n}:${b}${n}"/>`);
  }
  const title = data.period==="daily"?"تقرير المخزون اليومي":"تقرير المخزون الشهري";
  row([title,null,null,"CashBox Cloud",null],[1,1,1,2,2],40,["AC","DE"]);
  row([from===to?from:from+"   —   "+to],[3],20,["AE"]);
  row(["ملخص المخزون"],[4],30,["AE"]);
  row(["الصنف","رصيد أول الفترة","الإدخال","الاستهلاك","رصيد آخر الفترة"],[5,5,5,5,5],28);
  function summary(name,values,base) {
    row([name,...["openingStock","totalIn","totalOut","closingStock"].map(k=>Number(values[k]))],
      [base,base+1,base+2,base+3,base+1]);
  }
  items.forEach((item,i)=>summary(item.name,item,i%2?12:6));
  summary("الإجمالي",totals,18);
  row([],[],12);
  row(["حركة المخزون",null,null,"عدد الحركات  "+movements.length.toLocaleString("en-US")],[4,0,0,0],30,["AC","DE"]);
  row(["التاريخ","الصنف","نوع الحركة","الكمية","الرصيد بعد الحركة"],[5,5,5,5,5],28);
  movements.forEach((m,i)=>{
    const base=i%2?12:6;
    const incoming=m.type==="IN", outgoing=m.type==="OUT";
    row([m.date?.slice(0,10)||"—",m.itemName,incoming?"إدخال":outgoing?"استهلاك":m.type,Number(m.quantity),Number(m.balanceAfter)],
      [base,base,incoming?base+4:outgoing?base+5:base,base+1,base+1]);
  });
  if(!movements.length) row(["لا توجد حركة في الفترة المحددة"],[6],30,["AE"]);
  const sheet = `<worksheet xmlns="${main}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
    <sheetViews><sheetView workbookViewId="0" rightToLeft="1" showGridLines="0"/></sheetViews>
    <sheetFormatPr defaultRowHeight="24"/><cols><col min="1" max="5" width="22" customWidth="1"/></cols>
    <sheetData>${rows.join("")}</sheetData><mergeCells count="${merges.length}">${merges.join("")}</mergeCells>
    <printOptions horizontalCentered="1"/><pageMargins left="0.35" right="0.35" top="0.5" bottom="0.6" header="0.2" footer="0.25"/>
    <pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>
    <headerFooter><oddFooter>&amp;LCashBox Cloud&amp;R&amp;P / &amp;N</oddFooter></headerFooter></worksheet>`;
  return packageXlsx({
    "[Content_Types].xml":`<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${mime}sheet.main+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="${mime}styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}worksheet+xml"/></Types>`,
    "_rels/.rels":`<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml":`<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="تقرير المخزون" sheetId="1" r:id="rId1"/></sheets>
      <definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'تقرير المخزون'!$1:$2</definedName></definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels":`<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml":styles(), "xl/worksheets/sheet1.xml":sheet
  });
}
