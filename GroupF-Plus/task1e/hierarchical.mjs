// Opt-in preview contract, NOT a definition of the teacher's PA semantics.
import {inspectPA} from './syntax.mjs';
import {formatLabel} from './renderer.mjs';
import {previewLayout} from './preview-layout.mjs';
const own=(o,k)=>Object.hasOwn(o??{},k);
const obj=x=>x&&typeof x==='object'&&!Array.isArray(x);
// 依明確選用的預覽規則建立階層模型。回傳 AST、模型及診斷，座標由呼叫端處理。
export function buildPreviewModel(source,metadata){
 const ast=inspectPA(source,{opaqueConditions:true}); if(!obj(metadata)||!obj(metadata.preview))throw Error('Model: explicit preview profile required; official PA semantics are not confirmed');
 const p=metadata.preview, model={vertices:[],regions:[],transitions:[]}, diagnostics=['PREVIEW ONLY: user-selected mapping profile, not approved PA semantics (O01–O15).'];
 let v=0,r=0,t=0; const byId=new Map();
 const fail=(a,msg)=>{throw Error(`Model: ${msg} at ${a.span[0]+1} (OPEN)`);};
 const add=(kind,region,props={})=>{const id=`v${++v}`,x={id,kind,...(region?{region}:{}),...props};model.vertices.push(x);byId.set(id,x);return id;};
 const region=(parent,name)=>{const id=`r${++r}`;model.regions.push({id,parent,...(name!==undefined?{name}:{})});return id;};
 const edge=(from,to,label={})=>{if(!from||!to)throw Error('Model: missing continuation endpoint');formatLabel(label);model.transitions.push({id:`t${++t}`,source:from,target:to,label});};
 function label(a){if(a.interactions.length!==1||(a.operator!=='.'&&!(a.operator==='strict'&&p.strict==='single-prefix')))fail(a,'strict/seq interaction semantics O11 not selected');const key=a.interactions[0];if(!own(metadata.interactions,key))fail(a,`missing interaction metadata ${key}`);const l=metadata.interactions[key];if(!obj(l))fail(a,`invalid interaction metadata ${key}`);formatLabel(l);return {...l};}
 function endpoint(spec,reg,a){if(!obj(spec)||!['simple','final','terminate'].includes(spec.kind))fail(a,'explicit endpoint kind simple/final/terminate required');if(own(spec,'name')&&typeof spec.name!=='string')fail(a,'invalid endpoint name');if(spec.kind!=='simple'&&own(spec,'name'))fail(a,'only ordinary endpoint may have a name in preview');return add(spec.kind,reg,own(spec,'name')?{name:spec.name}:{});}
 function groupName(a){if(a.names.length>1)fail(a,'multiple names have no confirmed binding O05');return a.names.length?JSON.parse(a.names[0]):undefined;}
 // Conservative structural completion predicate: only C or a path that demonstrably reaches C.
 function reachesC(a){if(a.kind==='literal')return a.value==='C';if(a.kind==='prefix'||a.kind==='behavior')return reachesC(a.next);if(a.kind==='group')return reachesC(a.child);if(a.kind==='chain')return a.operator==='>>'?a.children.every(reachesC):a.operator==='par'?a.children.every(reachesC):a.children.some(reachesC);if(a.kind==='pseudo')return a.children.some(reachesC);if(a.kind==='ref')return metadata.references?.[a.reference]?.completeToContinuation===true;return false;}
 function regionBody(a,parent,name){const reg=region(parent,name);const end= reachesC(a)?endpoint(p.regionCompletion,reg,a):null;const entry=emit(a,reg,end);if(entry===end)fail(a,'empty region body requires approved semantics');if(byId.get(entry)?.kind!=='initial')diagnostics.push('Preview: region has no explicit initial pseudostate; none was invented.');return reg;}
 function composite(body,reg,cont,name){if(p.hierarchy!=='composite')fail(body,'named group/par needs explicit hierarchy=composite profile O05/O09');const id=add('composite',reg,name===undefined?{}:{name});
  if(body.kind==='chain'&&body.operator==='par'){
   if(p.parallel!=='orthogonal')fail(body,'par needs explicit parallel=orthogonal profile O09');
   for(const [index,branch] of body.children.entries()){let a=branch,n;if(a.kind==='group'&&a.names.length){if(a.attributes?.length)fail(a,'parallel branch with both name and attributes has no confirmed binding O04/O05; separate region name and state attributes into nested groups');if(p.parallelNames!=='region')fail(a,'parallel branch name binding O05 requires parallelNames=region');n=groupName(a);a=a.child;}if(index===0&&n)diagnostics.push('OPEN O06: first named region uses a provisional dashed separator below the state header.');regionBody(a,id,n);}
  }else regionBody(body,id);
  if(reachesC(body)){if(p.compositeCompletion!=='unlabelled'||p.regionCompletion?.kind!=='final')fail(body,'composite completion requires explicit final region endpoint and unlabelled completion policy O09');if(!cont)fail(body,'missing external continuation');edge(id,cont);}
  return id;
 }
 function branches(a,from,reg,cont,guard){if(a.kind==='group'&&!a.names.length&&!a.attributes?.length)return branches(a.child,from,reg,cont,guard);
  if(a.kind==='chain'&&a.operator==='alt'&&!a.guards){for(const c of a.children)branches(c,from,reg,cont,guard);return;}
  if(a.kind!=='prefix')fail(a,'alternative/pseudostate branch must start with interaction prefix; no synthetic choice or silent transition');
  const l=label(a);if(guard!==undefined){if(l.guard!==undefined&&l.guard!==guard)fail(a,'guard metadata conflicts with alt guard');l.guard=guard;}
  if(byId.get(from).kind==='initial'&&(l.trigger||l.guard))fail(a,'UML initial outgoing transition cannot have trigger or guard');
  if(['choice','junction'].includes(byId.get(from).kind)&&l.trigger)fail(a,'choice/junction branch trigger not allowed in preview; use explicit guard/effect');
  edge(from,emit(a.next,reg,cont),l);
 }
 function emit(a,reg,cont){switch(a.kind){
  case 'literal': if(a.value==='C'){if(!cont)fail(a,'C requires explicit continuation');return cont;}if(a.value==='0'&&p.zero==='dead-end')return add('simple',reg);fail(a,`token ${a.value} requires confirmed semantics O01; no automatic final mapping`);break;
  case 'prefix':{const start=add('simple',reg);branches(a,start,reg,cont);return start;}
  case 'group':{if(a.attributes?.length){if(p.attributeBinding!=='entry-state')fail(a,'defer/invariant binding requires explicit entry-state profile O04');const id=emit({...a,attributes:[]},reg,cont),x=byId.get(id);if(id===cont||!['simple','composite','submachine'].includes(x.kind))fail(a,'attributes need a new ordinary state');for(const at of a.attributes){if(at.type==='defer')x.behaviors=[...(x.behaviors??[]),...at.values.map(e=>`${e} / defer`)];else x.behaviors=[...(x.behaviors??[]),`{${at.values[0]}}`];}return id;}if(!a.names.length)return emit(a.child,reg,cont);const name=groupName(a);if(p.namedGroup==='entry-state'&&!(a.child.kind==='chain'&&a.child.operator==='par')){const id=emit(a.child,reg,cont),x=byId.get(id);if(id===cont||!['simple','composite','submachine'].includes(x.kind)||own(x,'name'))fail(a,'name binding would rename continuation or overwrite name');x.name=name;return id;}if(!['entry-state','composite'].includes(p.namedGroup))fail(a,'named group needs explicit name binding O05');return composite(a.child,reg,cont,name);}
  case 'chain':{if(a.operator==='alt'){const start=add('simple',reg);if(a.guards){if(p.guardedAlt!=='ordered-pair'||a.children.length!==2||a.guards.length!==2)fail(a,'guarded alt requires explicit two-branch ordered-pair profile O08');a.children.forEach((c,i)=>branches(c,start,reg,cont,a.guards[i]));}else a.children.forEach(c=>branches(c,start,reg,cont));return start;}
    if(a.operator==='par')return composite(a,reg,cont);if(a.operator==='>>'){if(p.sequence!=='continuation')fail(a,'>> needs explicit continuation profile O09');if(a.children.slice(0,-1).some(c=>!reachesC(c)))fail(a,'non-completing sequence prefix has no confirmed continuation');let end=cont;for(const child of [...a.children].reverse())end=emit(child,reg,end);return end;}fail(a,'unknown chain');break;}
  case 'pseudo':{if(['entryP','exitP','fork','join'].includes(a.type))fail(a,`${a.type} requires explicit ownership/connectivity; use Model + Layout mode O10`);if(a.type==='initial'&&a.children.length!==1)fail(a,'initial requires one explicit outgoing branch in preview');const id=add(a.type,reg);for(const c of a.children)branches(c,id,reg,cont);return id;}
  case 'behavior':{if(p.behaviorBinding!=='entry-state')fail(a,'behavior binding requires explicit entry-state profile O03');const id=emit(a.next,reg,cont),x=byId.get(id),key=source.slice(...a.action.span);if(id===cont||!['simple','composite','submachine'].includes(x.kind))fail(a,'behavior target is not a new ordinary state');const val=metadata.behaviorText?.[key];if(typeof val!=='string'||!val.trim())fail(a,`missing explicit behavior display text for ${key}`);x.behaviors=[`${a.type} / ${val}`,...(x.behaviors??[])];return id;}
  case 'ref':{const ref=metadata.references?.[a.reference];if(!obj(ref)||ref.kind!=='submachine'||typeof ref.submachine!=='string'||!ref.submachine)fail(a,'reference requires explicit submachine classification O02');const id=add('submachine',reg,{submachine:ref.submachine,...(typeof ref.name==='string'?{name:ref.name}:{})});if(ref.completeToContinuation===true){if(!cont)fail(a,'reference completion needs continuation');edge(id,cont);}return id;}
  default: fail(a,`unsupported semantic mapping ${a.kind}`);
 }}
 const rootEnd=reachesC(ast)||p.rootContinuation?endpoint(p.rootContinuation,null,ast):null;
 const entry=emit(ast,null,rootEnd);if(entry===rootEnd)fail(ast,'bare continuation is not a standalone diagram');
 // Drop only unused explicit continuation, never a modeled vertex.
 if(rootEnd&&!model.transitions.some(e=>e.target===rootEnd)&&entry!==rootEnd){model.vertices=model.vertices.filter(x=>x.id!==rootEnd);diagnostics.push('Preview: supplied root continuation is unused.');}
 return {ast,model,diagnostics:[...new Set(diagnostics)]};
}

// 維持既有 UI 介面。上游座標優先，缺少座標時才執行本機預覽排版。
export function compilePA(source, metadata) {
  const data = buildPreviewModel(source, metadata);
  return {...data, layout: metadata.layout ?? previewLayout(data.model)};
}