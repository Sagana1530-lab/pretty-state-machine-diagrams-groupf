"use strict";

let jsonDraft=false;
let jsonTimer=null;
let lastJSONKind="model";
let jsonValues={model:null,layout:null,workspace:null,quality:null,original:null};
let inlineTarget=null;
let visualDrag=null;
let placing=false;
let connectSource=null;
let clipboardIds=null;
let alignmentGuides=[];
let editorRevision=0;
let previewFrame=0;
const controlPool=new Map();
let usedControls=new Set();
const synchronized={model:null,layout:null};
const jsonChanges={model:[],layout:[]};
window.visualEditorReady=true;

function sourceDocument(kind=el("json-kind").value) {
  if (!current) return el("source").value;
  if (kind==="original") return current.originalSource || jsonValues.original || "";
  const object=kind==="model" ? current.model : kind==="layout" ? current.layout :
    kind==="workspace" ? workspaceDocument() : current.quality;
  return JSON.stringify(object,null,2);
}

function syncDocuments({force=false}={}) {
  if (!current) return;
  if (jsonDraft && !force) return;
  for (const key of ["model","layout"]) {
    if (synchronized[key]!==current[key]) {
      jsonChanges[key]=synchronized[key] ? documentChanges(synchronized[key],current[key]) : [];
      synchronized[key]=current[key];
    }
  }
  const input=el("source"),start=input.selectionStart,end=input.selectionEnd,scroll=input.scrollTop;
  const value=sourceDocument();
  if (input.value!==value) {
    input.value=value;
    input.setSelectionRange(Math.min(start,value.length),Math.min(end,value.length));
    input.scrollTop=scroll;
  }
  jsonValues[el("json-kind").value]=input.value;
  jsonDraft=false;
  el("source").readOnly=["quality","original"].includes(el("json-kind").value);
  el("json-status").textContent=tr("已同步");
  const list=el("json-changes");list.replaceChildren();
  const changes=jsonChanges[el("json-kind").value] || [];
  el("json-diff").hidden=!changes.length;
  for (const {path,value} of changes) {
    const li=document.createElement("li"),mark=document.createElement("mark");
    mark.textContent=path+" = "+String(JSON.stringify(value) ?? "∅").slice(0,120);
    li.append(mark);list.append(li);
  }
}
function documentChanges(before,after,path="",changes=[]) {
  if (changes.length>=12 || Object.is(before,after)) return changes;
  if (before && after && typeof before==="object" && typeof after==="object") {
    for (const key of new Set([...Object.keys(before),...Object.keys(after)]))
      documentChanges(before[key],after[key],path+"/"+key.replaceAll("~","~0").replaceAll("/","~1"),changes);
  } else changes.push({path,value:after});
  return changes;
}

function regionIndex(model=current?.model) {
  const regions=[];
  function visit(group) {
    for (const region of group || []) {
      regions.push(region);
      for (const state of region.vertices) visit(state.regions);
    }
  }
  visit(model?.regions);
  return regions;
}

function objectFor(id) {
  for (const region of regionIndex()) {
    if (region.id===id) return {item:region,field:"regions",region};
    for (const field of ["vertices","transitions"]) {
      const item=region[field].find(item=>item.id===id);
      if (item) return {item,field,region};
    }
  }
  return null;
}

async function commitOperations(operations,{fromJSON=false}={}) {
  if (!current || busy) return false;
  if (jsonDraft && !fromJSON) {
    el("json-status").textContent=tr("請先套用或修正 JSON 草稿，再編輯圖形。");
    return false;
  }
  if (projection || displayed!==current) {
    el("tool-status").textContent=tr("請先展開複合狀態，再修改其內容。");
    return false;
  }
  clearTimeout(jsonTimer);
  const revision=++editorRevision,epoch=inputEpoch;
  busy=true; formatControls();
  const previous=current;
  try {
    const response=await transport.request("transaction",{source:JSON.stringify(current.model),
      layout:current.layout,options:layoutSettings.options,locked,operations,provenance:current.provenance || {}});
    if (revision!==editorRevision || epoch!==inputEpoch) return false;
    if (!response.ok) {
      diagnostics(response.body.diagnostics || []);
      throw new Error(response.body.diagnostics?.[0]?.message || "The change was rejected.");
    }
    remember();
    current={...response.body,originalSource:previous.originalSource || jsonValues.original ||
      (el("format").value==="mock" ? el("source").value : ""),
      manual:true};
    for (const key of ["model","layout","workspace","quality"]) jsonValues[key]=null;
    automatic=null;
    const validIds=new Set(Object.keys(current.layout.nodes));
    locked=Object.fromEntries(Object.entries(locked).filter(([key])=>validIds.has(key)));
    collapsed=collapsed.filter(key=>validIds.has(key));
    jsonDraft=false;
    el("format").value="smd";
    renderEditor(focused,true);
    syncDocuments({force:true});
    el("edit-status").textContent="Saved · "+current.edit.affected+" affected transitions";
    return true;
  } catch(error) {
    el("edit-status").textContent=error.message;
    if (fromJSON) el("json-status").textContent=error.message;
    return false;
  } finally { busy=false; formatControls(); refreshVisual(); }
}

