"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");

async function settle(page) {
  await page.waitForFunction(()=>!document.querySelector("#generate").disabled,{},{timeout:65000});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
}
async function model(page) {return page.evaluate(()=>current.model);}
async function dragBy(page,locator,dx,dy) {
  await locator.scrollIntoViewIfNeeded();
  const b=await locator.boundingBox();
  await page.mouse.move(b.x+b.width/2,b.y+b.height/2);
  await page.mouse.down();
  await page.mouse.move(b.x+b.width/2+dx,b.y+b.height/2+dy,{steps:8});
  await page.mouse.up();
  await settle(page);
}
async function screenPoint(page,point) {
  return page.evaluate(point=>{const p=camera.toCanvas(point),b=canvas.getBoundingClientRect();return {x:p.x+b.left,y:p.y+b.top};},point);
}
async function doubleClickObject(page,id,edge=false) {
  await page.locator("#canvas").scrollIntoViewIfNeeded();
  const point=await page.evaluate(({id,edge})=>{
    const part=current.layout[edge?"edges":"nodes"][id];
    const b=part.labelBounds || part.bounds;
    return {x:b.x+b.width/2,y:b.y+b.height/2};
  },{id,edge});
  const p=await screenPoint(page,point);
  await page.mouse.dblclick(p.x,p.y);
}
async function advancedOperations(page,output) {
  await page.locator("#settings summary").click();
  for (const [key,value] of Object.entries({region_padding:100,node_spacing:150,layer_spacing:200}))
    await page.locator('[data-option="'+key+'"]').fill(String(value));
  const source={id:"visual-fixture",schemaVersion:"0.1.0-draft",regions:[{id:"root",vertices:
    ["a","b","c"].map(id=>({id,kind:"state",displayName:id.toUpperCase(),
      ...(id==="c"?{behaviors:{entry:["line1()\nline2()"]}}:{})})),
    transitions:[{id:"ab",sourceId:"a",targetId:"b",triggers:["go"]}]}]};
  await page.locator("#source").fill(JSON.stringify(source));
  await page.locator("#generate").click();
  await page.waitForFunction(()=>current?.model.id==="visual-fixture");await settle(page);
  const selectEdge=()=>page.locator('[data-edge-id="ab"]').first().press("Enter");
  await selectEdge();
  const original=await page.evaluate(()=>current.layout.edges.ab.points);
  const scale=await page.evaluate(()=>camera.scale);
  await dragBy(page,page.getByRole("button",{name:"Move segment 1",exact:true}),40*scale,0);
  await page.waitForFunction(points=>JSON.stringify(current.layout.edges.ab.points)!==JSON.stringify(points),original);
  assert.deepEqual(await model(page),source);
  const manual=await page.evaluate(()=>current.layout.edges.ab.points);
  const mid={x:manual[1].x,y:manual[1].y*.75+manual[2].y*.25};
  const addedWaypoint=await screenPoint(page,mid);
  await page.keyboard.down("Alt");await page.mouse.dblclick(addedWaypoint.x,addedWaypoint.y);await page.keyboard.up("Alt");
  await page.waitForFunction(n=>current.layout.edges.ab.points.length===n+1,manual.length);
  const inserted=await page.evaluate(()=>current.layout.edges.ab.points);
  await dragBy(page,page.getByRole("button",{name:"Waypoint 2",exact:true}),12*scale,0);
  await page.waitForFunction(points=>JSON.stringify(current.layout.edges.ab.points)!==JSON.stringify(points),inserted);
  const bent=await page.evaluate(()=>current.layout.edges.ab.points);
  assert(bent.slice(1).every((p,i)=>p.x===bent[i].x || p.y===bent[i].y));
  await page.locator("#undo").click();
  await page.waitForFunction(points=>JSON.stringify(current.layout.edges.ab.points)===JSON.stringify(points),inserted);
  await page.getByRole("button",{name:"Waypoint 2",exact:true}).dblclick();
  await page.waitForFunction(n=>current.layout.edges.ab.points.length===n,manual.length);
  await doubleClickObject(page,"c");
  await page.locator('#inline-editor input[name="displayName"]').fill("C renamed");
  await page.locator('#inline-editor input[name="displayName"]').press("Enter");await settle(page);
  assert.deepEqual((await model(page)).regions[0].vertices.find(v=>v.id==="c").behaviors.entry,["line1()\nline2()"],
    "renaming must not split an unchanged multiline behavior");
  assert.deepEqual(await page.evaluate(()=>current.layout.edges.ab.points),manual,"unrelated rename retains manual route");
  await selectEdge();
  const label=await page.evaluate(()=>current.layout.edges.ab.labelBounds);
  await dragBy(page,page.getByRole("button",{name:"Move transition label",exact:true}),0,60*scale);
  await page.waitForFunction(y=>current.layout.edges.ab.labelBounds.y!==y,label.y);
  const manualLabel=await page.evaluate(()=>current.layout.edges.ab.labelBounds);
  await page.locator("#auto-label").click();
  await page.waitForFunction(y=>current.layout.edges.ab.labelBounds.y!==y,manualLabel.y);
  assert.deepEqual(await page.evaluate(()=>current.layout.edges.ab.points),manual);
  await page.locator("#undo").click();
  await page.waitForFunction(y=>current.layout.edges.ab.labelBounds.y===y,manualLabel.y);
  const oldEndpoint=await page.evaluate(()=>current.model.regions[0].transitions[0].targetId);
  const handle=page.getByRole("button",{name:"Reconnect target",exact:true});
  await handle.scrollIntoViewIfNeeded();const b=await handle.boundingBox();
  const destination=await page.locator('[data-node-id="c"]').boundingBox();
  await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();
  await page.mouse.move(destination.x+destination.width/2,destination.y+destination.height/2,{steps:8});await page.mouse.up();
  await page.waitForFunction(()=>current.model.regions[0].transitions[0].targetId==="c");
  await page.locator("#undo").click();
  await page.waitForFunction(id=>current.model.regions[0].transitions[0].targetId===id,oldEndpoint);
  await page.locator("#redo").click();
  await page.waitForFunction(()=>current.model.regions[0].transitions[0].targetId==="c");
  const groupBefore=await page.evaluate(()=>current.layout.nodes);
  await page.locator('[data-node-id="a"]').press("Enter");
  await page.locator('[data-node-id="b"]').press("Shift+Enter");
  await page.locator("#snap-grid").check();
  await dragBy(page,page.locator('[data-node-id="a"]'),11*scale,8*scale);
  await page.waitForFunction(x=>current.layout.nodes.a.bounds.x!==x,groupBefore.a.bounds.x);
  const moved=await page.evaluate(()=>current.layout.nodes);
  assert.equal(moved.a.bounds.x-groupBefore.a.bounds.x,moved.b.bounds.x-groupBefore.b.bounds.x);
  assert.equal(moved.a.bounds.y-groupBefore.a.bounds.y,moved.b.bounds.y-groupBefore.b.bounds.y);
  assert.deepEqual(moved.c,groupBefore.c);
  await page.locator("#snap-grid").uncheck();
  await page.locator("#palette summary").click();
  await page.locator("#component-kind").selectOption("state");await page.locator("#add-component").click();
  await page.locator("#canvas").scrollIntoViewIfNeeded();
  const point=await screenPoint(page,{x:440,y:320});await page.mouse.click(point.x,point.y);
  await page.waitForFunction(()=>current.model.regions[0].vertices.length===4);
  const added=(await model(page)).regions[0].vertices.find(v=>!["a","b","c"].includes(v.id));
  assert(!Object.hasOwn(added,"displayName"));
  await page.locator('[data-node-id="'+added.id+'"]').press("Enter");
  await page.locator("#duplicate").click();
  await page.waitForFunction(()=>current.model.regions[0].vertices.length===5);
  const copy=(await model(page)).regions[0].vertices.find(v=>v.id!==added.id && !["a","b","c"].includes(v.id));
  await page.locator('[data-node-id="'+copy.id+'"]').press("Enter");
  await page.locator("#delete-selection").click();await page.locator("#confirm-delete").click();
  await page.waitForFunction(()=>current.model.regions[0].vertices.length===4);
  await page.locator("#undo").click();
  await page.waitForFunction(()=>current.model.regions[0].vertices.length===5);
  await fs.writeFile(path.join(output,"visual-edges.json"),JSON.stringify(await page.evaluate(()=>({model:current.model,layout:current.layout,quality:current.quality})),null,2));
  await page.locator("#fit").click();
  await page.screenshot({path:path.join(output,"visual-edges.png"),fullPage:true});
  await page.locator("#new-diagram").click();
  await page.waitForFunction(()=>current?.model.id==="diagram" && current.model.regions[0].vertices.length===0);
  await settle(page);
  await page.locator("#component-kind").selectOption("composite");await page.locator("#add-component").click();
  await page.locator("#canvas").scrollIntoViewIfNeeded();
  const center=await page.evaluate(()=>camera.center),p=await screenPoint(page,center);
  await page.mouse.click(p.x,p.y);
  await page.waitForFunction(()=>current.model.regions[0].vertices.length===1);
  const composite=(await model(page)).regions[0].vertices[0];
  await page.locator('[data-node-id="'+composite.id+'"]').press("Enter");
  await page.locator("#add-region").click();
  await page.waitForFunction(()=>current.model.regions[0].vertices[0].regions.length===2);
  await page.locator("#palette-region").selectOption(composite.regions[0].id);
  await page.locator("#region-properties").click();
  await page.locator('#inline-editor input[name="displayName"]').fill("Worker region");
  await page.locator('#inline-editor input[name="displayName"]').press("Enter");
  await page.waitForFunction(()=>current.model.regions[0].vertices[0].regions[0].displayName==="Worker region");
  await page.locator("#fit").click();
  await page.screenshot({path:path.join(output,"visual-palette.png"),fullPage:true});
}
async function visualChecks(browser,shell,output) {
  const page=await browser.newPage({viewport:{width:1500,height:1100},acceptDownloads:true});
  const errors=[];
  const scriptResponses=[];
  page.on("response",response=>{
    if (response.request().resourceType()==="script") scriptResponses.push({url:response.url(),status:response.status()});
  });
  page.on("pageerror",error=>errors.push(error.message));
  try {
    const shellResponse=await page.goto(shell+"?case=linear&lang=en");
    assert.equal(shellResponse.status(),200,"the editor shell must load");
    assert.deepEqual(scriptResponses.filter(response=>response.status!==200),[],"all editor scripts must load");
    assert(await page.evaluate(()=>window.visualEditorReady===true),"visual.js must initialize before editing");
    // Window load does not wait for the asynchronous examples request. Native
    // also generates its initial scene automatically; let that request finish.
    await page.waitForFunction(()=>Object.hasOwn(samples,"linear") && document.querySelector("#source").value.length>0 && !busy);
    await page.locator("#generate").click();
    await page.locator("#drawing svg").waitFor({timeout:65000});
    await settle(page);
    const before=await page.evaluate(()=>({model:current.model,layout:current.layout}));
    const first=before.model.regions[0].vertices.find(v=>v.kind==="state");
    const edge=before.model.regions[0].transitions.find(e=>e.sourceId===first.id);
    await page.screenshot({path:path.join(output,"visual-before.png"),fullPage:true});
    await doubleClickObject(page,first.id);
    await page.locator('#inline-editor input[name="displayName"]').fill("Ready Ω");
    await page.locator('#inline-editor textarea[name="do"]').fill("tick()");
    const saveBounds=await page.locator('#inline-editor button[type="submit"]').boundingBox();
    const canvasBounds=await page.locator("#canvas").boundingBox();
    assert(saveBounds.y>=canvasBounds.y && saveBounds.y+saveBounds.height<=canvasBounds.y+canvasBounds.height,
      "the save button must remain inside the canvas without scrolling hidden content");
    await page.screenshot({path:path.join(output,"visual-inline.png"),fullPage:true});
    await page.locator('#inline-editor input[name="displayName"]').press("Enter");
    await page.waitForFunction(id=>current?.model.regions[0].vertices.find(v=>v.id===id)?.displayName==="Ready Ω",first.id);
    assert.equal(JSON.parse(await page.locator("#source").inputValue()).regions[0].vertices.find(v=>v.id===first.id).displayName,"Ready Ω");
    assert.deepEqual((await model(page)).regions[0].vertices.find(v=>v.id===first.id).behaviors.do,["tick()"]);
    assert((await page.locator("#json-changes").textContent()).includes("/displayName"));
    assert(await page.locator("#inline-editor").isHidden());
    await page.locator("#undo").click();
    await page.waitForFunction(id=>current.model.regions[0].vertices.find(v=>v.id===id).displayName!=="Ready Ω",first.id);
    await page.locator("#redo").click();
    await page.waitForFunction(id=>current.model.regions[0].vertices.find(v=>v.id===id).displayName==="Ready Ω",first.id);
    await page.locator('[data-node-id="'+first.id+'"]').press("Enter");
    await page.getByRole("button",{name:"Resize s",exact:true}).waitFor();
    await page.evaluate(()=>{window.resizeHandle=document.querySelector('[data-side="s"]');});
    await page.locator("#zoom-in").click();await settle(page);
    assert(await page.evaluate(()=>window.resizeHandle.isConnected && window.resizeHandle===document.querySelector('[data-side="s"]')),
      "camera frames must preserve the identity of active controls");
    await page.locator("#zoom-out").click();await settle(page);
    const originalHeight=await page.evaluate(id=>current.layout.nodes[id].bounds.height,first.id);
    const handle=page.getByRole("button",{name:"Resize s",exact:true});
    await handle.scrollIntoViewIfNeeded();
    const b=await handle.boundingBox();
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2);
    await page.mouse.down();
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2+12,{steps:5});
    await page.mouse.up();
    await page.waitForFunction(({id,height})=>current.layout.nodes[id].bounds.height>height,{id:first.id,height:originalHeight});
    const resized=await page.evaluate(id=>current.layout.nodes[id].bounds.height,first.id);
    assert(resized>originalHeight);

    await doubleClickObject(page,edge.id,true);
    await page.locator('#inline-editor textarea[name="guard"]').fill("permitted");
    await page.locator('#inline-editor textarea[name="effect"]').fill("commit()");
    await page.locator("#inline-editor button[type=submit]").click();
    await page.waitForFunction(id=>current.model.regions[0].transitions.find(e=>e.id===id)?.guard==="permitted",edge.id);
    const editedEdge=(await model(page)).regions[0].transitions.find(e=>e.id===edge.id);
    assert.equal(editedEdge.effect,"commit()");
    assert(!editedEdge.sourceText);
    assert((await page.evaluate(id=>current.provenance[id].sourceText,edge.id)).length>0);

    await page.locator("#json-kind").selectOption("model");
    const json=JSON.parse(await page.locator("#source").inputValue());
    json.regions[0].vertices.find(v=>v.id===first.id).displayName="JSON Ready";
    await page.locator("#source").fill(JSON.stringify(json));
    await page.locator("#apply-json").click();
    await page.waitForFunction(id=>current.model.regions[0].vertices.find(v=>v.id===id)?.displayName==="JSON Ready",first.id);
    const stable=await model(page);
    await page.locator("#source").fill('{"broken":');
    await page.waitForTimeout(850);
    assert.deepEqual(await model(page),stable);
    await page.locator("#source").fill(JSON.stringify(stable));
    await page.locator("#apply-json").click();
    await settle(page);
    await page.waitForFunction(()=>!jsonDraft);
    await page.locator("#json-kind").selectOption("layout");
    const layout=JSON.parse(await page.locator("#source").inputValue());
    assert(layout.nodes[first.id].bounds.height===resized);
    const after=await page.evaluate(()=>({model:current.model,layout:current.layout}));
    await fs.writeFile(path.join(output,"visual-before.json"),JSON.stringify(before,null,2));
    await fs.writeFile(path.join(output,"visual-after.json"),JSON.stringify(after,null,2));
    await page.locator("#json-kind").selectOption("model");
    await page.screenshot({path:path.join(output,"visual-editor.png"),fullPage:true});
    for (const kind of ["svg","png"]) {
      await page.locator("#export").selectOption(kind);
      const [file]=await Promise.all([page.waitForEvent("download"),page.locator("#download").click()]);
      const bytes=await fs.readFile(await file.path());
      if (kind==="svg") assert.equal(bytes.toString(),await page.evaluate(()=>current.svg));
      else assert.equal(bytes.subarray(1,4).toString(),"PNG");
      await fs.writeFile(path.join(output,"visual-after."+kind),bytes);
    }

    await page.locator("#workspace summary").click();
    const [download]=await Promise.all([page.waitForEvent("download"),page.locator("#workspace-save").click()]);
    const workspace=await fs.readFile(await download.path());
    const saved=JSON.parse(workspace);
    assert.equal(saved.version,2);
    assert(saved.editorState.provenance[edge.id]);
    await page.reload();
    await page.waitForFunction(()=>Object.keys(samples).length>0 && !busy,{},{timeout:65000});
    await page.locator("#workspace summary").click();
    await page.locator("#workspace-file").setInputFiles({name:"saved.json",mimeType:"application/json",buffer:workspace});
    await page.waitForFunction(()=>current?.model.regions[0].vertices.some(v=>v.displayName==="JSON Ready"),{},{timeout:65000});
    assert.deepEqual(await model(page),after.model);
    assert.deepEqual(await page.evaluate(()=>current.layout),after.layout);
    const view=await page.evaluate(()=>({center:camera.center,scale:camera.scale}));
    assert.deepEqual(view,{center:saved.editorState.view.center,scale:saved.editorState.view.scale});
    await advancedOperations(page,output);
    assert.deepEqual(errors,[]);
  } catch(error) {
    await page.screenshot({path:path.join(output,"visual-failure.png"),fullPage:true});
    console.error("Visual scripts",scriptResponses);
    console.error("Visual state",await page.evaluate(()=>({errors:document.querySelector("#status")?.textContent,
      edit:document.querySelector("#edit-status")?.textContent,drag:typeof visualDrag==="undefined"?null:visualDrag,
      diagnostics:document.querySelector("#diagnostic-list")?.textContent,
      properties:document.querySelector("#inline-editor")?.outerHTML,ready:window.visualEditorReady,
      jsonStatus:document.querySelector("#json-status")?.textContent})),errors);
    throw error;
  } finally {
    await fs.writeFile(path.join(output,"visual-scripts.json"),JSON.stringify(scriptResponses,null,2));
    await page.close();
  }
}
module.exports={visualChecks};
