"use strict";

function usableBox(box) {
  return box && [box.x,box.y,box.width,box.height].every(Number.isFinite) &&
    box.width>=0 && box.height>=0 && (box.width>0 || box.height>0);
}

function unionBoxes(boxes) {
  let left=Infinity, top=Infinity, right=-Infinity, bottom=-Infinity;
  for (const box of boxes) {
    if (!usableBox(box)) continue;
    left=Math.min(left,box.x); top=Math.min(top,box.y);
    right=Math.max(right,box.x+box.width); bottom=Math.max(bottom,box.y+box.height);
  }
  if (!Number.isFinite(left)) return null;
  return {x:left,y:top,width:Math.max(1,right-left),height:Math.max(1,bottom-top)};
}

function measuredBox(element) {
  if (!element) return null;
  try {
    const box=element.getBBox();
    return usableBox(box) ? {x:box.x,y:box.y,width:box.width,height:box.height} : null;
  } catch { return null; }
}

class DiagramCamera {
  constructor(canvas,drawing,onFrame) {
    this.canvas=canvas;
    this.drawing=drawing;
    this.onFrame=onFrame;
    this.scale=1;
    this.center={x:0,y:0};
    this.size={width:0,height:0};
    this.content=null;
    this.fitOnResize=true;
    this.frame=0;
    this.observer=new ResizeObserver(()=>this.resize());
    this.observer.observe(canvas);
  }

  setScene(svg,layout,{preserve=false}={}) {
    let viewport=svg.viewBox.baseVal;
    if (!usableBox(viewport) || !viewport.width || !viewport.height) {
      viewport=unionBoxes([layout.viewport]) || {x:0,y:0,width:1,height:1};
      svg.setAttribute("viewBox",[viewport.x,viewport.y,viewport.width,viewport.height].join(" "));
    }
    this.origin={x:viewport.x,y:viewport.y};
    // This makes one unscaled CSS pixel correspond to one SVG user unit.
    // The exported SVG comes from the renderer and keeps its own attributes.
    svg.setAttribute("width",viewport.width);
    svg.setAttribute("height",viewport.height);
    const boxes=[];
    for (const child of svg.children) {
      if (child.localName==="rect" && child.getAttribute("width")==="100%" &&
          child.getAttribute("height")==="100%") {
        child.setAttribute("data-canvas-background","");
      } else if (child.localName==="g") boxes.push(measuredBox(child));
    }
    const geometry=Object.values(layout.nodes).map(part=>part.bounds);
    if (!boxes.some(Boolean)) {
      for (const edge of Object.values(layout.edges))
        geometry.push(edge.labelBounds,...edge.points.map(point=>({...point,width:1,height:1})));
    }
    this.content=unionBoxes([...boxes,...geometry]) || unionBoxes([layout.viewport]) ||
      {x:0,y:0,width:1,height:1};
    // Reserve room for strokes, arrowheads and the selection outline.
    const bounds=this.content;
    this.content={x:bounds.x-7,y:bounds.y-7,width:bounds.width+14,height:bounds.height+14};
    this.size={width:this.canvas.clientWidth,height:this.canvas.clientHeight};
    if (!preserve) this.fit();
    else {
      this.scale=this.limitScale(this.scale);
      this.keepVisible();
      this.invalidate();
    }
  }

  get fitScale() {
    if (!this.content || !this.size.width || !this.size.height) return 1;
    const {width,height}=this.size;
    const padding=Math.min(40,Math.max(12,Math.min(width,height)*.06));
    return Math.min(Math.max(1,width-2*padding)/this.content.width,
      Math.max(1,height-2*padding)/this.content.height);
  }

  limitScale(scale) {
    return Math.min(Math.max(8,this.fitScale*8),Math.max(this.fitScale*.5,scale));
  }