async function applyJSON() {
  if (!current || !jsonDraft) return;
  if (busy) {clearTimeout(jsonTimer);jsonTimer=setTimeout(applyJSON,300);return;}
  const kind=el("json-kind").value;
  if (kind==="model" && el("format").value==="mock") return;
  try { JSON.parse(el("source").value); }
  catch(error) { el("json-status").textContent=error.message; return; }
  if (kind==="workspace") {
    const accepted=await restoreWorkspace(el("source").value);
    return accepted;
  }
  if (!["model","layout"].includes(kind)) return;
  await commitOperations([{type:kind==="model"?"replaceModel":"replaceLayout",text:el("source").value}],{fromJSON:true});
}

el("source").addEventListener("input",()=>{
  el("inline-editor").hidden=true;inlineTarget=null;
  jsonDraft=true;
  jsonValues[el("json-kind").value]=el("source").value;
  el("json-status").textContent=tr("草稿・驗證中…");
  clearTimeout(jsonTimer);
  jsonTimer=setTimeout(applyJSON,750);
});
el("apply-json").addEventListener("click",applyJSON);
el("generate").addEventListener("click",()=>clearTimeout(jsonTimer),true);
el("json-kind").addEventListener("change",()=>{
  if (jsonDraft) {
    el("json-kind").value=lastJSONKind;
    el("json-status").textContent=tr("請先套用或放棄草稿，再切換文件。");
    return;
  }
  const kind=el("json-kind").value;
  lastJSONKind=kind;
  const draft=jsonValues[kind];
  el("source").value=draft || sourceDocument(kind);
  el("source").readOnly=["quality","original"].includes(kind);
  jsonDraft=Boolean(draft && draft!==sourceDocument(kind) && !["quality","original"].includes(kind));
  if (!jsonDraft) syncDocuments({force:true});
});
el("discard-json").addEventListener("click",()=>{
  clearTimeout(jsonTimer);
  jsonDraft=false;
  jsonValues[el("json-kind").value]=null;
  syncDocuments({force:true});
});

function formField(label,value,multiline=false) {
  const wrapper=document.createElement("label");
  const captions={displayName:"顯示名稱",entry:"進入行為",exit:"離開行為",do:"持續行為",defer:"延後事件",invariant:"不變條件",
    triggers:"觸發事件",guard:"守衛條件",effect:"轉移效果",sourceId:"來源 ID",targetId:"目標 ID"};
  wrapper.textContent=tr(captions[label] || label);
  const input=document.createElement(multiline?"textarea":"input");
  input.name=label; input.value=value || "";
  input.initialValue=input.value;
  input.rows=3; input.autocomplete="off"; input.spellcheck=false;
  wrapper.append(input);
  el("property-fields").append(wrapper);
}

