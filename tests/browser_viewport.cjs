"use strict";

const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const {waitForExample}=require("./browser_ready.cjs");

async function geometry(page) {
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  return page.evaluate(()=>{
    const surface=document.querySelector("#canvas");
    const svg=document.querySelector("#drawing svg");
    const bounds=surface.getBoundingClientRect();
    const boxes=[...svg.querySelectorAll(":scope > g")].map(group=>group.getBoundingClientRect())
      .filter(box=>box.width>0 || box.height>0);
    const x=Math.min(...boxes.map(box=>box.left)), y=Math.min(...boxes.map(box=>box.top));
    const right=Math.max(...boxes.map(box=>box.right)), bottom=Math.max(...boxes.map(box=>box.bottom));
    const canvasBox={x:bounds.left+surface.clientLeft,y:bounds.top+surface.clientTop,
      width:surface.clientWidth,height:surface.clientHeight};
    const left=Math.max(x,canvasBox.x), top=Math.max(y,canvasBox.y);
    const intersection=Math.max(0,Math.min(right,canvasBox.x+canvasBox.width)-left)*
      Math.max(0,Math.min(bottom,canvasBox.y+canvasBox.height)-top);
    return {svg:{x,y,width:right-x,height:bottom-y},canvas:canvasBox,intersection,
      scale:camera.scale,fit:camera.fitScale,center:camera.center,origin:camera.origin};
  });
}

function fitted(frame) {
  const {svg,canvas}=frame;
  assert(svg.width>0 && svg.height>0,JSON.stringify(frame));
  assert(frame.intersection>=svg.width*svg.height*.997,JSON.stringify(frame));
  assert(Math.abs(svg.x+svg.width/2-canvas.x-canvas.width/2)<12,JSON.stringify(frame));
  assert(Math.abs(svg.y+svg.height/2-canvas.y-canvas.height/2)<12,JSON.stringify(frame));
}