  fit() {
    if (!this.content) return;
    const {x,y,width,height}=this.content;
    this.center={x:x+width/2,y:y+height/2};
    this.scale=this.fitScale;
    this.fitOnResize=true;
    this.invalidate();
  }

  resize() {
    const width=this.canvas.clientWidth, height=this.canvas.clientHeight;
    if (!width || !height || (width===this.size.width && height===this.size.height)) return;
    this.size={width,height};
    if (!this.content) return;
    if (this.fitOnResize) this.fit();
    else {
      this.scale=this.limitScale(this.scale);
      this.keepVisible();
      this.invalidate();
    }
  }

  screenToCanvas(x,y) {
    if (!this.screenOrigin) {
      const bounds=this.canvas.getBoundingClientRect();
      this.screenOrigin={x:bounds.left+this.canvas.clientLeft,y:bounds.top+this.canvas.clientTop};
      requestAnimationFrame(()=>{ this.screenOrigin=null; });
    }
    return {x:x-this.screenOrigin.x,y:y-this.screenOrigin.y};
  }

  get canvasCenter() { return {x:this.size.width/2,y:this.size.height/2}; }

  toModel(point) {
    const middle=this.canvasCenter;
    return {x:this.center.x+(point.x-middle.x)/this.scale,
      y:this.center.y+(point.y-middle.y)/this.scale};
  }

  toCanvas(point) {
    const middle=this.canvasCenter;
    return {x:middle.x+(point.x-this.center.x)*this.scale,
      y:middle.y+(point.y-this.center.y)*this.scale};
  }

  keepVisible() {
    const b=this.content;
    const limit=(center,start,span,viewport)=>{
      const overlap=Math.min(80,viewport*.22,span*this.scale*.35);
      const margin=(viewport/2-overlap)/this.scale;
      return Math.min(start+span+margin,Math.max(start-margin,center));
    };
    this.center={x:limit(this.center.x,b.x,b.width,this.size.width),
      y:limit(this.center.y,b.y,b.height,this.size.height)};
  }

  move(center,scale=this.scale) {
    if (!this.content || ![center.x,center.y,scale].every(Number.isFinite)) return;
    this.center=center;
    this.scale=this.limitScale(scale);
    this.fitOnResize=false;
    this.keepVisible();
    this.invalidate();
  }

  anchor(point,model,targetScale) {
    const scale=this.limitScale(targetScale), middle=this.canvasCenter;
    this.move({x:model.x-(point.x-middle.x)/scale,y:model.y-(point.y-middle.y)/scale},scale);
  }

  zoom(factor,point=this.canvasCenter) {
    if (Number.isFinite(factor) && factor>0) this.anchor(point,this.toModel(point),this.scale*factor);
  }

  locate(bounds) {
    if (!usableBox(bounds)) return;
    const span=Math.max(bounds.width,bounds.height,1);
    const target=Math.max(110,Math.min(this.size.width,this.size.height)*.28);
    this.move({x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2},Math.max(this.scale,target/span));
  }

  get visible() {
    const point=this.toModel({x:0,y:0});
    return {...point,width:this.size.width/this.scale,height:this.size.height/this.scale};
  }

  invalidate() {
    if (this.frame) return;
    this.frame=requestAnimationFrame(()=>{
      this.frame=0;
      if (!this.content || !this.origin) return;
      const {x,y}=this.toCanvas(this.origin);
      this.drawing.style.transform="translate("+x+"px,"+y+"px) scale("+this.scale+")";
      this.onFrame(this);
    });
  }
}