function openProperties(id) {
  const found=objectFor(id);
  if (!found || busy || jsonDraft) return;
  inlineTarget={id,...found};
  const fields=el("property-fields");
  fields.replaceChildren();
  const {item,field}=found;
  if (field==="transitions") {
    formField("triggers",(item.triggers || []).join("\n"),true);
    for (const name of ["guard","effect"]) formField(name,item[name],true);
    formField("sourceId",item.sourceId);
    formField("targetId",item.targetId);
  } else {
    formField("displayName",item.displayName,Boolean(item.displayName?.includes("\n")));
    if (item.kind==="pseudostate") {
      const label=document.createElement("label");label.textContent=tr("偽狀態類型");
      const select=document.createElement("select");select.name="pseudostateKind";
      for (const option of el("component-kind").options)
        if (!["state","composite","final","transition"].includes(option.value)) select.add(new Option(option.text,option.value));
      select.value=item.pseudostateKind;label.append(select);fields.append(label);
      select.initialValue=select.value;
    }
    if (item.kind==="state" || item.kind==="composite") {
      for (const name of ["entry","exit","do","defer"])
        formField(name,(item.behaviors?.[name] || []).join("\n"),true);
      formField("invariant",item.behaviors?.invariant,true);
    }
  }
  el("inline-editor").hidden=false;
  positionProperties();
  fields.querySelector("input,textarea")?.focus();
  fields.querySelector("input,textarea")?.select();
}
function positionProperties() {
  if (!inlineTarget || el("inline-editor").hidden) return;
  const {id,field}=inlineTarget;
  if (!objectFor(id)) {closeProperties();return;}
  const edge=current.layout.edges[id];
  const shape=field==="transitions" ? edge.labelBounds || edge.points[Math.floor(edge.points.length/2)] :
    field==="regions" ? current.layout.regions[id].labelBounds || current.layout.regions[id].bounds :
    current.layout.nodes[id].labelBounds || current.layout.nodes[id].bounds;
  const point=camera.toCanvas(shape);
  const form=el("inline-editor");
  form.style.left=Math.max(8,Math.min(camera.size.width-300,point.x))+"px";
  form.style.maxHeight=Math.max(100,camera.size.height-16)+"px";
  form.style.top=Math.max(8,Math.min(camera.size.height-form.offsetHeight-8,point.y))+"px";
}
function closeProperties() { el("inline-editor").hidden=true; inlineTarget=null;canvas.focus({preventScroll:true}); }
el("inline-editor").addEventListener("submit",async event=>{
  event.preventDefault();
  if (!inlineTarget) return;
  const form=new FormData(event.target),patch={};
  const changed=key=>{
    const field=el("property-fields").querySelector('[name="'+key+'"]');
    return field && field.value!==field.initialValue;
  };
  if (inlineTarget.field==="transitions") {
    if (changed("triggers")) {
      patch.triggers=String(form.get("triggers")).split("\n").filter(Boolean);
      if (!patch.triggers.length) patch.triggers=null;
    }
    for (const key of ["guard","effect","sourceId","targetId"])
      if (changed(key)) patch[key]=form.get(key) || null;
  } else {
    const name=String(form.get("displayName"));
    if (changed("displayName")) patch.displayName=name.trim() ? name : null;
    if (changed("pseudostateKind")) patch.pseudostateKind=form.get("pseudostateKind");
    if (inlineTarget.item.kind==="state" || inlineTarget.item.kind==="composite") {
      const behaviors=structuredClone(inlineTarget.item.behaviors || {});
      let dirty=false;
      for (const key of ["entry","exit","do","defer"]) {
        if (!changed(key)) continue;
        dirty=true;
        const lines=String(form.get(key)).split("\n").filter(Boolean);
        if (lines.length) behaviors[key]=lines;
        else delete behaviors[key];
      }
      if (changed("invariant")) {
        dirty=true;
        if (form.get("invariant")) behaviors.invariant=form.get("invariant");
        else delete behaviors.invariant;
      }
      if (dirty) patch.behaviors=Object.keys(behaviors).length ? behaviors : null;
    }
  }
  if (!Object.keys(patch).length) {closeProperties();return;}
  if (await commitOperations([{type:"properties",id:inlineTarget.id,patch}])) closeProperties();
});
el("inline-editor").addEventListener("keydown",event=>{
  event.stopPropagation();
  if (event.key==="Escape") { event.preventDefault(); closeProperties(); }
  if (event.key==="Enter" && event.shiftKey && event.target.name==="displayName" && event.target.tagName==="INPUT") {
    event.preventDefault();
    const previous=event.target,input=document.createElement("textarea"),start=previous.selectionStart,end=previous.selectionEnd;
    input.name=previous.name;input.rows=3;input.initialValue=previous.initialValue;
    input.value=previous.value.slice(0,start)+"\n"+previous.value.slice(end);
    previous.replaceWith(input);input.focus();input.setSelectionRange(start+1,start+1);
    return;
  }
  if (event.key==="Enter" && event.target.tagName==="INPUT") {
    event.preventDefault(); el("inline-editor").requestSubmit();
  }
});
el("cancel-properties").addEventListener("click",closeProperties);
el("properties-open").addEventListener("click",()=>{ if (focused) openProperties(focused.id); });
el("auto-label").addEventListener("click",()=>{ if (focused?.edge) commitOperations([{type:"autoLabel",id:focused.id}]); });
el("region-properties").addEventListener("click",()=>openProperties(el("palette-region").value));
drawing.addEventListener("dblclick",event=>{
  const target=event.target.closest("[data-node-id],[data-node-label-id],[data-edge-id],[data-region-id]");
  if (!target) return;
  const id=target.dataset.nodeId || target.dataset.nodeLabelId || target.dataset.edgeId || target.dataset.regionId;
  if (target.dataset.edgeId && event.altKey) { addWaypoint(id,event); return; }
  event.preventDefault(); event.stopPropagation(); openProperties(id);
});

