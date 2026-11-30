"use strict";

const el = id => document.getElementById(id);
const scenarios = {
  cycle: {
    name: "Door cycling", csv: "downloads/cycle.csv",
    intro: "30-second entry cycle.",
    description: "The outer door opens for 6 s. Both doors close for 4 s, then the inner door opens for 6 s. Both stay closed for the remaining 14 s. The single door opens for the first 6 s of each cycle."
  },
  open: {
    name: "Held open", csv: "downloads/held-open.csv",
    intro: "Continuously open.",
    description: "The single door and both vestibule doors remain open for all 15 minutes. Each clear opening is 0.9 m wide and 2.1 m high."
  }
};
const variables = {
  mean_room_C: {label: "Mean room temperature", unit: "°C"},
  cumulative_room_in_m3: {label: "Cumulative air entering the main room", unit: "m³"}
};
const address = new URL(window.location.href);
let mode = address.searchParams.get("mode") === "open" ? "open" : "cycle";
let view = address.searchParams.get("view") === "sections" ? "sections" : "3d";
let amount = "mean_room_C", time = 900, frame = null, noticeTimer;
const samples = {};
const expected = {cycle: [[20.27,45.47],[19.52,17.10]], open: [[23.43,203.70],[21.56,109.08]]};
const unitValue = value => value.toFixed(2) + " " + variables[amount].unit;
const minutes = s => Math.floor(s/60) + ":" + String(Math.floor(s%60)).padStart(2,"0");