function connectViewport() {
  const touches=new Map();
  let pinch=null;
  let space=false;
  const midpoint=(a,b)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const pointFor=event=>camera.screenToCanvas(event.clientX,event.clientY);
  const targetFor=event=>event.target.closest("[data-node-id],[data-node-label-id]");
  const isEditor=element=>element instanceof Element && element.closest("input,textarea,select,button,[contenteditable]");
  const setSpace=value=>{
    space=value;
    canvas.classList.toggle("pan-held",value);
  };
  function clearDrag() {
    drag?.ghost?.remove();
    for (const ghost of drag?.ghosts || []) ghost.element.remove();
    drag=null;
    canvas.classList.remove("dragging");
  }
  function panDrag(pointer,point,target) {
    return {pointer,point,center:{...camera.center},start:camera.toModel(point),moved:false,target};
  }

  for (const key of ["fit","find-diagram","reset"]) el(key).addEventListener("click",()=>camera.fit());
  el("zoom-in").addEventListener("click",()=>camera.zoom(1.25));
  el("zoom-out").addEventListener("click",()=>camera.zoom(.8));
  el("pan-mode").addEventListener("click",()=>{
    const active=el("pan-mode").getAttribute("aria-pressed")!=="true";
    el("pan-mode").setAttribute("aria-pressed",String(active));
    canvas.classList.toggle("pan-mode",active);
    if (active) el("edit-mode").checked=false;
  });
  el("edit-mode").addEventListener("change",()=>{
    el("pan-mode").setAttribute("aria-pressed","false");
    canvas.classList.remove("pan-mode");
  });
  el("minimap-toggle").addEventListener("click",()=>{
    minimapPreference=el("minimap").hidden;
    if (displayed) minimap();
  });
  el("grid-toggle").addEventListener("change",()=>canvas.classList.toggle("no-grid",!el("grid-toggle").checked));
  el("canvas-height").addEventListener("input",()=>{
    canvas.style.setProperty("--canvas-height",el("canvas-height").value+"px");
  });
  el("input-toggle").addEventListener("click",()=>{
    const panel=el("input-panel");
    panel.hidden=!panel.hidden;
    el("input-toggle").setAttribute("aria-expanded",String(!panel.hidden));
    panel.parentElement.classList.toggle("input-hidden",panel.hidden);
  });

  const viewer=el("viewer"), fullscreen=el("fullscreen");
  const reflectFullscreen=()=>{
    const expanded=document.fullscreenElement===viewer || viewer.classList.contains("expanded");
    fullscreen.setAttribute("aria-pressed",String(expanded));
    document.body.classList.toggle("expanded-viewer",expanded);
  };
  fullscreen.addEventListener("click",async ()=>{
    if (document.fullscreenElement===viewer) await document.exitFullscreen();
    else if (viewer.classList.contains("expanded")) viewer.classList.remove("expanded");
    else if (viewer.requestFullscreen) {
      try { await viewer.requestFullscreen(); }
      catch { viewer.classList.add("expanded"); }
    } else viewer.classList.add("expanded");
    reflectFullscreen();
  });
  document.addEventListener("fullscreenchange",reflectFullscreen);
  document.addEventListener("keydown",event=>{
    if (event.key==="Escape" && viewer.classList.contains("expanded")) {
      viewer.classList.remove("expanded");
      reflectFullscreen();
    }
    if (event.code==="Space" && !isEditor(event.target) &&
        (canvas.contains(event.target) || canvas.matches(":hover"))) {
      event.preventDefault();
      setSpace(true);
    }
  });
  document.addEventListener("keyup",event=>{ if (event.code==="Space") setSpace(false); });
  window.addEventListener("blur",()=>setSpace(false));

  canvas.addEventListener("wheel",event=>{
    if (!displayed || !(event.ctrlKey || event.metaKey) || event.target.closest("#minimap")) return;
    event.preventDefault();
    const units=event.deltaMode===1 ? 16 : event.deltaMode===2 ? camera.size.height : 1;
    const delta=Math.max(-240,Math.min(240,event.deltaY*units));
    camera.zoom(Math.exp(-delta*.0025),pointFor(event));
  },{passive:false});
  canvas.addEventListener("auxclick",event=>{ if (event.button===1) event.preventDefault(); });
  canvas.addEventListener("pointerdown",event=>{
    if (!displayed || ![0,1].includes(event.button) || event.target.closest("#minimap,#inline-editor,#object-menu,[data-handle]")) return;
    const point=pointFor(event);
    if (event.pointerType==="touch") {
      touches.set(event.pointerId,point);
      canvas.setPointerCapture(event.pointerId);
      if (touches.size>1) {
        clearDrag();
        const [a,b]=touches.values();
        pinch={distance:Math.max(1,distance(a,b)), anchor:camera.toModel(midpoint(a,b)),scale:camera.scale};
        return;
      }
    } else {
      if (drag || pinch) return;
    }
    const node=targetFor(event);
    const pan=space || event.button===1 || el("pan-mode").getAttribute("aria-pressed")==="true";
    if (event.button===1) event.preventDefault();
    drag=panDrag(event.pointerId,point,pan ? null : event.target);
    const selectDrag=window.visualEditorReady && !jsonDraft && el("select-mode").getAttribute("aria-pressed")==="true";
    if (!pan && node && !el("edit-mode").disabled && (el("edit-mode").checked || selectDrag)) {
      const id=node.dataset.nodeId || node.dataset.nodeLabelId;
      drag.id=id;
      drag.bounds=current.layout.nodes[id].bounds;
      drag.locked=Object.hasOwn(locked,id);
    }
  });
  canvas.addEventListener("pointermove",event=>{
    const point=pointFor(event);
    if (touches.has(event.pointerId)) touches.set(event.pointerId,point);
    if (pinch) {
      const [a,b]=touches.values();
      if (a && b) camera.anchor(midpoint(a,b),pinch.anchor,pinch.scale*distance(a,b)/pinch.distance);
      return;
    }
    if (!drag || drag.pointer!==event.pointerId) return;
    if (!drag.moved && distance(point,drag.point)<4) return;
    if (!canvas.hasPointerCapture(event.pointerId)) canvas.setPointerCapture(event.pointerId);
    if (!drag.moved) {
      if (drag.id && !drag.locked) {
        drag.ghost=document.createElementNS(ns,"rect");
        drag.ghost.classList.add("node-ghost");
        drag.ghost.setAttribute("width",drag.bounds.width);
        drag.ghost.setAttribute("height",drag.bounds.height);
        drawing.firstElementChild.append(drag.ghost);
        drag.ghosts=[];
        if (selectedStates.has(drag.id)) for (const id of selectedStates) {
          if (id===drag.id) continue;
          const bounds=current.layout.nodes[id].bounds;
          const element=document.createElementNS(ns,"rect");element.classList.add("node-ghost");
          for (const [key,value] of Object.entries(bounds)) element.setAttribute(key,value);
          drawing.firstElementChild.append(element);drag.ghosts.push({element,bounds});
        }
      }
    }
    drag.moved=true;
    canvas.classList.add("dragging");
    if (drag.id) {
      const end=camera.toModel(point);
      drag.next={x:drag.bounds.x+end.x-drag.start.x,y:drag.bounds.y+end.y-drag.start.y};
      if (window.visualEditorReady) drag.next=snapPosition(drag.id,drag.next);
      camera.invalidate();
    } else {
      camera.move({x:drag.center.x-(point.x-drag.point.x)/camera.scale,
        y:drag.center.y-(point.y-drag.point.y)/camera.scale});
    }
  });
  function endPointer(event,commit) {
    touches.delete(event.pointerId);
    if (pinch) {
      if (touches.size===1) {
        pinch=null;
        const [[pointer,point]]=touches.entries();
        drag=panDrag(pointer,point,null);
      } else if (!touches.size) {
        pinch=null;
        clearDrag();
      } else {
        const [a,b]=touches.values();
        pinch={distance:Math.max(1,distance(a,b)),anchor:camera.toModel(midpoint(a,b)),scale:camera.scale};
      }
      return;
    }
    if (!drag || drag.pointer!==event.pointerId) return;
    const ended=drag;
    clearDrag();
    if (!commit) return;
    if (ended.id && ended.next) {
      if (ended.locked) el("edit-status").textContent=tr("此節點已鎖定。");
      else {
        const group=selectedStates.has(ended.id) ? [...selectedStates] : [ended.id];
        const dx=ended.next.x-ended.bounds.x,dy=ended.next.y-ended.bounds.y;
        const moves=Object.fromEntries(group.map(id=>{
          const bounds=current.layout.nodes[id].bounds;
          return [id,{x:bounds.x+dx,y:bounds.y+dy}];
        }));
        if (!selectedStates.has(ended.id)) selectItem(ended.id,"vertices");
        changeScene("edit",{moves,locked});
      }
    } else if (!ended.moved && ended.target) inspect(ended.target,event.shiftKey);
  }
  canvas.addEventListener("pointerup",event=>endPointer(event,true));
  canvas.addEventListener("pointercancel",event=>endPointer(event,false));
  canvas.addEventListener("lostpointercapture",event=>{
    if (touches.has(event.pointerId) || drag?.pointer===event.pointerId) endPointer(event,false);
  });
  canvas.addEventListener("keydown",event=>{
    if (event.key==="Enter" && event.target!==canvas) {
      event.preventDefault();
      inspect(event.target,event.shiftKey);
      return;
    }
    if (event.target!==canvas || !displayed) return;
    const steps={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    const step=steps[event.key];
    if (step) {
      event.preventDefault();
      camera.move({x:camera.center.x+step[0]*48/camera.scale,
        y:camera.center.y+step[1]*48/camera.scale});
    }
  });

  const map=el("mini-svg");
  let miniDrag=null;
  function mapPoint(event) {
    const matrix=map.getScreenCTM();
    return matrix && new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse());
  }
  map.addEventListener("pointerdown",event=>{
    if (!displayed || event.button!==0) return;
    const point=mapPoint(event);
    if (!point) return;
    const hold=event.target.id==="mini-window";
    miniDrag={id:event.pointerId,x:hold ? point.x-camera.center.x : 0,y:hold ? point.y-camera.center.y : 0,
      screen:{x:event.clientX,y:event.clientY},moved:false};
    map.setPointerCapture(event.pointerId);
    if (!hold) camera.move({x:point.x,y:point.y});
  });
  map.addEventListener("pointermove",event=>{
    if (miniDrag?.id!==event.pointerId) return;
    miniDrag.moved ||= Math.hypot(event.clientX-miniDrag.screen.x,event.clientY-miniDrag.screen.y)>3;
    const point=mapPoint(event);
    if (point) camera.move({x:point.x-miniDrag.x,y:point.y-miniDrag.y});
  });
  map.addEventListener("pointerup",event=>{
    if (miniDrag?.id!==event.pointerId) return;
    const point=mapPoint(event);
    if (!miniDrag.moved && point) camera.move({x:point.x,y:point.y});
    miniDrag=null;
  });
  map.addEventListener("lostpointercapture",()=>{ miniDrag=null; });

  const splitter=el("panel-splitter");
  const workspace=splitter.parentElement;
  function panelWidth(value) {
    const width=Math.round(Math.min(580,workspace.clientWidth-360,Math.max(260,value)));
    workspace.style.setProperty("--split-width",width+"px");
    splitter.setAttribute("aria-valuenow",width);
  }
  splitter.addEventListener("pointerdown",event=>{
    if (event.button===0) splitter.setPointerCapture(event.pointerId);
  });
  splitter.addEventListener("pointermove",event=>{
    if (splitter.hasPointerCapture(event.pointerId))
      panelWidth(event.clientX-el("input-panel").getBoundingClientRect().left);
  });
  splitter.addEventListener("keydown",event=>{
    if (!["ArrowLeft","ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    panelWidth(el("input-panel").clientWidth+(event.key==="ArrowLeft" ? -24 : 24));
  });
}