function control(type,id,point,caption) {
  const key=JSON.stringify([type,id,caption]);
  usedControls.add(key);
  const button=controlPool.get(key) || document.createElement("button");
  controlPool.set(key,button);
  button.type="button"; button.className="object-handle "+type;
  button.dataset.handle=type; button.dataset.id=id;
  button.setAttribute("aria-label",caption || type);
  const position=camera.toCanvas(point);
  button.style.left=position.x+"px"; button.style.top=position.y+"px";
  if (!button.isConnected) el("visual-overlay").append(button);
  return button;
}
function refreshVisual() {
  if (!current) return;
  el("auto-label").disabled=busy || !focused?.edge || !current.layout.edges[focused.id]?.labelBounds;
  const regionSelect=el("palette-region"),previous=regionSelect.value;
  if (regionSelect.model!==current.model) {
    regionSelect.model=current.model;
    regionSelect.replaceChildren(...regionIndex().map(region=>new Option(region.displayName || tr("未命名區域"),region.id)));
    if ([...regionSelect.options].some(option=>option.value===previous)) regionSelect.value=previous;
  }
  usedControls=new Set();
  if (!busy && !projection && focused && displayed===current) {
    const {id}=focused;
    if (!focused.edge && current.layout.nodes[id] && !Object.hasOwn(locked,id) &&
        ["state","composite"].includes(focused.item.kind)) {
      const {x,y,width:w,height:h}=current.layout.nodes[id].bounds;
      for (const [key,px,py] of [["nw",x,y],["n",x+w/2,y],["ne",x+w,y],["e",x+w,y+h/2],
        ["se",x+w,y+h],["s",x+w/2,y+h],["sw",x,y+h],["w",x,y+h/2]]) {
        const handle=control("resize",id,{x:px,y:py},tr("調整大小")+" "+key);
        handle.dataset.side=key;
      }
    } else if (focused.edge && current.layout.edges[id]) {
      const geom=current.layout.edges[id],points=geom.points;
      points.forEach((point,index)=>{
        const endpoint=index===0 || index===points.length-1;
        const handle=control(endpoint?"endpoint":"waypoint",id,point,endpoint ?
          (index===0?tr("重新連接來源"):tr("重新連接目標")):tr("轉折點")+" "+index);
        handle.dataset.index=index;
      });
      for (let index=0;index<points.length-1;index++) {
        const a=points[index],b=points[index+1];
        const handle=control("segment",id,{x:(a.x+b.x)/2,y:(a.y+b.y)/2},tr("移動線段")+" "+index);
        handle.dataset.index=index;
      }
      if (geom.labelBounds) {
        const b=geom.labelBounds;
        control("label",id,{x:b.x+b.width/2,y:b.y-8},tr("移動轉移標籤"));
      }
    }
  }
  for (const [key,button] of controlPool) if (!usedControls.has(key)) {
    button.remove();controlPool.delete(key);
  }
  positionProperties();
}
function visualFrame() {
  if (window.visualEditorReady) {
    refreshVisual();
    for (const line of el("visual-overlay").querySelectorAll(".alignment-guide")) line.remove();
    if (!drag?.id) alignmentGuides=[];
    for (const guide of alignmentGuides) {
      const line=document.createElement("div");
      line.className="alignment-guide "+guide.axis;
      const p=camera.toCanvas({x:guide.at,y:guide.at});
      if (guide.axis==="x") line.style.left=p.x+"px";
      else line.style.top=p.y+"px";
      el("visual-overlay").append(line);
    }
  }
}