async function viewportChecks(browser,shell,output) {
  const page=await browser.newPage({viewport:{width:1440,height:1020}});
  try {
    await page.goto(shell+"?case=linear&lang=en");
    await waitForExample(page);
    await page.locator("#generate").click();
    await page.locator("#drawing svg").waitFor({timeout:65000});
    const first=await geometry(page);
    fitted(first);
    await page.locator("#canvas").screenshot({path:path.join(output,"canvas-fit.png")});
    assert.equal(await page.locator("[data-canvas-background]").evaluate(node=>getComputedStyle(node).display),"none");

    await page.locator("#canvas").evaluate(surface=>{
      const {x,y,width,height}=surface.getBoundingClientRect();
      for (let i=0;i<100;i++) surface.dispatchEvent(new WheelEvent("wheel",{
        clientX:x+width/2,clientY:y+height/2,ctrlKey:true,deltaMode:i%3,deltaY:120,cancelable:true}));
    });
    const small=await geometry(page);
    assert(small.scale>=small.fit*.5-1e-6 && small.intersection>0,JSON.stringify(small));
    assert(small.scale<first.scale);
    await page.locator("#canvas").screenshot({path:path.join(output,"canvas-zoom-limit.png")});
    await page.locator("#find-diagram").click();
    fitted(await geometry(page));

    const checkZoom=await page.locator("#canvas").evaluate(surface=>{
      const bounds=surface.getBoundingClientRect();
      const point=new DOMPoint(Math.round(bounds.left+bounds.width*.56),Math.round(bounds.top+bounds.height*.48));
      const before=camera.toModel(camera.screenToCanvas(point.x,point.y));
      const ordinary=new WheelEvent("wheel",{deltaY:150,cancelable:true});
      surface.dispatchEvent(ordinary);
      const scale=camera.scale;
      surface.dispatchEvent(new WheelEvent("wheel",{ctrlKey:true,deltaY:-75,cancelable:true,clientX:point.x,clientY:point.y}));
      const anchored=camera.toModel(camera.screenToCanvas(point.x,point.y));
      return {ordinary:ordinary.defaultPrevented,factor:camera.scale/scale,drift:Math.hypot(before.x-anchored.x,before.y-anchored.y)};
    });
    assert.equal(checkZoom.ordinary,false);
    assert(checkZoom.factor>1 && checkZoom.drift<.001,JSON.stringify(checkZoom));

    await page.locator("#canvas").scrollIntoViewIfNeeded();
    const wheelBox=await page.locator("#canvas").boundingBox();
    await page.mouse.move(wheelBox.x+wheelBox.width*.43,Math.max(150,wheelBox.y+wheelBox.height*.44));
    const scroll=await page.evaluate(()=>scrollY);
    await page.mouse.wheel(0,scroll>8 ? -120 : 120);
    await page.waitForFunction(start=>Math.abs(scrollY-start)>1,scroll);
    await page.locator("#canvas").scrollIntoViewIfNeeded();
    const panMeasures=[];
    for (const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const box=await page.locator("#canvas").boundingBox();
      const x=box.x+box.width/2, y=box.y+box.height/2;
      for (let i=0;i<5;i++) {
        await page.mouse.move(x,y);
        await page.mouse.down({button:"middle"});
        await page.mouse.move(x+dx*box.width*.46,y+dy*box.height*.46,{steps:3});
        await page.mouse.up({button:"middle"});
      }
      const moved=await geometry(page);
      assert(moved.intersection>0,JSON.stringify({dx,dy,moved}));
      panMeasures.push({dx,dy,...moved});
      await page.locator("#find-diagram").click();
      await page.locator("#canvas").scrollIntoViewIfNeeded();
    }
    const held=await geometry(page);
    const canvas=page.locator("#canvas");
    await canvas.focus();
    await page.keyboard.down("Space");
    const panBox=await canvas.boundingBox();
    await page.mouse.move(panBox.x+panBox.width*.5,panBox.y+panBox.height*.5);
    await page.mouse.down();
    await page.mouse.move(panBox.x+panBox.width*.56,panBox.y+panBox.height*.5,{steps:4});
    await page.mouse.up();
    await page.keyboard.up("Space");
    assert(Math.abs((await geometry(page)).center.x-held.center.x)>5);
    await page.locator("#find-diagram").click();
    await page.locator("#minimap-toggle").click();
    const before=await geometry(page);
    const box=await page.locator("#mini-svg").boundingBox();
    await page.mouse.move(box.x+box.width*.4,box.y+box.height*.5);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width*.68,box.y+box.height*.53,{steps:6});
    await page.mouse.up();
    const after=await geometry(page);
    assert(Math.abs(after.center.x-before.center.x)>10,JSON.stringify({before,after}));
    await page.locator("#find-diagram").click();
    fitted(await geometry(page));

    await page.locator("#hierarchy summary").first().click();
    const name=await page.evaluate(()=>current.model.regions[0].vertices.find(v=>v.displayName).displayName);
    await page.locator("#search").fill(name);
    await page.locator("#tree button").first().click();
    const located=await page.evaluate(()=>({focused:focused.item.displayName,point:camera.center,
      node:current.layout.nodes[focused.id].bounds}));
    assert.equal(located.focused,name);
    assert(Math.abs(located.point.x-located.node.x-located.node.width/2)<15);

    await page.locator("#fit").click();
    await page.setViewportSize({width:920,height:730});
    fitted(await geometry(page));
    await page.locator("#fullscreen").click();
    await page.waitForFunction(()=>document.querySelector("#fullscreen").getAttribute("aria-pressed")==="true");
    fitted(await geometry(page));
    await page.locator("#fullscreen").click();
    await page.waitForFunction(()=>document.querySelector("#fullscreen").getAttribute("aria-pressed")==="false");
    await page.locator("#input-toggle").click();
    assert(await page.locator("#input-panel").isHidden());
    fitted(await geometry(page));
    await page.locator("#input-toggle").click();
    const input=page.locator("#input-panel");
    const widthBefore=(await input.boundingBox()).width;
    await page.locator("#panel-splitter").press("ArrowRight");
    assert((await input.boundingBox()).width>widthBefore);
    await page.locator("#canvas-settings summary").click();
    await page.locator("#canvas-height").focus();
    await page.keyboard.press("End");
    assert((await geometry(page)).canvas.height>=1090);
    await page.locator("#grid-toggle").uncheck();
    assert(await page.locator("#canvas").evaluate(node=>node.classList.contains("no-grid")));
    await page.locator("#canvas-height").press("Home");
    await page.locator("#canvas-settings summary").click();

    // Move the entire valid Layout coordinate system into negative space,
    // then let the production workspace endpoint validate it and render SVG.
    const serialized=await page.evaluate(()=>{
      const workspace=structuredClone(workspaceDocument());
      const shift=point=>{point.x-=900;point.y-=420;};
      shift(workspace.layout.viewport);
      // Workspace v2 saves the camera in the same model coordinate system.
      // Translate it and locked positions with the geometry, preserving Fit.
      if (workspace.editorState?.view) shift(workspace.editorState.view.center);
      for (const point of Object.values(workspace.locked)) shift(point);
      for (const field of ["nodes","edges","regions"]) for (const entry of Object.values(workspace.layout[field])) {
        if (entry.bounds) shift(entry.bounds);
        if (entry.labelBounds) shift(entry.labelBounds);
        for (const point of entry.points || []) shift(point);
        for (const segment of entry.separatorSegments || []) for (const point of segment) shift(point);
      }
      return JSON.stringify(workspace);
    });
    await page.locator("#workspace summary").first().click();
    await page.locator("#workspace-file").setInputFiles({name:"translated.json",mimeType:"application/json",buffer:Buffer.from(serialized)});
    await page.waitForFunction(()=>camera.origin.x<0 && camera.origin.y<0);
    const translated=await geometry(page);
    fitted(translated);
    await page.locator("#algorithm").selectOption("advanced");
    await page.locator("#direction").selectOption("vertical");
    await page.locator("#generate").click();
    await page.locator("#comparison").waitFor();
    await page.locator("#before").click();
    assert((await geometry(page)).intersection>0);
    await page.locator("#after").click();
    await page.locator("#fit").click();
    fitted(await geometry(page));

    await page.locator("#example").selectOption("nested");
    await page.locator("#algorithm").selectOption("topology");
    await page.locator("#generate").click();
    await page.waitForFunction(()=>current?.model.regions[0].vertices.some(v=>v.kind==="composite"));
    const nested=await page.evaluate(()=>{
      const composite=current.model.regions[0].vertices.find(v=>v.kind==="composite");
      const vertices=regions=>regions.flatMap(region=>region.vertices.flatMap(v=>[v,...vertices(v.regions || [])]));
      const named=vertices(composite.regions).find(v=>v.displayName);
      return {composite:composite.id,name:named.displayName,id:named.id};
    });
    await page.locator('[data-node-id="'+nested.composite+'"]').press("Enter");
    await page.locator("#toggle-collapse").click();
    await page.waitForFunction(()=>!!projection);
    await page.locator("#search").fill(nested.name);
    await page.locator("#tree").getByRole("button",{name:nested.name,exact:true}).click();
    await page.waitForFunction(id=>projection===null && focused?.id===id,nested.id);

    const large=[];
    if (process.env.P57_VIEWPORT_LARGE) {
      await page.locator("#format").selectOption("smd");
      for (const size of [100,250,500]) {
        const vertices=Array.from({length:size},(_,key)=>({id:"s"+key,kind:"state"}));
        const transitions=Array.from({length:Math.min(80,size-1)},(_,key)=>({id:"e"+key,sourceId:"s"+key,targetId:"s"+(key+1)}));
        const model={id:"viewport-"+size,schemaVersion:"0.1.0-draft",regions:[{id:"root",vertices,transitions}]};
        await page.locator("#source").fill(JSON.stringify(model));
        await page.locator("#algorithm").selectOption("hybrid");
        await page.locator("#mode").selectOption("fast");
        await page.locator("#compare").uncheck();
        await page.locator("#generate").click();
        await page.waitForFunction(()=>!document.querySelector("#generate").disabled,{},{timeout:65000});
        assert.equal(await page.evaluate(()=>current?.model.id),"viewport-"+size,
          await page.locator("#diagnostic-list").textContent());
        const frame=await geometry(page);
        fitted(frame);
        large.push({size,...frame});
        assert.equal(await page.locator("#drawing [data-node-id]").count(),size);
        await page.locator("#zoom-out").click();
        assert((await geometry(page)).intersection>0);
        await page.locator("#find-diagram").click();
        fitted(await geometry(page));
      }
    }
    await fs.writeFile(path.join(output,"viewport.json"),JSON.stringify({first,small,checkZoom,panMeasures,translated,large},null,2));
  } finally { await page.close(); }
}

async function pinch(page) {
  const surface=page.locator("#canvas");
  await surface.scrollIntoViewIfNeeded();
  const frame=await geometry(page);
  const session=await page.context().newCDPSession(page);
  const {x,y,width,height}=frame.canvas;
  const centerX=x+width*.42, center=Math.min(page.viewportSize().height-25,y+height*.41);
  const touches=(radius)=>[{x:centerX-radius,y:center,id:1},{x:centerX+radius,y:center,id:2}];
  await session.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:touches(26)});
  await session.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:touches(64)});
  await session.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  await session.detach();
  assert((await geometry(page)).scale>frame.scale*1.3);
}

module.exports={viewportChecks,pinch,geometry};
