// Provisional global-coordinate geometry diagnostics. Does not rearrange supplied layout.
const finite=n=>typeof n==='number'&&Number.isFinite(n);
const box=g=>g&&['x','y','width','height'].every(k=>finite(g[k]));
const inside=(a,b,tol=1.5)=>a.x>=b.x-tol&&a.y>=b.y-tol&&a.x+a.width<=b.x+b.width+tol&&a.y+a.height<=b.y+b.height+tol;
const overlap=(a,b)=>Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x)>1.5&&Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y)>1.5;
const nearEdge=(p,b)=>p.x>=b.x-1.5&&p.x<=b.x+b.width+1.5&&p.y>=b.y-1.5&&p.y<=b.y+b.height+1.5&&Math.min(Math.abs(p.x-b.x),Math.abs(p.x-b.x-b.width),Math.abs(p.y-b.y),Math.abs(p.y-b.y-b.height))<=1.5;
export function geometryDiagnostics(model,layout){
  const out=[],vs=layout.vertices??{},rs=layout.regions??{},canvas={x:0,y:0,width:layout.width,height:layout.height};
  const vertices=new Map(model.vertices.map(v=>[v.id,v]));
  for(const v of model.vertices){const g=vs[v.id];if(!box(g))continue;if(!inside(g,canvas,0))out.push(`Layout: vertex outside canvas ${v.id}`);
    const r=rs[v.region];if(box(r)&&!inside(g,r)&&!['entryP','exitP'].includes(v.kind))out.push(`Layout: vertex outside parent region ${v.id}`);
    if(v.boundaryOwner!==undefined){const parent=vertices.get(v.boundaryOwner);const p=vs[v.boundaryOwner];if(!['entryP','exitP'].includes(v.kind)||!['composite','submachine'].includes(parent?.kind)||!box(p))throw Error(`Model: invalid boundary owner ${v.id}`);if(!nearEdge({x:g.x+g.width/2,y:g.y+g.height/2},p))out.push(`Layout: boundary point not on owner boundary ${v.id}`);}
  }
  for(const r of model.regions??[]){const g=rs[r.id];if(!box(g))continue;if(!inside(g,canvas,0))out.push(`Layout: region outside canvas ${r.id}`);const p=vs[r.parent];if(box(p)&&!inside(g,p))out.push(`Layout: region outside composite ${r.id}`);}
  const regions=model.regions??[];for(let i=0;i<regions.length;i++)for(let j=i+1;j<regions.length;j++){const a=regions[i],b=regions[j];if(a.parent&&a.parent===b.parent&&box(rs[a.id])&&box(rs[b.id])&&overlap(rs[a.id],rs[b.id]))out.push(`Layout: sibling regions overlap ${a.id}, ${b.id}`);}
  for(const t of model.transitions){const g=layout.transitions?.[t.id];if(g&&finite(g.labelX)&&finite(g.labelY)&&(g.labelX<0||g.labelY<0||g.labelX>canvas.width||g.labelY>canvas.height))out.push(`Layout: transition label anchor outside canvas ${t.id}`);}
  return out;
}