function pointAt(event) {
  return camera.toModel(camera.screenToCanvas(event.clientX,event.clientY));
}
function snapped(point) {
  if (!el("snap-grid").checked) return point;
  return {x:Math.round(point.x/8)*8,y:Math.round(point.y/8)*8};
}
function snapPosition(id,point) {
  point=snapped(point);
  alignmentGuides=[];
  const own=current.layout.nodes[id].bounds;
  for (const axis of ["x","y"]) {
    const dimension=axis==="x"?"width":"height";
    let best=6/camera.scale,matched=null;
    for (const [key,part] of Object.entries(current.layout.nodes)) {
      if (key===id || selectedStates.has(key)) continue;
      const b=part.bounds;
      for (const fraction of [0,.5,1]) {
        const target=b[axis]+b[dimension]*fraction;
        const delta=target-(point[axis]+own[dimension]*fraction);
        if (Math.abs(delta)<best) {best=Math.abs(delta);matched={delta,target};}
      }
    }
    if (matched) {
      point={...point,[axis]:point[axis]+matched.delta};
      alignmentGuides.push({axis,at:matched.target});
    }
  }
  return point;
}
function drawPreview(bounds) {
  const overlay=el("visual-overlay");
  let preview=overlay.querySelector(".edit-preview");
  if (!preview) { preview=document.createElement("div"); preview.className="edit-preview"; overlay.append(preview); }
  const p=camera.toCanvas(bounds);
  Object.assign(preview.style,{left:p.x+"px",top:p.y+"px",
    width:Math.max(1,bounds.width*camera.scale)+"px",height:Math.max(1,bounds.height*camera.scale)+"px"});
}
function previewEdit() {
  previewFrame=0;
  const operation=visualDrag;
  if (!operation?.end) return;
  const {kind,before,start,end}=operation;
  if (kind==="resize") drawPreview(operation.bounds);
  else if (kind==="marquee") drawPreview({x:Math.min(start.x,end.x),y:Math.min(start.y,end.y),
    width:Math.abs(start.x-end.x),height:Math.abs(start.y-end.y)});
  else if (kind==="label") drawPreview({...before.labelBounds,x:before.labelBounds.x+end.x-start.x,
    y:before.labelBounds.y+end.y-start.y});
  else {
    let svg=el("visual-overlay").querySelector("svg.edit-preview-path");
    if (!svg) {
      svg=document.createElementNS(ns,"svg");svg.classList.add("edit-preview-path");
      svg.append(document.createElementNS(ns,"polyline"));el("visual-overlay").append(svg);
    }
    const points=routeForDrag(operation).map(point=>camera.toCanvas(point));
    svg.firstElementChild.setAttribute("points",points.map(p=>p.x+","+p.y).join(" "));
  }
}
function connectionTarget(event) {
  return [...document.elementsFromPoint(event.clientX,event.clientY)]
    .map(node=>node.closest("[data-node-id],[data-node-label-id]")).find(Boolean);
}
function clearConnectionTargets() {
  for (const node of drawing.querySelectorAll(".connection-target,.invalid-target"))
    node.classList.remove("connection-target","invalid-target");
}

