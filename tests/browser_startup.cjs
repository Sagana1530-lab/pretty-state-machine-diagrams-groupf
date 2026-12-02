"use strict";
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process");
const net=require("node:net");
const path=require("node:path");
const readline=require("node:readline");
const {visualChecks}=require("./browser_visual.cjs");
const {waitForExample}=require("./browser_ready.cjs");

async function startupChecks(browser,output) {
  const child=spawn(process.env.PYTHON || "python",["-m","tests.startup_server"],
    {cwd:path.resolve(__dirname,".."),windowsHide:true,stdio:["ignore","pipe","inherit"]});
  const sockets=[];
  let timer;
  const lines=readline.createInterface({input:child.stdout});
  let acceptPort,acceptIdle,rejectPort,rejectIdle;
  const portReady=new Promise((resolve,reject)=>{acceptPort=resolve;rejectPort=reject;});
  const idleReady=new Promise((resolve,reject)=>{acceptIdle=resolve;rejectIdle=reject;});
  const fail=error=>{rejectPort(error);rejectIdle(error);};
  // Attach both rejection handlers before a failed startup can reject either.
  const ready=Promise.all([portReady,idleReady]);
  ready.catch(()=>{});
  child.on("error",fail);
  child.on("exit",code=>{if(code!==null && code!==0) fail(new Error("Startup fixture exited: "+code));});
  lines.on("line",line=>{
    const message=JSON.parse(line);
    if(message.port) acceptPort(message.port);
    if(message.idleReady) acceptIdle();
  });
  timer=setTimeout(()=>fail(new Error("Startup fixture did not accept the idle connections.")),10000);
  try {
    const port=await portReady;
    for(let i=0;i<4;i++) {
      const socket=net.createConnection({host:"127.0.0.1",port});
      socket.on("error",()=>{});
      sockets.push(socket);
    }
    await ready;
    clearTimeout(timer);
    assert.equal(sockets.length,4);
    const shell="http://127.0.0.1:"+port+"/";
    const page=await browser.newPage();
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    try {
      await page.route("**/api/examples",async route=>{await gate;await route.continue();});
      assert.equal((await page.goto(shell+"?case=linear")).status(),200);
      assert.equal(await page.locator("#source").inputValue(),"");
      let completed=false;
      const ready=waitForExample(page).then(()=>{completed=true;});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
      assert.equal(completed,false,"load alone must not signal that example input is ready");
      release();
      await ready;
      assert((await page.locator("#source").inputValue()).length>0);
    } finally {release();await page.close();}
    await visualChecks(browser,shell,output);
    console.log("Idle-connection startup, actual double-click, JSON and Undo/Redo passed.");
  } finally {
    clearTimeout(timer);
    for(const socket of sockets) socket.destroy();
    lines.close();child.kill();
  }
}
module.exports={startupChecks};
