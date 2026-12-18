import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";

const [site, output, requested="desktop"]=process.argv.slice(2);
const original=requested==="original";
if (!site || !output) throw new Error("Usage: node scripts/check_site.mjs [docs or URL] [results folder] [desktop|mobile|both|original]");
await mkdir(output,{recursive:true});
const base="/longyou-world/";
const mime={html:"text/html; charset=utf-8",js:"text/javascript; charset=utf-8",css:"text/css; charset=utf-8",
            webp:"image/webp",png:"image/png",jpg:"image/jpeg",woff2:"font/woff2",webmanifest:"application/manifest+json"};
let server;
async function hostLocal() {
  server=createServer(async(req,res)=>{
    const address=decodeURIComponent(new URL(req.url,"http://localhost").pathname);
    if (!address.startsWith(base)) { res.writeHead(404).end();return; }
    const rel=address.slice(base.length)||"index.html", path=resolve(site,rel);
    if (!path.startsWith(resolve(site)+"/")) { res.writeHead(400).end();return; }
    try {
      let body=await readFile(path);
      const type=mime[path.split(".").at(-1)]||"application/octet-stream";
      if (/^text/.test(type) && req.headers["accept-encoding"]?.includes("gzip")) {
        body=gzipSync(body,{level:6});
        res.setHeader("Content-Encoding","gzip");
      }
      res.writeHead(200,{"Content-Type":type,"Content-Length":body.length,
                         "Cache-Control":"public,max-age=600","Vary":"Accept-Encoding"}).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  return "http://127.0.0.1:"+server.address().port+base;
}
const url=site.startsWith("https:")?site:await hostLocal();

async function poll(fn, reason, time=45000) {
  const finish=Date.now()+time;
  while (Date.now()<finish) {
    const value=await fn();
    if (value) return value;
    await delay(110);
  }
  throw new Error("Timed out: "+reason);
}

async function verify(mobile) {
  const label=original?"original":mobile?"mobile":"desktop";
  const profile=await mkdtemp(join(tmpdir(),"longyou-pages-"));
  const chrome=spawn(process.env.CHROME||"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",[
    "--headless=new","--disable-extensions","--disable-background-networking","--disable-default-apps",
    "--disable-component-update","--disable-sync","--no-first-run","--remote-debugging-port=0",
    "--window-size=1336,798","--lang=zh-CN","--user-data-dir="+profile,"about:blank",
  ],{stdio:"ignore"});
  let socket;
  const report={device:label,url,down_kBps:original?null:mobile?95:150,latency_ms:original?0:mobile?270:190};
  try {
    const port=await poll(async()=>{
      try { return (await readFile(join(profile,"DevToolsActivePort"),"utf8")).split("\n")[0]; }
      catch { return null; }
    },"Chrome DevTools");
    const tabs=await (await fetch("http://127.0.0.1:"+port+"/json")).json();
    socket=new WebSocket(tabs.find(t=>t.type==="page").webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{
      socket.addEventListener("open",resolve,{once:true});
      socket.addEventListener("error",reject,{once:true});
    });
    let token=0;
    const pending=new Map(), requests=new Map(), errors=[];
    socket.addEventListener("message",event=>{
      const msg=JSON.parse(event.data), p=msg.params;
      if (msg.id) {
        const callback=pending.get(msg.id);
        pending.delete(msg.id);
        if (callback) callback(msg);
      } else if (msg.method==="Runtime.exceptionThrown") {
        errors.push(p.exceptionDetails.exception?.description||p.exceptionDetails.text);
      } else if (msg.method==="Network.requestWillBeSent") {
        requests.set(p.requestId,{url:p.request.url,bytes:0});
      } else if (msg.method==="Network.loadingFinished" && requests.has(p.requestId)) {
        requests.get(p.requestId).bytes=p.encodedDataLength;
      }
    });
    const send=(method,params={})=>new Promise((resolve,reject)=>{
      const id=++token;
      pending.set(id,msg=>msg.error?reject(new Error(JSON.stringify(msg.error))):resolve(msg.result));
      socket.send(JSON.stringify({id,method,params}));
    });
    async function value(expression) {
      const result=await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
      return result.result.value;
    }
    const status=()=>value("window.longyou?.status()");
    const ready=(world,after=0)=>poll(async()=>{
      const next=await status();
      if (next?.world===world && next.error) throw new Error(world+" "+next.error);
      return next?.world===world && next.ready && next.rendered>after && next;
    },world+" first frame",original?180000:76000);
    const rect=selector=>value(`(() => {
      const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),w:r.width,h:r.height};
    })()`);
    const touch=(type,points)=>send("Input.dispatchTouchEvent",{type,touchPoints:points});
    const mouse=(type,x,y)=>send("Input.dispatchMouseEvent",{type,x,y,button:"left",clickCount:1});
    async function click(selector) {
      const {x,y,w,h}=await rect(selector);
      assert(w>0 && h>0,selector);
      if (mobile) {
        await touch("touchStart",[{x,y}]);
        await touch("touchEnd",[]);
      } else {
        await mouse("mousePressed",x,y);
        await mouse("mouseReleased",x,y);
      }
    }
    const screenshot=async name=>{
      const result=await send("Page.captureScreenshot",{format:"png"});
      await writeFile(join(output,label+"-"+name+".png"),Buffer.from(result.data,"base64"));
    };
    const orbit=()=>value("window.longyou.status().orbitDistance");
    const gl=()=>value("document.querySelector('#world').getContext('webgl2').getError()");
    const metrics=(width,height,orientation,angle)=>send("Emulation.setDeviceMetricsOverride",
      {width,height,mobile:true,deviceScaleFactor:2,screenOrientation:{type:orientation,angle}});
    const limit=offline=>send("Network.emulateNetworkConditions",{offline,latency:report.latency_ms,
      downloadThroughput:original?-1:report.down_kBps*1000,uploadThroughput:original?-1:45000,
      connectionType:original?"wifi":"cellular3g"});
    const hasModel=()=>Array.from(requests.values()).some(r=>r.url.includes("/models/"));
    const hasOriginal=()=>Array.from(requests.values()).some(r=>r.url.includes("/models/original/"));
    await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
    if (!original) await limit(false);
    if (mobile) {
      await metrics(390,844,"portraitPrimary",0);
      await send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
    }
    await send("Page.navigate",{url});
    if (mobile) {
      await poll(async()=>(await status())?.landscapeRequired,"portrait gate");
      assert.equal(await value("document.querySelector('#game').inert"),true);
      await screenshot("portrait");
      await metrics(844,390,"landscapePrimary",90);
    }
    await poll(()=>value("document.querySelector('#quality-dialog')?.open"),"initial quality choice");
    assert(!hasModel());
    if (original) {
      assert.match(await value("document.querySelector('#original-size').textContent"),/\d+ MB/);
      await screenshot("choice");
    }
    const start=Date.now();
    await click(original?"#choose-original":"#choose-light");
    const before=await ready("hall");
    assert.equal(before.landscapeRequired,false);
    assert.equal(before.quality,original?"original":"light");
    assert.equal(await gl(),0);
    report.first_frame_s=+( (Date.now()-start)/1000 ).toFixed(2);
    const beforeLoad=Array.from(requests.values());
    report.first_frame_transferred_kB=Math.round(beforeLoad.reduce((n,r)=>n+r.bytes,0)/1000);
    assert(!beforeLoad.some(r=>/\/models\/(?:park|underwater|winter)-|\/gallery\//.test(r.url)));
    if (original) {
      const manifest=await value("window.LONGYOU_WORLD.original");
      assert(hasOriginal());
      assert.equal(before.triangles,manifest.models.hall.triangles);
      assert.equal(before.patternSize,1024);
      report.bundle_MB=+(manifest.bytes/1e6).toFixed(2);
      report.hall_triangles=before.triangles;
    } else {
      assert(!hasOriginal());
    }
    if (mobile) {
      const {w,h}=await rect("#world");
      assert(w/h>=1.8 && w>=780,JSON.stringify({w,h}));
      const distance=await orbit();
      await touch("touchStart",[{x:365,y:195,id:0},{x:455,y:195,id:1}]);
      await touch("touchMove",[{x:325,y:195,id:0},{x:495,y:195,id:1}]);
      await touch("touchEnd",[]);
      assert((await orbit())<distance*.8);
    }
    await screenshot("hall");

    if (!mobile) {
      // Exercise the dock and the waterline through the same controls as a visitor.
      const setStart=index=>value(`(() => {
        const select=document.querySelector('#walk-stop');
        select.value=String(${index});
        select.dispatchEvent(new Event('change'));
      })()`);
      const holdKey=async(key,until,reason)=>{
        const code="Key"+key.toUpperCase();
        await send("Input.dispatchKeyEvent",{type:"keyDown",key,code});
        try {await poll(until,reason,20000);}
        finally {await send("Input.dispatchKeyEvent",{type:"keyUp",key,code});}
      };
      const waterAction=async key=>{
        const selector='[data-water="'+key+'"]';
        await poll(()=>value(`!!document.querySelector('${selector}')?.offsetWidth`),key);
        await click(selector);
      };
      await setStart(0);
      await waterAction("board");
      const dock=(await status()).camera.eye;
      await holdKey("w",async()=>Math.abs((await status()).camera.eye[1]-dock[1])>1.2,"row from berth");
      await waterAction("leaveBoat");
      await holdKey("q",async()=>(await status()).world==="underwater","dive from lake");
      await ready("underwater");
      assert.equal((await status()).waterActivity,"swim");
      await holdKey("e",async()=>(await status()).world==="hall","return to lake");
      await ready("hall");
      await setStart(1);
      await holdKey("w",async()=>(await status()).foot[0]>5.4,"walk below main stair");
      assert.equal((await status()).foot[2],2.4);
      report.water_round_trip=true;
      report.stair_underpass=true;
      await value("document.querySelector('[data-world=hall]').click()");
      await ready("hall");
    }

    if (mobile) {
      await click('[data-mode="walk"]');
      const walk=await status();
      const forward=await rect('[data-hold="w"]');
      await touch("touchStart",[{x:forward.x,y:forward.y}]);
      await delay(600);
      await touch("touchEnd",[]);
      assert.notDeepEqual((await status()).foot,walk.foot);
    } else {
      await click('[data-mode="walk"]');
      const walk=await status();
      await send("Input.dispatchKeyEvent",{type:"keyDown",key:"w",code:"KeyW"});
      await delay(460);
      await send("Input.dispatchKeyEvent",{type:"keyUp",key:"w",code:"KeyW"});
      assert.notDeepEqual((await status()).foot,walk.foot);
      await send("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
      await send("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    }
    const visitStops=async (world,begin,count)=>{
      const stops=await value("Array.from(document.querySelector('#walk-stop').options,o=>o.textContent).slice(1)");
      assert.equal(stops.length,count);
      for(let index=begin;index<count;index++){
        const current=(await status()).rendered;
        await value("(()=>{const m=document.querySelector('#walk-stop');m.value='"+index+"';m.dispatchEvent(new Event('change'))})()");
        const shot=await ready(world,current);
        assert.equal(shot.mode,"walk");
        assert(shot.foot.every(Number.isFinite));
        if(world==="park"){
          const foot=await value("LONGYOU_WORLD.park.district.stops["+index+"][1]");
          assert(Math.hypot(...foot.map((val,k)=>val-shot.foot[k]))<.19,stops[index]);
        }
        assert.equal(await gl(),0);
        if(index===3||index===4||index===count-1)await screenshot(world+"-stop-"+index);
      }
      report[world+"_walk_stops"]=stops.slice(begin);
    };
    if(!mobile)await visitStops("hall",3,8);
    const parkStart=Date.now(), hallFrames=(await status()).rendered;
    await click('[data-world="park"]');
    const park=await ready("park",hallFrames);
    report.park_s=+((Date.now()-parkStart)/1000).toFixed(2);
    if(!mobile)await visitStops("park",0,6);
    await value("window.longyou.seek('S223')");
    await delay(450);
    await screenshot("park");
    assert(!Array.from(requests.values()).some(r=>r.url.includes("/models/winter-")));
    if (original) {
      assert.equal(park.triangles,await value("window.LONGYOU_WORLD.original.models.park.triangles"));
      report.park_triangles=park.triangles;
    }
    const winterStart=Date.now();
    await click('[data-season="winter"]');
    await poll(async()=>(await status()).winterReady,"winter frost mesh",original?180000:45000);
    report.frost_s=+((Date.now()-winterStart)/1000).toFixed(2);
    await delay(850);
    assert.equal(await gl(),0);
    assert.equal(await value("window.longyou.motion.status().effect"),"snow");
    await screenshot("winter");
    if (original) {
      report.frost_triangles=(await status()).triangles-park.triangles;
      assert.equal(report.frost_triangles,await value("window.LONGYOU_WORLD.original.models.winter.triangles"));
    }
    if (mobile) {
      await click('[data-mode="fly"]');
      const z=(await status()).camera.eye[2], up=await rect('[data-hold="e"]');
      const flyFrame=(await status()).rendered;
      const hold=Date.now();
      await touch("touchStart",[{x:up.x,y:up.y}]);
      await delay(1300);
      await touch("touchEnd",[]);
      const after=await status();
      assert(after.camera.eye[2]>z+2);
      report.mobile_fly_fps=Math.round((after.rendered-flyFrame)*1000/(Date.now()-hold));
    } else {
      await click('[data-mode="fly"]');
      const fly=await status();
      const hold=Date.now();
      await send("Input.dispatchKeyEvent",{type:"keyDown",key:"e",code:"KeyE"});
      await delay(1500);
      await send("Input.dispatchKeyEvent",{type:"keyUp",key:"e",code:"KeyE"});
      const current=await status();
      assert(current.camera.eye[2]>fly.camera.eye[2]+1);
      report.desktop_fly_fps=Math.round((current.rendered-fly.rendered)*1000/(Date.now()-hold));
      await send("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
      await send("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    }
    await click('[data-world="city"]');
    const city=await poll(async()=>{
      const s=await status();return s.place==="city" && s.ready && s;
    },"city window");
    assert.equal(city.world,"park");
    assert.equal(city.triangles,(await status()).triangles);
    await screenshot("city");
    const waterStart=Date.now();
    await click('[data-world="underwater"]');
    const underwater=await ready("underwater",city.rendered);
    report.underwater_s=+((Date.now()-waterStart)/1000).toFixed(2);
    assert.equal(await gl(),0);
    if (original) {
      assert.equal(underwater.triangles,await value("window.LONGYOU_WORLD.original.models.underwater.triangles"));
      report.underwater_triangles=underwater.triangles;
    }
    await delay(350);
    await screenshot("underwater");
    if (mobile) {
      await metrics(390,844,"portraitPrimary",0);
      await poll(async()=>(await status()).landscapeRequired,"return to portrait prompt");
      await metrics(844,390,"landscapePrimary",90);
      await poll(async()=>!(await status()).landscapeRequired,"return to landscape");
    }
    await click("#toggle-panel");
    await poll(()=>value("document.querySelector('#image-list img')?.complete"),"lazy gallery");
    assert(!Array.from(requests.values()).some(r=>r.url.includes("/gallery/")));
    await click(".image-card");
    await poll(()=>value("document.querySelector('#dialog-image').complete && document.querySelector('#dialog-image').naturalWidth>0"),"detail image");
    await click(".dialog-close");
    assert(Array.from(requests.values()).some(r=>r.url.includes("/gallery/")));
    assert.equal(await gl(),0);
    await poll(()=>value(`(()=> {
      const worker=navigator.serviceWorker?.controller;
      const shell=new URL(document.querySelector('link[rel="stylesheet"]').href);
      return worker && new URL(worker.scriptURL).searchParams.get("release")===shell.searchParams.get("v");
    })()`),"current offline shell after entering the scene");
    if (original) await poll(async()=>(await status()).originalCached,"original package cached",180000);
    await limit(true);
    const previousPage=await value("performance.timeOrigin");
    await send("Page.reload");
    await poll(async()=>(await value("performance.timeOrigin"))!==previousPage,"new offline document");
    const revisited=await ready("hall");
    assert.equal(revisited.quality,before.quality);
    assert.equal(revisited.triangles,before.triangles);
    assert.equal(await gl(),0);
    await value('document.querySelector(\'[data-world="park"]\').click()');
    await ready("park");
    await value('document.querySelector(\'[data-season="winter"]\').click()');
    await poll(async()=>(await status()).winterReady,"cached frost offline");
    await limit(false);
    if (original) {
      const existing=await status();
      await click("#open-quality");
      await click("#choose-light");
      const lightweight=await ready("park",existing.rendered);
      assert.equal(lightweight.quality,"light");
      assert.deepEqual(lightweight.camera,existing.camera);
      await click("#open-quality");
      await click("#choose-original");
      const upgraded=await ready("park",lightweight.rendered);
      assert.equal(upgraded.quality,"original");
      assert.deepEqual(upgraded.camera,lightweight.camera);
      assert.equal(await gl(),0);
      report.live_quality_switch=true;
    } else {
      assert(!hasOriginal());
    }
    report.offline_revisit=true;
    assert.deepEqual(errors,[]);
    await writeFile(join(output,label+".json"),JSON.stringify(report,null,2)+"\n");
    console.log(JSON.stringify(report));
  } finally {
    socket?.close();
    chrome.kill("SIGTERM");
    await Promise.race([new Promise(resolve=>chrome.once("exit",resolve)),delay(1800)]);
    await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}
try {
  if (requested!=="mobile") await verify(false);
  if (requested==="both" || requested==="mobile") await verify(true);
} finally {
  server?.close();
}