canvas.addEventListener("pointerdown",event=>{
  if (busy || !current || jsonDraft || event.button!==0 || event.target.closest("#inline-editor,#object-menu")) return;
  const handle=event.target.closest("[data-handle]");
  if (handle) {
    event.preventDefault(); event.stopImmediatePropagation();
    const id=handle.dataset.id;
    visualDrag={pointerId:event.pointerId,kind:handle.dataset.handle,id,index:Number(handle.dataset.index),side:handle.dataset.side,
      start:pointAt(event),before:structuredClone(handle.dataset.handle==="resize" ? current.layout.nodes[id] : current.layout.edges[id])};
    return;
  }
  if (placing) {
    event.preventDefault(); event.stopImmediatePropagation();
    placeComponent(snapped(pointAt(event))); return;
  }
  if (event.pointerType==="touch") return;
  if (el("select-mode").getAttribute("aria-pressed")==="true" && !el("edit-mode").checked &&
      !canvas.classList.contains("pan-held") && el("pan-mode").getAttribute("aria-pressed")!=="true" &&
      !event.target.closest("[data-node-id],[data-node-label-id],[data-edge-id],#minimap") && event.shiftKey) {
    event.preventDefault(); event.stopImmediatePropagation();
    visualDrag={pointerId:event.pointerId,kind:"marquee",start:pointAt(event)};
    canvas.setPointerCapture(event.pointerId);
  }
},true);
canvas.addEventListener("pointermove",event=>{
  if (!visualDrag || visualDrag.pointerId!==event.pointerId) return;
  event.stopImmediatePropagation();
  const point=pointAt(event);
  if (!visualDrag.end && Math.hypot(point.x-visualDrag.start.x,point.y-visualDrag.start.y)*camera.scale<3) return;
  if (!canvas.hasPointerCapture(event.pointerId)) canvas.setPointerCapture(event.pointerId);
  visualDrag.end=snapped(point);
  if (visualDrag.kind==="endpoint") {
    clearConnectionTargets();
    const node=connectionTarget(event);
    const id=node && (node.dataset.nodeId || node.dataset.nodeLabelId),item=id && objectFor(id)?.item;
    const reason=item && (visualDrag.index===0 && item.kind==="final" ? "Final State cannot be a source." :
      visualDrag.index!==0 && item.pseudostateKind==="initial" ? "Initial cannot be a target." : null);
    if (node) node.classList.add(reason ? "invalid-target" : "connection-target");
    el("tool-status").textContent=reason || (node ? tr("放開後進行 UML 驗證。") : tr("放開到狀態上以重新連接。"));
  }
  if (visualDrag.kind==="resize") {
    const b=visualDrag.before.bounds, {side}=visualDrag,p=visualDrag.end;
    const x=side.includes("w")?p.x:b.x,y=side.includes("n")?p.y:b.y;
    visualDrag.bounds={x,y,width:(side.includes("e")?p.x:b.x+b.width)-x,
      height:(side.includes("s")?p.y:b.y+b.height)-y};
  }
  if (!previewFrame) previewFrame=requestAnimationFrame(previewEdit);
},true);
canvas.addEventListener("pointerup",event=>{
  if (!visualDrag || visualDrag.pointerId!==event.pointerId) return;
  event.preventDefault(); event.stopImmediatePropagation();
  const operation=visualDrag; visualDrag=null;
  clearConnectionTargets();
  for (const item of el("visual-overlay").querySelectorAll(".edit-preview,.edit-preview-path")) item.remove();
  finishVisualDrag(operation,event);
},true);
canvas.addEventListener("pointercancel",()=>{visualDrag=null;refreshVisual();},true);

function orthogonal(points) {
  const result=[];
  for (const point of points) {
    const previous=result.at(-1);
    if (previous && previous.x!==point.x && previous.y!==point.y)
      result.push({x:point.x,y:previous.y});
    if (!previous || previous.x!==point.x || previous.y!==point.y) result.push(point);
  }
  return result;
}
function routeForDrag({kind,before,index,end}) {
  const points=structuredClone(before.points);
  if (kind==="endpoint") points[index]=end;
  else if (kind==="waypoint") points[index]=end;
  else {
    const a=points[index],b=points[index+1];
    if (a.x===b.x) {
      if (index===0) points.splice(1,0,{x:end.x,y:a.y},{x:end.x,y:b.y});
      else if (index+1===points.length-1) points.splice(index,1,{...a,x:end.x},{x:end.x,y:b.y},b);
      else { a.x=end.x; b.x=end.x; }
    } else {
      if (index===0) points.splice(1,0,{x:a.x,y:end.y},{x:b.x,y:end.y});
      else if (index+1===points.length-1) points.splice(index,1,{...a,y:end.y},{x:b.x,y:end.y},b);
      else {a.y=end.y;b.y=end.y;}
    }
  }
  return orthogonal(points);
}
async function finishVisualDrag(operation,event) {
  const {id,kind,index,before,start,end}=operation;
  if (!end) return;
  if (kind==="resize") await commitOperations([{type:"resize",id,bounds:operation.bounds}]);
  else if (kind==="label") {
    const b=before.labelBounds;
    await commitOperations([{type:"label",id,bounds:{...b,x:b.x+end.x-start.x,y:b.y+end.y-start.y}}]);
  } else if (kind==="endpoint") {
    const found=connectionTarget(event);
    const target=found && (found.dataset.nodeId || found.dataset.nodeLabelId);
    if (target) await commitOperations([{type:"properties",id,patch:{[index===0?"sourceId":"targetId"]:target}}]);
    else el("tool-status").textContent=tr("放開到狀態上以重新連接。");
  } else if (kind==="segment" || kind==="waypoint") {
    await commitOperations([{type:"route",id,points:routeForDrag(operation)}]);
  } else if (kind==="marquee") {
    const x=Math.min(start.x,end.x),y=Math.min(start.y,end.y),r=Math.max(start.x,end.x),b=Math.max(start.y,end.y);
    selectedStates=new Set(Object.entries(current.layout.nodes).filter(([_,v])=>
      v.bounds.x>=x && v.bounds.y>=y && v.bounds.x+v.bounds.width<=r && v.bounds.y+v.bounds.height<=b).map(([key])=>key));
    const id=[...selectedStates][0];
    if (id) {
      const selection=new Set(selectedStates);
      selectItem(id,"vertices");
      selectedStates=selection; highlight(); refreshVisual();
    }
  }
}
el("visual-overlay").addEventListener("dblclick",event=>{
  const handle=event.target.closest('[data-handle="waypoint"]');
  if (!handle) return;
  const id=handle.dataset.id,index=Number(handle.dataset.index);
  const points=structuredClone(current.layout.edges[id].points);
  points.splice(index,1);
  commitOperations([{type:"route",id,points:orthogonal(points)}]);
});
function addWaypoint(id,event) {
  const point=snapped(pointAt(event));
  const points=structuredClone(current.layout.edges[id].points);
  let best=0,distance=Infinity,projected=point;
  for (let i=0;i<points.length-1;i++) {
    const a=points[i],b=points[i+1];
    const nearest={x:Math.max(Math.min(a.x,b.x),Math.min(Math.max(a.x,b.x),point.x)),
      y:Math.max(Math.min(a.y,b.y),Math.min(Math.max(a.y,b.y),point.y))};
    const d=Math.hypot(point.x-nearest.x,point.y-nearest.y);
    if (d<distance) {distance=d;best=i+1;projected=nearest;}
  }
  points.splice(best,0,projected);
  commitOperations([{type:"route",id,points:orthogonal(points)}]);
}

