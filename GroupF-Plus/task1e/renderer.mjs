import {validatePath} from './svg-path.mjs';
import {geometryDiagnostics} from './geometry.mjs';
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
const num=n=>typeof n==='number'&&Number.isFinite(n);
const need=(o,keys,what)=>{if(!o||!keys.every(k=>num(o[k])))throw Error(`Layout: missing/invalid ${what}`);return o;};
const attr=(key,value)=>` ${key}="${esc(value)}"`;
const text=(x,y,s,anchor='middle',size=14,extra='')=>`<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${size}" dominant-baseline="middle"${extra}>${esc(s)}</text>`;
const rect=(g,rx=0)=>`<rect x="${g.x}" y="${g.y}" width="${g.width}" height="${g.height}" rx="${rx}"/>`;
const circle=(x,y,r,fill='white')=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const line=(x1,y1,x2,y2,extra='')=>`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${extra}/>`;
const path=(d,extra='')=>`<path d="${esc(d)}" ${extra}/>`;
const kinds=new Set(['simple','composite','submachine','final','initial','choice','junction','shallowH','deepH','fork','join','entryP','exitP','terminate']);
const textWidth=(s,ascii=7,wide=14)=>Array.from(s??'').reduce((w,c)=>w+(/[\u0000-\u007f]/.test(c)?ascii:wide),0);
const markerSequenceKey=Symbol.for('pretty-state-machine-diagrams.markerSequence');
function nextMarkerId(){const sequence=globalThis[markerSequenceKey]??0;globalThis[markerSequenceKey]=sequence+1;return `arrow-${sequence.toString(36)}`;}
export function formatLabel(l={}){if(!l||typeof l!=='object'||Array.isArray(l))throw Error('Model: invalid transition label');for(const k of ['trigger','guard','effect'])if(Object.hasOwn(l,k)&&typeof l[k]!=='string')throw Error(`Model: invalid ${k}`);if(l.guard&&/^\[.*\]$/.test(l.guard))throw Error('Model: guard must be raw text, without brackets');if(l.effect&&/^\//.test(l.effect))throw Error('Model: effect must be raw text, without slash');return [l.trigger,l.guard?`[${l.guard}]`:'',l.effect?`/ ${l.effect}`:''].filter(Boolean).join(' ');}
function checkBox(g,what){need(g,['x','y','width','height'],what);if(g.width<=0||g.height<=0)throw Error(`Layout: nonpositive size ${what}`);return g;}
function index(items,kind){if(!Array.isArray(items))throw Error(`Model: ${kind} must be array`);const map=new Map();for(const item of items){if(!item||typeof item.id!=='string'||!item.id||map.has(item.id))throw Error(`Model: invalid/duplicate ${kind} ID`);map.set(item.id,item);}return map;}
export function render(model,layout,options={}){
  if(!model||!layout)throw Error('Model and layout required');need(layout,['width','height'],'canvas');if(layout.width<=0||layout.height<=0)throw Error('Layout: invalid canvas');
  if(options?.markerId!==undefined&&(typeof options.markerId!=='string'||!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(options.markerId)))throw Error('Model: invalid markerId');
  const markerId=options?.markerId??nextMarkerId();
  const vs=index(model.vertices,'vertex'),rs=index(model.regions??[],'region'),ts=index(model.transitions,'transition');
  const all=[...vs.keys(),...rs.keys(),...ts.keys()];if(new Set(all).size!==all.length)throw Error('Model: IDs must be globally unique');
  const layers={background:[],edges:[],symbols:[],labels:[]};const diagnostics=[];
  const geo=id=>checkBox(layout.vertices?.[id],`vertex ${id}`);
  const depths=new Map();function depth(v,trail=new Set()){if(depths.has(v.id))return depths.get(v.id);if(trail.has(v.id))throw Error('Model: containment cycle');trail.add(v.id);let d=0;if(v.region){const r=rs.get(v.region);if(!r)throw Error(`Model: unknown parent region ${v.region}`);if(r.parent){const p=vs.get(r.parent);if(!p||p.kind!=='composite')throw Error(`Model: invalid composite parent ${r.parent}`);d=depth(p,trail)+1;}}depths.set(v.id,d);return d;}
  for(const v of vs.values()){if(!kinds.has(v.kind))throw Error(`Model: unknown vertex kind ${v.kind}`);if(v.name!==undefined&&typeof v.name!=='string')throw Error(`Model: invalid name ${v.id}`);depth(v);geo(v.id);}
  for(const r of rs.values()){if(r.parent&&vs.get(r.parent)?.kind!=='composite')throw Error(`Model: invalid region parent ${r.id}`);if(r.name!==undefined&&typeof r.name!=='string')throw Error(`Model: invalid region name ${r.id}`);if(r.parent)checkBox(layout.regions?.[r.id],`region ${r.id}`);}
  const ordered=[...vs.values()].sort((a,b)=>depths.get(a.id)-depths.get(b.id));
  function drawRegion(r){if(!r.parent)return;const g=layout.regions[r.id],s=g.separator;if(!s){if(r.name)diagnostics.push(`OPEN O06: no separator supplied for named region ${r.id}; name not rendered`);return;}
    need(s,['x1','y1','x2','y2'],`separator ${r.id}`);const dx=s.x2-s.x1,dy=s.y2-s.y1,L=Math.hypot(dx,dy);if(!L)throw Error('Layout: zero-length separator');const dash='stroke-dasharray="6 5"';
    if(!r.name){layers.background.push(line(s.x1,s.y1,s.x2,s.y2,dash));return;}
    need(s,['gapStart','gapEnd','labelX','labelY'],`region name gap ${r.id}`);
    if(s.gapStart<0||s.gapEnd>L||s.gapStart>=s.gapEnd)throw Error(`Layout: invalid region name gap ${r.id}`);

    // 將標籤預估範圍投影到分隔線，只擴大原有留白，保留上游提供的錨點及端點。
    const unitX = dx / L;
    const unitY = dy / L;
    const titleCenter = (s.labelX - s.x1) * unitX + (s.labelY - s.y1) * unitY;
    // 上游可提供同一字型量測的包圍盒。未提供時沿用估算值。
    const bounds = s.labelBounds === undefined ? options?.regionLabelBounds?.get(r.id) : s.labelBounds;
    if (bounds !== undefined) checkBox(bounds,`region label bounds ${r.id}`);
    const padding = s.labelPadding === undefined ? 6 : s.labelPadding;
    if (!num(padding) || padding < 0) throw Error(`Layout: invalid region label padding ${r.id}`);
    const labelWidth = bounds?.width ?? textWidth(r.name, 9, 15);
    const labelHeight = bounds?.height ?? 14;
    const labelCenter = bounds
      ? (bounds.x + labelWidth / 2 - s.x1) * unitX + (bounds.y + labelHeight / 2 - s.y1) * unitY
      : titleCenter;
    const halfGap = Math.abs(unitX) * labelWidth / 2 + Math.abs(unitY) * labelHeight / 2 + padding;
    const gapStart = Math.min(s.gapStart, labelCenter - halfGap);
    const gapEnd = Math.max(s.gapEnd, labelCenter + halfGap);
    if (s.gapEnd - s.gapStart < textWidth(r.name, 7, 14) + 12 || gapStart <= 0 || gapEnd >= L) {
      diagnostics.push(`Layout: region name may need more space: ${r.id}`);
    }

    if (gapStart > 0) layers.background.push(line(s.x1, s.y1, s.x1 + gapStart * unitX, s.y1 + gapStart * unitY, dash));
    if (gapEnd < L) layers.background.push(line(s.x1 + gapEnd * unitX, s.y1 + gapEnd * unitY, s.x2, s.y2, dash));
    layers.labels.push(text(s.labelX, s.labelY, r.name, 'middle', 14, attr('data-region-label', r.id)));
  }
  for(const v of ordered){const g=geo(v.id),cx=g.x+g.width/2,cy=g.y+g.height/2,r=Math.min(g.width,g.height)/2;let shape='';let dest=layers.symbols;
    if(['simple','composite','submachine'].includes(v.kind)){shape=rect(g,11);if(v.kind==='composite')dest=layers.background;const behavior=v.behaviors??[];if(!Array.isArray(behavior)||!behavior.every(s=>typeof s==='string'))throw Error(`Model: behavior display lines invalid ${v.id}`); const internal=v.internalTransitions??[];if(!Array.isArray(internal))throw Error(`Model: invalid internal transitions ${v.id}`);const internalLines=[];for(const item of internal){const labelText=formatLabel(item);if(!labelText)diagnostics.push(`Model: empty internal transition ignored on ${v.id}`);else internalLines.push(labelText);}const lines=[...behavior,...internalLines];
      let title=v.name??'';if(v.kind==='submachine'){if(typeof v.submachine!=='string'||!v.submachine)throw Error(`Model: confirmed submachine reference required ${v.id}`);title=title?`${title}: ${v.submachine}`:`: ${v.submachine}`;diagnostics.push('OPEN O15: submachine notation provisional');}
      const compartment=v.kind==='composite'||lines.length>0;if(title)layers.labels.push(text(cx,compartment?g.y+17:cy,title));if(compartment&&title)shape+=line(g.x,g.y+32,g.x+g.width,g.y+32);
      if(lines.length){const start=g.y+(title?46:15);lines.forEach((b,i)=>layers.labels.push(text(g.x+10,start+i*18,b,'start',13)));const end=start+lines.length*18-8;if(end>g.y+g.height)diagnostics.push(`Layout: behavior compartment too small ${v.id}`);if(v.kind==='composite')shape+=line(g.x,end+8,g.x+g.width,end+8);if(lines.some(b=>Array.from(b).reduce((w,c)=>w+(/[^\x00-\x7F]/.test(c)?13:7),0)>g.width-20))diagnostics.push(`Layout: behavior text may exceed width ${v.id}`);}
    }else if(v.kind==='initial'||v.kind==='junction')shape=circle(cx,cy,r,'black');
    else if(v.kind==='final')shape=circle(cx,cy,r)+circle(cx,cy,r*.62,'black');
    else if(v.kind==='choice')shape=path(`M ${cx} ${g.y} L ${g.x+g.width} ${cy} L ${cx} ${g.y+g.height} L ${g.x} ${cy} Z`);
    else if(v.kind==='shallowH'||v.kind==='deepH'){shape=circle(cx,cy,r);layers.labels.push(text(cx,cy,v.kind==='deepH'?'H*':'H','middle',13));}
    else if(v.kind==='fork'||v.kind==='join')shape=`<rect x="${g.x}" y="${g.y}" width="${g.width}" height="${g.height}" fill="black"/>`;
    else if(v.kind==='entryP'||v.kind==='exitP'){shape=circle(cx,cy,r);if(v.kind==='exitP')shape+=line(cx-r*.62,cy-r*.62,cx+r*.62,cy+r*.62)+line(cx-r*.62,cy+r*.62,cx+r*.62,cy-r*.62);}
    else if(v.kind==='terminate')shape=line(g.x,g.y,g.x+g.width,g.y+g.height)+line(g.x,g.y+g.height,g.x+g.width,g.y);
    if(!['simple','composite','submachine'].includes(v.kind)&&((Array.isArray(v.behaviors)&&v.behaviors.length)||(Array.isArray(v.internalTransitions)&&v.internalTransitions.length)))diagnostics.push(`Model: behaviors/internalTransitions ignored on non-state vertex ${v.id}`);
    if(!['simple','composite','submachine'].includes(v.kind)&&v.name) {const a=need(g.nameAnchor,['x','y'],`named pseudostate ${v.id}`);layers.labels.push(text(a.x,a.y,v.name));diagnostics.push('OPEN O15: pseudostate name positioning provisional');}
    dest.push(`<g data-vertex="${esc(v.id)}" data-kind="${esc(v.kind)}">${shape}</g>`);
    if(v.kind==='composite')for(const r of rs.values())if(r.parent===v.id)drawRegion(r);
  }
  for(const t of ts.values()){if(!vs.has(t.source)||!vs.has(t.target))throw Error(`Model: invalid endpoint ${t.id}`);const g=layout.transitions?.[t.id];if(!g||typeof g.path!=='string'||!/^\s*[Mm]\s*[-\d.]/.test(g.path)||!/^[MmLlHhVvCcSsQqTtAaZz\d.,+\-\sEe]+$/.test(g.path))throw Error(`Layout: invalid path ${t.id}`);try{validatePath(g.path);}catch(e){throw Error(`Layout: invalid path ${t.id}: ${e.message}`);}const l=formatLabel(t.label);layers.edges.push(`<g data-transition="${esc(t.id)}">${path(g.path,`fill="none" marker-end="url(#${esc(markerId)})"`)}</g>`);if(l){need(g,['labelX','labelY'],`label anchor ${t.id}`);layers.labels.push(text(g.labelX,g.labelY,l,'middle',13,attr('data-transition-label',t.id)));}}
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.width} ${layout.height}" role="img" aria-label="State machine diagram" style="background:white"><rect width="100%" height="100%" fill="white"/><defs><marker id="${esc(markerId)}" markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto" markerUnits="userSpaceOnUse"><path d="M1 1 L9 5 L1 9" fill="none" stroke="black" stroke-width="1.5"/></marker></defs><g stroke="black" stroke-width="1.5" fill="white" stroke-linejoin="round" font-family="Arial, sans-serif">${layers.background.join('')}${layers.edges.join('')}${layers.symbols.join('')}<g fill="black" stroke="none">${layers.labels.join('')}</g></g></svg>`;
  return {svg,diagnostics:[...new Set([...diagnostics,...geometryDiagnostics(model,layout)])]};
}