function viewerUrl(embed = false) {
  return "viewers/" + mode + (view === "sections" ? "-sections" : "") + ".html" + (embed ? "?embed=1" : "");
}
function setAddress() {
  if (location.protocol === "file:") return;
  const url = new URL(location.href);
  if(mode === "cycle") url.searchParams.delete("mode"); else url.searchParams.set("mode",mode);
  if(view === "3d") url.searchParams.delete("view"); else url.searchParams.set("view",view);
  history.replaceState(null,"",url);
}
function startViewer() {
  el("poster").hidden = true;
  el("frame-slot").hidden = false;
  if(!frame) {
    frame = document.createElement("iframe");
    frame.title = "Interactive airflow comparison"; frame.allowFullscreen = true;
    frame.style.height = (window.innerWidth<850 ? "1050px" : "600px");
    el("frame-slot").append(frame);
  }
  frame.src = viewerUrl(true);
}
window.addEventListener("message", event => {
  if(!frame || event.source !== frame.contentWindow || event.origin !== window.location.origin) return;
  if(event.data?.type === "airflow-viewer-height" && Number.isFinite(event.data.height)) {
    frame.style.height = Math.min(5000, Math.max(280, Math.ceil(event.data.height)+2)) + "px";
  }
});
function applySelection(loadViewer) {
  for(const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed",String(b.dataset.mode === mode));
  el("view").value = view;
  el("expand").href = viewerUrl();
  el("launch").querySelector("span").textContent = view === "sections" ? "Explore cross-sections" : "Explore in 3D";
  const strong = document.createElement("strong"); strong.textContent = scenarios[mode].intro + " ";
  el("scenario-note").replaceChildren(strong,scenarios[mode].description);
  el("readout-context").textContent = scenarios[mode].name;
  if(loadViewer) startViewer();
  setAddress(); drawChart();
}
document.querySelectorAll("[data-mode]").forEach(b => b.addEventListener("click",() => {
  if(mode===b.dataset.mode && frame) return;
  mode = b.dataset.mode; applySelection(true);
}));
el("view").addEventListener("change",() => { view=el("view").value; applySelection(true) });
el("launch").addEventListener("click",startViewer);

function notice(message) {
  el("notice").textContent=message; clearTimeout(noticeTimer);
  noticeTimer=setTimeout(()=>{el("notice").textContent=""},3000);
}
el("share").addEventListener("click",async () => {
  const url = new URL(location.href); url.hash="";
  try {
    await navigator.clipboard.writeText(url.href); notice("App link copied"); return;
  } catch {}
  if(navigator.share) {
    try { await navigator.share({title:document.title,url:url.href}); return; }
    catch(error){if(error.name==="AbortError") return}
  }
  window.prompt("Copy this app link",url.href);
});

async function readSeries(which) {
  const response=await fetch(scenarios[which].csv);
  if(!response.ok) throw Error("Could not load results");
  const [head,...body]=(await response.text()).trim().split(/\r?\n/);
  const columns=head.replace(/^\uFEFF/,"").split(",");
  const index=Object.fromEntries(columns.map((key,i)=>[key,i]));
  const values={single:[],vestibule:[]};
  for(const line of body){
    const cells=line.split(","),kind=cells[index.case];
    if(!values[kind]) continue;
    values[kind].push({time_s:+cells[index.time_s],mean_room_C:+cells[index.mean_room_C],
      cumulative_room_in_m3:+cells[index.cumulative_room_in_m3],cumulative_outer_in_m3:+cells[index.cumulative_outer_in_m3]});
  }
  if(!values.single.length || !values.vestibule.length) throw Error("No results");
  samples[which]=values;
}
function nearest(rows,t) {
  let lo=0,hi=rows.length-1;
  while(lo<hi){const middle=(lo+hi)>>1;if(rows[middle].time_s<t)lo=middle+1;else hi=middle}
  if(lo && t-rows[lo-1].time_s<rows[lo].time_s-t)lo--;
  return rows[lo];
}
function updateTable(){
  if(!samples.cycle || !samples.open) return;
  const rows=[];
  for(const k of ["cycle","open"])for(const kind of ["single","vestibule"]){
    const row=samples[k][kind].at(-1), tr=document.createElement("tr");
    for(const text of [k==="cycle"?"Cycling":"Held open",kind==="single"?"Single door":"Two-door passage",
      row.mean_room_C.toFixed(2)+" °C",row.cumulative_room_in_m3.toFixed(2)+" m³",row.cumulative_outer_in_m3.toFixed(2)+" m³"]){
      const td=document.createElement("td");td.textContent=text;tr.appendChild(td);
    }
    rows.push(tr);
  }
  el("comparison").replaceChildren(...rows);
}
function tickSpacing(span){
  const raw=span/4,base=10**Math.floor(Math.log10(raw||1)),units=raw/base;
  return (units<=1?1:units<=2?2:units<=2.5?2.5:units<=5?5:10)*base;
}
const svgTag=(name,attributes,text)=>{
  const node=document.createElementNS("http://www.w3.org/2000/svg",name);
  Object.entries(attributes).forEach(([k,v])=>node.setAttribute(k,v));
  if(text!==undefined)node.textContent=text;return node;
};
let chartScale;
function drawChart() {
  const chart=el("chart"), data=samples[mode], field=variables[amount];
  const singleEnd=data?data.single.at(-1).cumulative_room_in_m3:expected[mode][0][1];
  const vestEnd=data?data.vestibule.at(-1).cumulative_room_in_m3:expected[mode][1][1];
  el("outcome").textContent="With "+(mode==="cycle"?"the doors cycling":"the doors held open")+
    ", the passage reduced total air entering the room by "+((1-vestEnd/singleEnd)*100).toFixed(1)+"% over 15 minutes.";
  el("chart-title").textContent=field.label+" ("+field.unit+")";
  el("scrub-time").textContent=minutes(time);el("readout-time").textContent=minutes(time);
  if(!data){
    chart.replaceChildren();el("scrub").disabled=true;
    const col=amount==="mean_room_C"?0:1;
    el("single-val").textContent=time===900?unitValue(expected[mode][0][col]):"—";
    el("vest-val").textContent=time===900?unitValue(expected[mode][1][col]):"—";
    return;
  }
  el("scrub").disabled=false;
  const width=Math.max(260,Math.round(chart.clientWidth)),height=width<480?192:223;
  const pad={left:width<380?30:39,right:18,top:12,bottom:32},right=width-pad.right,bottom=height-pad.bottom;
  const values=[...data.single.map(v=>v[amount]),...data.vestibule.map(v=>v[amount])];
  const min=amount==="mean_room_C"?Math.min(...values):0,max=Math.max(...values);
  const step=tickSpacing(max-min),low=Math.floor(min/step)*step,high=Math.ceil(max/step)*step||1;
  const X=t=>pad.left+(right-pad.left)*t/900,Y=v=>bottom-(bottom-pad.top)*(v-low)/(high-low||1);
  chartScale={left:pad.left,right,width};chart.setAttribute("viewBox",`0 0 ${width} ${height}`);
  chart.setAttribute("aria-label",field.label+" under "+scenarios[mode].name.toLowerCase()+" for both entrance designs over 15 minutes.");
  const elems=[];
  for(let y=low;y<=high+step*.01;y+=step){
    elems.push(svgTag("line",{x1:pad.left,x2:right,y1:Y(y),y2:Y(y),stroke:"#e0e7df"}));
    elems.push(svgTag("text",{x:pad.left-7,y:Y(y)+4,"text-anchor":"end",class:"svg-label"},Number(y.toFixed(2))));
  }
  for(const minute of (width<500?[0,5,10,15]:[0,3,6,9,12,15])){
    elems.push(svgTag("text",{x:X(minute*60),y:height-8,"text-anchor":"middle",class:"svg-label"},minute===15?"15 min":minute));
  }
  elems.push(svgTag("line",{x1:X(time),x2:X(time),y1:pad.top,y2:bottom,stroke:"#829988","stroke-dasharray":"3 4"}));
  for(const [key,ink] of [["single","#b14d25"],["vestibule","#1d6053"]]){
    const sequence=data[key],current=nearest(sequence,time),points=sequence.map(v=>X(v.time_s).toFixed(2)+","+Y(v[amount]).toFixed(2)).join(" ");
    elems.push(svgTag("polyline",{points,fill:"none",stroke:ink,"stroke-width":2.8}));
    elems.push(svgTag("circle",{cx:X(current.time_s),cy:Y(current[amount]),r:4.5,fill:ink,stroke:"white","stroke-width":1.5}));
    el(key==="single"?"single-val":"vest-val").textContent=unitValue(current[amount]);
  }
  chart.replaceChildren(...elems);
}
function setTime(value){time=Math.max(0,Math.min(900,Math.round(value/2)*2));el("scrub").value=time;drawChart()}
el("scrub").addEventListener("input",e=>setTime(+e.target.value));
function chartTime(e) {
  if(!chartScale || !samples[mode])return;
  const r=el("chart").getBoundingClientRect(),x=(e.clientX-r.left)/r.width*chartScale.width;
  setTime((x-chartScale.left)/(chartScale.right-chartScale.left)*900);
}
el("chart").addEventListener("pointerdown",e=>{el("chart").setPointerCapture(e.pointerId);chartTime(e)});
el("chart").addEventListener("pointermove",e=>{if(el("chart").hasPointerCapture(e.pointerId))chartTime(e)});
document.querySelectorAll("[data-field]").forEach(b=>b.addEventListener("click",()=>{
  amount=b.dataset.field;document.querySelectorAll("[data-field]").forEach(f=>f.setAttribute("aria-pressed",String(f===b)));drawChart();
}));
applySelection(false);
if(view==="sections" || mode==="open") startViewer();
Promise.allSettled([readSeries("cycle"),readSeries("open")]).then(results=>{
  if(results.some(r=>r.status==="rejected"))el("chart-state").textContent="A time series could not be loaded. Open the corresponding CSV under Data & downloads.";
  updateTable();drawChart();
});
if("ResizeObserver" in window)new ResizeObserver(()=>drawChart()).observe(document.querySelector(".chart-wrap"));
else window.addEventListener("resize",drawChart);
