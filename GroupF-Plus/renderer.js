/* Static UML state-machine SVG renderer.
 * Input contract: docs/input-schema.json. Geometry is supplied by the upstream layout stage.
 * No execution semantics, graph flattening, or automatic layout is performed here.
 */
(function (root) {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const SVG_STYLE = `
    .uml-line{fill:none;stroke:#000;stroke-width:1.55;stroke-linecap:round;stroke-linejoin:round}
    .uml-thin{fill:none;stroke:#000;stroke-width:1.15}
    .uml-dashed{stroke-dasharray:6 4}
    .uml-state{fill:#fff;stroke:#000;stroke-width:1.55}
    .uml-composite-overlay{fill:none}
    .uml-text{font-family:Arial,Helvetica,sans-serif;fill:#000;font-size:13px}
    .uml-small{font-family:Arial,Helvetica,sans-serif;fill:#000;font-size:11px}
    .uml-name{font-family:Arial,Helvetica,sans-serif;fill:#000;font-size:13px}
    .uml-label{font-family:Arial,Helvetica,sans-serif;fill:#000;font-size:12px}
  `;

  function el(tag, attrs, parent, text) {
    const n = document.createElementNS(NS, tag);
    Object.entries(attrs || {}).forEach(([k,v]) => {
      if (v !== undefined && v !== null) n.setAttribute(k, String(v));
    });
    if (text !== undefined && text !== null) n.textContent = String(text);
    if (parent) parent.appendChild(n);
    return n;
  }
  function textLines(parent, x, y, lines, cls, anchor="start", lineHeight=15) {
    const t = el("text",{x,y,"text-anchor":anchor,class:cls||"uml-text"},parent);
    (Array.isArray(lines)?lines:String(lines??"").split("\n")).forEach((line,i)=>{
      el("tspan",{x,dy:i===0?0:lineHeight},t,line);
    });
    return t;
  }
  function pathFromPoints(points) {
    if (!Array.isArray(points) || points.length<2) throw new Error("Transition requires at least two route points.");
    return points.map((p,i)=>(i?"L":"M")+Number(p.x)+","+Number(p.y)).join(" ");
  }
  function addDefs(svg) {
    const defs=el("defs",{},svg);
    const marker=el("marker",{id:"uml-arrow",viewBox:"0 0 10 10",refX:9,refY:5,markerWidth:8,markerHeight:8,orient:"auto-start-reverse"},defs);
    el("path",{d:"M 0 1 L 9 5 L 0 9",fill:"none",stroke:"#000","stroke-width":1.2},marker);
  }
  function stateBox(s,parent,labels) {
    const x=s.x,y=s.y,w=s.width,h=s.height;
    const g=el("g",{"data-element-id":s.id||""},parent);
    const radius=s.kind==="submachine"?10:12;
    const usesLayoutRegions = s.regions?.some(region => Array.isArray(region.separatorSegments));
    const boxClass = usesLayoutRegions ? "uml-state uml-composite-overlay" : "uml-state";
    el("rect",{x,y,width:w,height:h,rx:radius,ry:radius,class:boxClass},g);
    if (s.kind==="submachine") {
      // UML submachine-state indicator: small icon in the upper-right corner.
      el("rect",{x:x+w-19,y:y+5,width:12,height:10,fill:"#fff",stroke:"#000","stroke-width":1},g);
      el("path",{d:`M ${x+w-17} ${y+13} l 8 -6`,class:"uml-thin"},g);
    }
    const hasRegions=Array.isArray(s.regions)&&s.regions.length>0;
    const compartments=Array.isArray(s.behaviors)&&s.behaviors.length>0;
    let titleY=y+19;
    if (s.name) {
      const anchor = s.nameAnchor ?? {x:x+w/2,y:titleY};
      textLines(g,anchor.x,anchor.y,s.name,"uml-name","middle");
    }
    if (s.invariant) textLines(g,x+10,titleY+(s.name?16:0),`{${s.invariant}}`,"uml-small","start");
    let contentTop=y+(s.name||s.invariant?31:12);
    if (compartments) {
      const rows=s.behaviors.map(b=>{
        const event=b.event||"";
        if (b.kind==="defer") return `${event} / defer`;
        if (b.kind==="invariant") return `{${b.expression||""}}`;
        return `${b.kind||"do"}${event?` / ${event}`:""}${b.expression?` / ${b.expression}`:""}`;
      });
      const lineH=15, blockH=rows.length*lineH+9;
      el("path",{d:`M ${x} ${contentTop} H ${x+w}`,class:"uml-thin"},g);
      textLines(g,x+10,contentTop+16,rows,"uml-small","start",lineH);
      contentTop+=blockH;
    }
    if (hasRegions) {
      const regions=s.regions;
      const regionAreaY=contentTop+2;
      const regionAreaH=Math.max(0,y+h-regionAreaY);
      const horizontal= s.regionDirection!=="vertical";
      const n=regions.length;
      regions.forEach((r,i)=>{
        const rx=horizontal?x+(w/n)*i:x;
        const ry=horizontal?regionAreaY:y+(h/n)*i;
        const rw=horizontal?w/n:w;
        const rh=horizontal?regionAreaH:h/n;
        if (usesLayoutRegions) {
          for (const segment of r.separatorSegments || []) {
            el("path",{d:pathFromPoints(segment),class:"uml-line uml-dashed"},g);
          }
          if (r.name && r.labelBounds) {
            const {x, y, width, height} = r.labelBounds;
            el("rect",{x,y,width,height,fill:"#fff"},g);
            textLines(g,x+width/2,y+height*.72,r.name,"uml-small","middle");
          } else if (r.name) {
            textLines(g,rx+9,ry+12,r.name,"uml-small","start");
          }
        } else {
          if (i > 0) {
            const separator = horizontal ? `M ${rx} ${regionAreaY} V ${y+h}` : `M ${x} ${ry} H ${x+w}`;
            el("path",{d:separator,class:"uml-line uml-dashed"},g);
          }
          if (r.name) {
            const ly = horizontal ? regionAreaY+12 : ry+13;
            if (i > 0 || !horizontal) {
              el("rect",{x:rx+5,y:ly-10,width:Math.min(r.name.length*6.2+9,rw-10),height:14,fill:"#fff"},g);
            }
            textLines(g,rx+9,ly,r.name,"uml-small","start");
          }
        }
        (r.transitions||[]).forEach(t=>drawTransition(t,g,labels));
        (r.states||[]).forEach(child=>drawState(child,g,labels));
        (r.pseudostates||[]).forEach(p=>drawPseudo(p,g));
      });
    }
    if(s.submachine) textLines(g,x+10,y+h-10,`«submachine» ${s.submachine}`,"uml-small","start");
    return g;
  }
  function drawState(s,parent,labels) {
    if(!Number.isFinite(s.x)||!Number.isFinite(s.y)||!Number.isFinite(s.width)||!Number.isFinite(s.height)) {
      throw new Error(`State ${s.id||"(unnamed)"} needs numeric x, y, width, and height.`);
    }
    if(s.kind==="pseudostate") return drawPseudo(s,parent);
    return stateBox(s,parent,labels);
  }
  function drawPseudo(p,parent) {
    const x=p.x,y=p.y,r=p.radius||9,kind=p.pseudoType||p.type;
    const g=el("g",{"data-element-id":p.id||""},parent);
    if(kind==="initial"){
      el("circle",{cx:x,cy:y,r,fill:"#000",stroke:"#000"},g);
    } else if(kind==="final"){
      el("circle",{cx:x,cy:y,r:r+3,fill:"#fff",stroke:"#000","stroke-width":1.5},g);
      el("circle",{cx:x,cy:y,r:r-1,fill:"#000",stroke:"#000"},g);
    } else if(kind==="terminate"){
      el("path",{d:`M ${x-r} ${y-r} L ${x+r} ${y+r} M ${x+r} ${y-r} L ${x-r} ${y+r}`,class:"uml-line","stroke-width":2.3},g);
    } else if(kind==="junction"){
      el("circle",{cx:x,cy:y,r,fill:"#000",stroke:"#000"},g);
    } else if(kind==="choice"){
      el("path",{d:`M ${x} ${y-r-3} L ${x+r+3} ${y} L ${x} ${y+r+3} L ${x-r-3} ${y} Z`,fill:"#fff",stroke:"#000","stroke-width":1.5},g);
    } else if(kind==="shallowHistory"||kind==="deepHistory"){
      el("circle",{cx:x,cy:y,r:r+4,fill:"#fff",stroke:"#000","stroke-width":1.5},g);
      textLines(g,x,y+4,kind==="deepHistory"?"H*":"H","uml-text","middle");
    } else if(kind==="fork"||kind==="join"){
      const horizontal=p.orientation!=="vertical";
      const w=p.width||52,h=p.height||7;
      el("rect",{x:x-w/2,y:y-h/2,width:w,height:h,fill:"#000",stroke:"#000"},g);
      (p.legs||[]).forEach(pt=>el("path",{d:`M ${pt.x} ${pt.y} L ${pt.x2??x} ${pt.y2??y}`,class:"uml-line"},g));
    } else if(kind==="entryPoint"||kind==="exitPoint"){
      el("circle",{cx:x,cy:y,r:r+2,fill:"#fff",stroke:"#000","stroke-width":1.5},g);
      if(kind==="exitPoint") el("path",{d:`M ${x-r/1.4} ${y-r/1.4} L ${x+r/1.4} ${y+r/1.4} M ${x+r/1.4} ${y-r/1.4} L ${x-r/1.4} ${y+r/1.4}`,class:"uml-thin"},g);
    } else {
      throw new Error(`Unsupported pseudostate type: ${kind}`);
    }
    if(p.name) textLines(g,x+(p.labelDx??12),y+(p.labelDy??-12),p.name,"uml-small","start");
    return g;
  }
  function routeMidpoint(points) {
    const lengths=points.slice(1).map((point,index)=>
      Math.hypot(point.x-points[index].x,point.y-points[index].y));
    let remaining=lengths.reduce((total,length)=>total+length,0)/2;
    for(let i=0;i<lengths.length;i++){
      const length=lengths[i];
      if(length>0&&remaining<=length){
        const ratio=remaining/length;
        const a=points[i],b=points[i+1];
        return {x:Number(a.x)+(b.x-a.x)*ratio,y:Number(a.y)+(b.y-a.y)*ratio};
      }
      remaining-=length;
    }
    return points[0];
  }
  function drawTransition(t,parent,labels) {
    const g=el("g",{"data-transition-id":t.id||""},parent);
    const d=t.path?pathFromPoints(t.path):null;
    if(!d) throw new Error(`Transition ${t.id||"(unnamed)"} needs a path with at least two points.`);
    el("path",{d,class:"uml-line","marker-end":t.arrow===false?null:"url(#uml-arrow)"},g);
    const labelParts=[];
    if(t.trigger) labelParts.push(t.trigger);
    if(t.guard) labelParts.push(`[${t.guard}]`);
    if(t.effect) labelParts.push(`/ ${t.effect}`);
    const label=t.label||(labelParts.join(" "));
    if(label){
      const mid=routeMidpoint(t.path);
      const lx=t.labelX??mid.x;
      const ly=t.labelY??(mid.y-9);
      const lines=label.split("\n");
      const approxW=Math.max(24,...lines.map(line=>line.length*6.4+10));
      const labelGroup=el("g",{"data-transition-label":t.id||""},labels);
      el("rect",{x:lx-approxW/2,y:ly-12,width:approxW,height:17+(lines.length-1)*15,fill:"#fff",stroke:"none"},labelGroup);
      textLines(labelGroup,lx,ly,lines,"uml-label","middle");
    }
    return g;
  }
  function validate(model) {
    const issues=[];
    if(!model||typeof model!=="object") return ["Input must be a JSON object."];
    if(model.schemaVersion!=="1.0") issues.push('schemaVersion should be "1.0".');
    if(!Array.isArray(model.states)) issues.push("Top-level states must be an array.");
    if(!Array.isArray(model.transitions)) issues.push("Top-level transitions must be an array.");
    const validPseudo=["initial","final","terminate","choice","junction","shallowHistory","deepHistory","fork","join","entryPoint","exitPoint"];
    const visit=(states,path="states")=>(states||[]).forEach((s,i)=>{
      const p=`${path}[${i}]`;
      if(!s.kind) issues.push(`${p}: missing kind.`);
      if(s.kind!=="pseudostate" && (!Number.isFinite(s.x)||!Number.isFinite(s.y)||!Number.isFinite(s.width)||!Number.isFinite(s.height))) issues.push(`${p}: missing numeric geometry.`);
      if(s.kind==="pseudostate" && !["initial","final","terminate","choice","junction","shallowHistory","deepHistory","fork","join","entryPoint","exitPoint"].includes(s.pseudoType||s.type)) issues.push(`${p}: unsupported pseudostate type.`);
      (s.regions||[]).forEach((r,j)=>{
        if(!Array.isArray(r.states)) issues.push(`${p}.regions[${j}].states must be an array.`);
        visit(r.states,`${p}.regions[${j}].states`);
        (r.pseudostates||[]).forEach((ps,k)=>{
          if(!Number.isFinite(ps.x)||!Number.isFinite(ps.y))issues.push(`${p}.regions[${j}].pseudostates[${k}] needs x and y.`);
          if(!validPseudo.includes(ps.pseudoType||ps.type))issues.push(`${p}.regions[${j}].pseudostates[${k}] has unsupported pseudostate type.`);
        });
        (r.transitions||[]).forEach((t,k)=>{if(!Array.isArray(t.path)||t.path.length<2)issues.push(`${p}.regions[${j}].transitions[${k}] needs a path.`)});
      });
    });
    visit(model.states);
    (model.pseudostates||[]).forEach(p=>{
      if(!Number.isFinite(p.x)||!Number.isFinite(p.y))issues.push(`Pseudostate ${p.id||""} needs x and y.`);
      if(!validPseudo.includes(p.pseudoType||p.type))issues.push(`Pseudostate ${p.id||""}: unsupported pseudostate type.`);
    });
    (model.transitions||[]).forEach((t,i)=>{if(!Array.isArray(t.path)||t.path.length<2)issues.push(`transitions[${i}] needs a path with at least two points.`)});
    return issues;
  }
  function render(model,host) {
    const issues=validate(model);
    if(issues.length) throw new Error(issues.join("\n"));
    const width=model.width||1200,height=model.height||800;
    const svg=el("svg",{xmlns:NS,viewBox:`0 0 ${width} ${height}`,width,height,role:"img","aria-label":model.title||"UML State Machine Diagram"},null);
    addDefs(svg);
    el("style",{},svg,SVG_STYLE);
    el("rect",{x:0,y:0,width,height,fill:"#fff"},svg);
    const labels=el("g",{"data-layer":"transition-labels"},null);
    (model.transitions||[]).forEach(t=>drawTransition(t,svg,labels));
    (model.states||[]).forEach(s=>drawState(s,svg,labels));
    (model.pseudostates||[]).forEach(p=>drawPseudo(p,svg));
    svg.appendChild(labels);
    host.replaceChildren(svg);
    return {svg,width,height,states:(model.states||[]).length,transitions:(model.transitions||[]).length};
  }
  root.SMDRenderer={render,validate};
})(window);
