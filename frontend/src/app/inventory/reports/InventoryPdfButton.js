"use client";
import { useState } from "react";

function renderReport(data, pdf) {
  const canvas = document.createElement("canvas");
  canvas.width = 1680;
  canvas.height = 2376;
  const c = canvas.getContext("2d");
  c.scale(2, 2);
  const olive = "#494a24", ink = "#302a21", green = "#126347", red = "#a43e2d";
  const fmt = n => {
    if (n == null || !Number.isFinite(Number(n))) throw Error("Invalid inventory quantity");
    return Number(n).toLocaleString("en-US");
  };
  const {items, movements, from, to} = data;
  if (!Array.isArray(items) || !Array.isArray(movements) || !from || !to) throw Error("Invalid report");
  const title = data.period === "daily" ? "تقرير المخزون اليومي" : "تقرير المخزون الشهري";
  const range = from === to ? from : from + "   —   " + to;
  const summary = ["الصنف","رصيد أول الفترة","الإدخال","الاستهلاك","رصيد آخر الفترة"];
  const details = ["التاريخ","الصنف","نوع الحركة","الكمية","الرصيد بعد الحركة"];
  let y, page = 0;
  function box(x, top, w, h, color) {
    c.fillStyle = color;
    c.fillRect(x, top, w, h);
  }
  function label(value,x,top,size,color=ink,align="center",width=740,bold=false) {
    const text = String(value);
    c.direction = /[\u0600-\u06ff]/.test(text) ? "rtl" : "ltr";
    c.font = (bold ? "bold " : "") + size + "px Tahoma, Arial, DejaVu Sans, sans-serif";
    c.textAlign=align;
    c.textBaseline="middle";
    c.fillStyle=color;
    c.fillText(text,x,top,width);
  }
  function start(){
    page++;
    box(0,0,840,1188,"#fff");
    box(40,38,760,4,"#be8a2e");
    label(title,800,75,26,olive,"right",480,true);
    label("CashBox Cloud",40,75,18,olive,"left",235,true);
    label(range,800,109,15,ink,"right");
    box(40,1137,760,1,"#dfd5c0");
    label("صفحة "+page,800,1158,14,olive,"right");
    label(range,40,1158,13,ink,"left");
    y=132;
  }
  function finish(){
    if(page>1) pdf.addPage();
    pdf.addImage(canvas.toDataURL("image/jpeg",0.95),"JPEG",0,0,210,297);
  }
  function row(values,index,kind="normal",colors={}){
    const head=kind==="head", total=kind==="total";
    box(40,y,760,38,head?olive:total?"#ece4d6":index%2?"#faf6ed":"#fff");
    box(40,y+37,760,1,head?olive:"#e3dccc");
    values.forEach((v,i)=>label(v,724-152*i,y+19,head?14:15,head?"#fff":colors[i]||ink,"center",142,head||total));
    y+=38;
  }
  function section(headers){
    const text=headers===summary?"ملخص المخزون":"حركة المخزون";
    label(text,800,y+20,19,olive,"right",400,true);
    if(headers===details) label("عدد الحركات "+fmt(movements.length),40,y+20,15,ink,"left");
    y+=42;
    row(headers,0,"head");
  }
  function space(headers){
    if(y+38>1118){finish();start();section(headers);}
  }
  start();
  section(summary);
  const keys=["openingStock","totalIn","totalOut","closingStock"];
  const colors={2:green,3:red};
  items.forEach((item,i)=>{
    space(summary);
    row([item.name,...keys.map(k=>fmt(item[k]))],i,"normal",colors);
  });
  space(summary);
  row(["الإجمالي",...keys.map(k=>fmt(data.totals[k]))],0,"total",colors);
  y+=18;
  if(y+118>1118){finish();start();}
  section(details);
  if(!movements.length) label("لا توجد حركة في الفترة المحددة",420,y+26,16);
  movements.forEach((m,i)=>{
    space(details);
    const incoming=m.type==="IN";
    row([m.date?.slice(0,10) || "—",m.itemName,incoming?"إدخال":m.type==="OUT"?"استهلاك":m.type,fmt(m.quantity),fmt(m.balanceAfter)],i,"normal",{2:incoming?green:red});
  });
  finish();
}

export default function InventoryPdfButton({data,disabled}){
  const [busy,setBusy]=useState(false);
  async function download(){
    if(!data || busy) return;
    setBusy(true);
    try {
      const {jsPDF}=await import("jspdf");
      const pdf=new jsPDF({unit:"mm",format:"a4",compress:true});
      renderReport(data,pdf);
      pdf.save("CashBox-"+data.from+(data.from===data.to?"":"_"+data.to)+".pdf");
    } catch {
      window.alert("تعذر إنشاء ملف PDF. أعد عرض التقرير ثم حاول مرة أخرى.");
    } finally {setBusy(false);}
  }
  return <button type="button" className="cb-outline-button" disabled={disabled || !data || busy} onClick={download}>{busy?"جارٍ التجهيز…":"تصدير PDF"}</button>;
}