async function placeComponent(point) {
  const kind=el("component-kind").value,regionId=el("palette-region").value;
  if (kind==="transition") {
    const found=Object.entries(current.layout.nodes).find(([_,v])=>point.x>=v.bounds.x && point.y>=v.bounds.y &&
      point.x<=v.bounds.x+v.bounds.width && point.y<=v.bounds.y+v.bounds.height);
    if (!found) return;
    if (!connectSource) {connectSource=found[0];el("tool-status").textContent=tr("請選取目標狀態。");return;}
    await commitOperations([{type:"create",regionId,element:{sourceId:connectSource,targetId:found[0]}}]);
  } else {
    const element=["state","composite","final"].includes(kind)?{kind}:{kind:"pseudostate",pseudostateKind:kind};
    await commitOperations([{type:"create",regionId,element,...point}]);
  }
  placing=false;connectSource=null;
  el("tool-status").textContent="";
}
el("add-component").addEventListener("click",()=>{
  if (!current) return;
  placing=true; connectSource=null;
  el("tool-status").textContent=tr("點選畫布中的放置位置；轉移需要依序選取來源與目標。");
});
el("add-region").addEventListener("click",()=>{
  if (focused?.item.kind!=="composite") {el("tool-status").textContent=tr("請先選取複合狀態。");return;}
  commitOperations([{type:"addRegion",id:focused.id}]);
});
el("new-diagram").addEventListener("click",()=>{
  if (busy || jsonDraft) return;
  el("json-kind").value=lastJSONKind="model";
  el("source").readOnly=false;
  el("source").value=JSON.stringify({schemaVersion:"0.1.0-draft",id:"diagram",regions:[{id:"root",vertices:[],transitions:[]}]},null,2);
  el("format").value="smd";
  generate();
});
el("select-mode").addEventListener("click",()=>{
  el("select-mode").setAttribute("aria-pressed","true");
  el("pan-mode").setAttribute("aria-pressed","false");
  canvas.classList.remove("pan-mode");
  el("edit-mode").checked=false;
});
el("pan-mode").addEventListener("click",()=>{
  el("select-mode").setAttribute("aria-pressed",String(el("pan-mode").getAttribute("aria-pressed")!=="true"));
});
el("edit-mode").addEventListener("change",()=>{
  el("select-mode").setAttribute("aria-pressed",String(!el("edit-mode").checked));
});

