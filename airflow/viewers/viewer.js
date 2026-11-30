"use strict";
if (new URLSearchParams(location.search).get("embed") === "1") {
  document.documentElement.classList.add("embedded");
  addEventListener("DOMContentLoaded", () => {
    let height = 0;
    const update = () => {
      const next = Math.ceil(document.querySelector("main").getBoundingClientRect().bottom);
      if (next !== height) {
        height = next;
        parent.postMessage({type: "airflow-viewer-height", height}, location.origin);
      }
    };
    new ResizeObserver(update).observe(document.querySelector("main"));
    update();
  });
}

// Decode the solver's original little-endian words. These transforms only
// rearrange bits and difference successive samples before transport.
function decodeTracers(bytes, scene, start, count) {
  let offset = 0;
  const frames = [];
  let previous = null;
  for (let frame = 0; frame < count; frame++) {
    const n = scene.particles[start + frame][1];
    const raw = new ArrayBuffer(12*n);
    const result = new DataView(raw);
    let id = 0, old = 0;
    for (let i = 0; i < n; i++) {
      const delta = bytes[offset+i] | bytes[offset+n+i]<<8 | bytes[offset+2*n+i]<<16 | bytes[offset+3*n+i]<<24;
      id = (id + delta) >>> 0;
      result.setUint32(12*i, id, true);
      while (previous && old < previous.byteLength/12 && previous.getUint32(old*12,true)<id) old++;
      const matched = previous && old < previous.byteLength/12 && previous.getUint32(old*12,true)===id;
      for (let channel=0; channel<4; channel++) {
        const a = offset + n*(4 + 2*channel) + i;
        const val = bytes[a] | bytes[a+n]<<8;
        const diff = (val>>>1) ^ -(val&1);
        const prev = matched ? previous.getUint16(old*12+4+channel*2,true) : 0;
        result.setUint16(12*i+4+channel*2, prev+diff, true);
      }
    }
    frames.push(new Uint8Array(raw));
    previous = result; offset += n*12;
  }
  if (offset!==bytes.byteLength) throw Error("Invalid tracer chunk length");
  return frames;
}

function decodeSlices(bytes, scene, count) {
  const frames=Array.from({length:count},()=>({}));
  const nx=scene.shape[0];
  let offset=0;
  for (const [field,ny] of [["plan",scene.shape[1]],["section",scene.shape[2]]]) {
    const size=nx*ny, lane=count*size;
    const buffers=frames.map(frame=>{
      const words=new Uint32Array(size*4);
      frame[field]=new Float32Array(words.buffer);
      return words;
    });
    for (let c=0; c<4; c++) {
      const prevValue=new Uint32Array(size), prevStep=new Uint32Array(size);
      for(let f=0; f<count; f++) {
        let index=0;
        for(let row=0; row<ny; row++) {
          let residual=0;
          for(let col=0; col<nx; col++,index++) {
            const k=offset+f*size+index;
            const val=bytes[k]|bytes[k+lane]<<8|bytes[k+lane*2]<<16|bytes[k+lane*3]<<24;
            residual=(residual+((val>>>1)^-(val&1)))>>>0;
            prevStep[index]+=residual;
            prevValue[index]+=prevStep[index];
            const ordered=prevValue[index];
            buffers[f][4*index+c]=ordered>>>31 ? ordered^0x80000000 : ~ordered;
          }
        }
      }
      offset+=lane*4;
    }
  }
  if(offset!==bytes.byteLength)throw Error("Invalid cross-section chunk length");
  return frames;
}

function fieldStore(slug, kind, repaint) {
  const available=new Map(), jobs=new Map(), errors=new Set();
  const status=document.getElementById("loadStatus");
  let visible=new Set(), busy=false;
  async function fetchChunk(key,scene,number) {
    const size=scene.block_size, start=number*size;
    const length=(kind==="particles"?scene.particles:scene.frames).length;
    const count=Math.min(size,length-start);
    const response=await fetch("fields/"+slug+"/"+key+".bin");
    if(!response.ok) throw Error("Simulation data request failed");
    const compressed=new Uint8Array(await response.arrayBuffer());
    let bytes=compressed;
    if(compressed[0]===0x1f && compressed[1]===0x8b) {
      const gunzip=new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
      bytes=new Uint8Array(await new Response(gunzip).arrayBuffer());
    }
    const frames=kind==="particles"?decodeTracers(bytes,scene,start,count):decodeSlices(bytes,scene,count);
    available.set(key,frames);
    while(available.size>12){
      const old=[...available.keys()].find(k=>!visible.has(k));
      if(old===undefined)break;
      available.delete(old);
    }
  }
  function request(scene,number){
    const key=scene.case+"-"+number;
    visible.add(key);
    if(available.has(key))return true;
    busy=true;
    if(!jobs.has(key)&&!errors.has(key)){
      const job=fetchChunk(key,scene,number)
        .catch(()=>errors.add(key)).finally(()=>{jobs.delete(key);if(visible.has(key))repaint()});
      jobs.set(key,job);
    }
    return false;
  }
  return {
    begin(){visible=new Set();busy=false},
    ready(scene,first,last){
      let complete=true;
      for(let n=Math.floor(first/scene.block_size);n<=Math.floor(last/scene.block_size);n++){
        if(!request(scene,n))complete=false;
      }
      return complete;
    },
    frame(scene,i){return available.get(scene.case+"-"+Math.floor(i/scene.block_size))[i%scene.block_size]},
    finish(){
      const failed=[...visible].some(k=>errors.has(k));
      const state=failed?"failed":busy?"loading":"ready";
      if(status.dataset.state===state)return;
      status.dataset.state=state;
      status.hidden=state==="ready";
      status.textContent=failed?"Couldn’t load this part of the run. ":"Loading simulation frames…";
      if(failed){
        const retry=document.createElement("button");
        retry.textContent="Retry";retry.type="button";
        retry.onclick=()=>{errors.clear();repaint()};
        status.append(retry);
      }
    },
    get waiting(){return busy}
  };
}