async function duplicateSelection() {
  const ids=[...selectedStates];
  if (ids.length) await commitOperations([{type:"duplicate",ids,offset:{x:0,y:120}}]);
}
el("duplicate").addEventListener("click",duplicateSelection);
let deleting=[];
async function deleteSelection() {
  const ids=focused?.edge ? [focused.id] : [...selectedStates];
  if (!ids.length || busy || jsonDraft) return;
  const response=await transport.request("delete-preview",{source:JSON.stringify(current.model),ids});
  if (!response.ok) {diagnostics(response.body.diagnostics);return;}
  deleting=ids;
  el("delete-items").textContent=response.body.removed.join("\n");
  el("delete-preview").showModal();
}
el("delete-selection").addEventListener("click",deleteSelection);
el("cancel-delete").addEventListener("click",()=>el("delete-preview").close());
el("confirm-delete").addEventListener("click",async()=>{
  if (await commitOperations([{type:"delete",ids:deleting}])) el("delete-preview").close();
});
async function alignSelection() {
  const ids=[...selectedStates],mode=el("align-mode").value;
  if (ids.length<2) return;
  const bounds=ids.map(id=>({id,...current.layout.nodes[id].bounds}));
  const minX=Math.min(...bounds.map(b=>b.x)),minY=Math.min(...bounds.map(b=>b.y));
  const maxX=Math.max(...bounds.map(b=>b.x+b.width)),maxY=Math.max(...bounds.map(b=>b.y+b.height));
  const ordered=[...bounds].sort((a,b)=>mode==="horizontal"?a.x-b.x:a.y-b.y);
  const extent=mode==="horizontal" ? "width" : "height";
  const gap=((mode==="horizontal" ? maxX-minX : maxY-minY)-bounds.reduce((sum,b)=>sum+b[extent],0))/(ids.length-1);
  const distributed=new Map();
  let cursor=mode==="horizontal" ? minX : minY;
  for (const b of ordered) {distributed.set(b.id,cursor);cursor+=b[extent]+gap;}
  const moves={};
  bounds.forEach(b=>{
    let {x,y}=b;
    if (mode==="left") x=minX;
    if (mode==="right") x=maxX-b.width;
    if (mode==="center") x=(minX+maxX-b.width)/2;
    if (mode==="top") y=minY;
    if (mode==="bottom") y=maxY-b.height;
    if (mode==="horizontal") x=distributed.get(b.id);
    if (mode==="vertical") y=distributed.get(b.id);
    moves[b.id]={x,y};
  });
  await commitOperations([{type:"move",moves}]);
}
el("align-selection").addEventListener("click",alignSelection);

function objectCommand(command) {
  if (command==="properties" && focused) openProperties(focused.id);
  if (command==="duplicate") duplicateSelection();
  if (command==="delete") deleteSelection();
  if (command==="copy") clipboardIds={model:structuredClone(current.model),layout:structuredClone(current.layout),
    provenance:structuredClone(current.provenance || {}),ids:[...selectedStates]};
  if (command==="paste") {
    if (clipboardIds?.ids.length) commitOperations([{type:"paste",...clipboardIds,
      regionId:el("palette-region").value,offset:{x:32,y:120}}]);
  }
  if (command==="lock") el("toggle-lock").click();
  el("object-menu").hidden=true;
}
for (const button of el("object-menu").querySelectorAll("[data-command]"))
  button.addEventListener("click",()=>objectCommand(button.dataset.command));
canvas.addEventListener("contextmenu",event=>{
  event.preventDefault(); inspect(event.target);
  const point=camera.screenToCanvas(event.clientX,event.clientY);
  const menu=el("object-menu");
  menu.style.left=Math.min(camera.size.width-160,point.x)+"px";
  menu.style.top=Math.min(camera.size.height-220,point.y)+"px";
  menu.hidden=false;
});
document.addEventListener("pointerdown",event=>{
  if (!event.target.closest("#object-menu")) el("object-menu").hidden=true;
});
document.addEventListener("keydown",event=>{
  if (!current || event.target.closest("input,textarea,select,[contenteditable],#inline-editor,dialog")) return;
  if (event.key==="Escape") { placing=false;connectSource=null;closeProperties();selectedStates.clear();focused=null;highlight();refreshVisual(); }
  if (event.key===tr("刪除") || event.key==="Backspace") {event.preventDefault();deleteSelection();}
  if (event.ctrlKey || event.metaKey) {
    const command={c:"copy",v:"paste",d:"duplicate"}[event.key.toLowerCase()];
    if (command) {event.preventDefault();objectCommand(command);}
    if (event.key.toLowerCase()==="a") {
      event.preventDefault();
      const id=Object.keys(current.layout.nodes)[0];
      if (id) selectItem(id,"vertices");
      selectedStates=new Set(Object.keys(current.layout.nodes));
      highlight();refreshVisual();
    }
  }
});
refreshVisual();

for (const id of ["example","file"]) el(id).addEventListener("change",()=>{
  clearTimeout(jsonTimer);jsonDraft=false;
  el("json-kind").value=lastJSONKind="model";
  el("source").readOnly=false;
  for (const key of Object.keys(jsonValues)) jsonValues[key]=null;
});
