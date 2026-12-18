"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const canvas = $("world"), stage = $("stage");
  const data = window.LONGYOU_WORLD;
  const {Renderer,loadPack,add,diff,scale,norm,clamp,radians} = window.LongyouRenderer;
  const degrees = r => r*180/Math.PI;
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const height = 1.67;
  const fovPreference = 54;
  const storageKey = "longyou-pages-v1";
  const qualityKey = "longyou-quality-v2";
  const edition = window.LongyouOriginalDownloads ? data?.original : null;
  const seasonNames = Object.freeze({spring:"春季",summer:"夏季",autumn:"秋季",winter:"冬季"});
  const motionPreference=matchMedia("(prefers-reduced-motion: reduce)");
  const finePointer=matchMedia("(any-pointer: fine)");
  const handheld=matchMedia("(pointer: coarse) and (hover: none)").matches;
  const portrait=matchMedia("(orientation: portrait)");
  document.documentElement.classList.toggle("handheld",handheld);
  let motionOverride=false;
  const options = {fov:fovPreference,speed:5,turn:80,exposure:0,fog:true,textures:true,
    shadows:!handheld,reflections:!handheld,map:true,
    season:"summer",motion:!motionPreference.matches};
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey)||"{}");
    if (typeof saved.speed === "number") options.speed=clamp(saved.speed,1,15);
    if (Number.isFinite(saved.turn)) options.turn=clamp(saved.turn,30,160);
    if (typeof saved.exposure === "number") options.exposure=clamp(saved.exposure,-.85,1);
    if (typeof saved.motion === "boolean") {
      options.motion=saved.motion;
      motionOverride=true;
    }
    for(const key of ["fog","textures","shadows","reflections","map"])
      if (typeof saved[key]==="boolean") options[key]=saved[key];
  } catch {}
  const keys=new Set(), worldLoads=new Map(), navigationBounds=new WeakMap();
  let quality=edition ? null : "light", originalDownload=null, originalScene=null;
  let entered=false, sceneRun=0, qualityFrame=0;
  if (edition) {
    try {
      const saved=localStorage.getItem(qualityKey);
      if (saved==="light") quality="light";
      if (saved===edition.id) quality="original";
    } catch {}
  }
  let renderer=null, active=null, activeSlug="hall", activePlace=null, mode="orbit", filter="all", chosen=null;
  let orbit={target:[0,0,0],distance:100,yaw:0,pitch:.4};
  let walker={foot:[0,0,0],yaw:0,pitch:0}, fly={eye:[0,0,0],yaw:0,pitch:0};
  let drag=null, touchPoint=null, pinch=null, dragged=false, looking=false;
  let liftMoving=false, lookout=null, pendingParkLink=null, insideStation=false;
  let parkTime=0, parkFixed=false;
  let switching=false, dirty=true, lastResource=-1, lastTime=0, lastDraw=0, lastUI=0;
  let latestResult="", rendered=0, fpsCounter=0, fpsStart=0, fps=0;
  let initialError=null, retry=null, winterNotice="", winterFailed=false, booted=false;
  try {
    if (!data) throw new Error("场景清单未找到");
    renderer=new Renderer(canvas,handheld);
  } catch(error) {
    initialError=error;
    console.error(error);
  }

  const save = () => {
    try {
      const {motion,...saved}=options;
      if (motionOverride) saved.motion=motion;
      localStorage.setItem(storageKey,JSON.stringify(saved));
    } catch {}
  };
  const touch = () => { dirty=true; };
  const imageUrl = (view,thumb=false) => (thumb?"preview/":"gallery/")+encodeURIComponent(view.id)+".webp"+(/^(H|PX)/.test(view.id)?"?v=7":(/^U/.test(view.id)?"?v=5":""));
  const world = () => data?.[activeSlug];
  const cityRoom = () => data?.park?.cityRoom;
  const placeRoom = () => activePlace==="city" ? cityRoom() : null;
  const placePose = room => ({foot:[...room.arrival],yaw:room.yaw,pitch:room.pitch});
  const travelPad = () => world()?.station || world()?.cityRoom?.station;
  const mouseLocked = () => document.pointerLockElement===canvas;
  const dialogOpen=()=>document.querySelector("dialog[open]")!==null;
  async function enterFreeLook(event) {
    canvas.focus({preventScroll:true});
    if (looking || !active || switching || liftMoving || dialogOpen() ||
        !finePointer.matches || event.pointerType==="touch") return;
    drag=null;
    looking=true;
    viewHelp();
    // Continue turning over the canvas when the browser declines pointer lock.
    try { await canvas.requestPointerLock?.(); }
    catch {}
  }
  function exitFreeLook() {
    looking=false;
    drag=null;
    keys.clear();
    if (mouseLocked()) document.exitPointerLock();
    viewHelp();
  }
  function updateOrientation() {
    const gated=handheld && portrait.matches;
    $("landscape-gate").hidden=!gated;
    $("game").inert=gated;
    if (gated) {
      touchPoint=pinch=null;
      for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
      exitFreeLook();
    } else if (!entered && data) {
      if (quality) startWorld();
      else openQuality();
    }
    lastTime=0;
    touch();
  }
  async function requestLandscape() {
    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen)
        await document.documentElement.requestFullscreen({navigationUI:"hide"});
      if (screen.orientation?.lock) await screen.orientation.lock("landscape");
    } catch {}
    if (portrait.matches) $("landscape-status").textContent="请关闭系统的竖屏锁定，再横转手机。";
    updateOrientation();
  }
  const fromYaw = (yaw,pitch=0) => [Math.cos(yaw)*Math.cos(pitch),Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch)];
  const toYawPitch = (eye,target) => {
    const vector=diff(target,eye);
    return [Math.atan2(vector[1],vector[0]),Math.atan2(vector[2],Math.hypot(vector[0],vector[1]))];
  };
  function setOrbit(eye,target) {
    const [yaw,pitch]=toYawPitch(target,eye);
    orbit={target:[...target],distance:Math.hypot(...diff(eye,target)),yaw,pitch};
  }
  function getCamera() {
    if (mode==="orbit") return {eye:add(orbit.target,scale(fromYaw(orbit.yaw,orbit.pitch),orbit.distance)),target:orbit.target};
    const state=mode==="walk"?walker:fly;
    const eye=mode==="walk"?add(state.foot,[0,0,height]):state.eye;
    return {eye,target:add(eye,fromYaw(state.yaw,state.pitch))};
  }
  function normalOf(portal) {
    return portal.axis==="x"?[portal.direction,0,0]:[0,portal.direction,0];
  }
  function defaultYaw(spec) {
    if (Number.isFinite(spec.startYaw)) return spec.startYaw;
    if (!spec.portal) return Math.PI/2;
    const [x,y]=normalOf(spec.portal);
    return Math.atan2(-y,-x);
  }
  function placeWalker(spec,arrive) {
    if (arrive) {
      walker=arrive;
      const supported=findSupport(spec,walker.foot,walker.foot[2],.75);
      if (supported!==null) {
        walker.foot[2]=supported;
        return;
      }
    }
    walker={foot:[...spec.spawn],yaw:defaultYaw(spec),pitch:.02};
  }
  function shotFov(view) {
    if (Number.isFinite(view?.lens) && view.lens>0)
      return degrees(2*Math.atan(36/(2*view.lens*(16/9))));
    return Number.isFinite(view?.fov)?view.fov:fovPreference;
  }
  const isPosition = value => Array.isArray(value) && value.length===3 && value.every(Number.isFinite);
  function findLookout(spec) {
    const seasonal=spec.seasonalViews || [];
    const marked=spec.views.filter(v=>v.lookout).concat(seasonal.filter(v=>v.lookout));
    if (spec.lookout && isPosition(spec.lookout.target)) marked.push(spec.lookout);
    marked.push(...seasonal.filter(v=>/^Q/.test(v.id) && isPosition(v.eye) && v.target?.[2]>v.eye[2]));
    for (const view of marked) {
      const target=view.lookout?.target || view.target;
      if (!isPosition(target)) continue;
      const supplied=[view.lookout?.foot,view.foot,view.walkFoot].find(isPosition);
      const stand=supplied || (isPosition(view.eye)?add(view.eye,[0,0,-height]):null);
      if (!stand) continue;
      const floor=findSupport(spec,stand,stand[2],supplied ? .42 : .55);
      if (floor!==null) return {view,target,foot:[stand[0],stand[1],floor]};
    }
    return null;
  }
  function refreshParkTools() {
    const park=activeSlug==="park";
    $("park-tools").hidden=!park;
    $("park-motion-control").hidden=!park;
    $("lookout").hidden=!park || !lookout;
    $("lookout").disabled=switching || liftMoving || !active;
    if (park) stage.dataset.season=options.season;
    else delete stage.dataset.season;
    for (const button of $("park-tools").querySelectorAll("[data-season]"))
      button.setAttribute("aria-pressed",String(button.dataset.season===options.season));
    const notice=$("season-loading");
    notice.hidden=!park || options.season!=="winter" || !winterNotice;
    notice.querySelector("span").textContent=winterNotice;
    $("retry-frost").hidden=!winterFailed;
  }
  function setSeason(next) {
    if (activeSlug!=="park" || !Object.hasOwn(seasonNames,next)) return false;
    options.season=next;
    refreshParkTools();
    if (next==="winter") loadWinter();
    touch();
    return true;
  }
  function loadWinter() {
    if (!active || active.slug!=="park" || active.winterLoaded || active.winterTask) return;
    const scene=active;
    function notice(message,error=false) {
      if (scene!==active) return;
      winterNotice=message;
      winterFailed=error;
      refreshParkTools();
    }
    notice("正在载入雾凇");
    const download=scene.original ? originalDownload : null;
    const progress=percent=>notice("正在载入雾凇 · "+percent+"%");
    const task=download
      ? loadOriginalMeshes(scene,"winter",download,()=>!scene.disposed && !download.signal.aborted,progress)
      : loadPack(data.packs.winter,progress).then(pack=>renderer.addMeshes(scene,pack));
    scene.winterTask=task.then(()=>{
      scene.winterLoaded=true;
      notice("");
      touch();
    }).catch(()=>{
      if (!download?.signal.aborted) notice("雾凇下载中断",true);
    }).finally(()=>{
      scene.winterTask=null;
    });
  }
  function goLookout() {
    if (activeSlug!=="park" || switching || liftMoving || !active || !lookout) return false;
    if (activePlace) {
      activePlace=null;
      showWorldLabel();
      filter="all";
      renderGallery();
    }
    const {view,target,foot}=lookout;
    const eye=add(foot,[0,0,height]);
    const [yaw,pitch]=toYawPitch(eye,target);
    keys.clear();
    walker={foot:[...foot],yaw,pitch:clamp(pitch,.25,1.51)};
    changeMode("walk");
    setFov(shotFov(view));
    canvas.focus({preventScroll:true});
    return true;
  }
  function setFov(value) {
    options.fov=clamp(value,10,100);
    $("fov").value=options.fov;
    $("fov-value").value=Math.round(options.fov)+"°";
    touch();
  }
  function sceneCamera() {
    const room=placeRoom();
    if (room) {
      const view=room.views[0];
      setOrbit(view.eye,view.target);
      setFov(shotFov(view));
      return;
    }
    const {eye,target}=world().orbit;
    setOrbit(eye,target);
    setFov(world().orbit.fov||fovPreference);
  }

  const waterTravel=window.LongyouWaterTravel({
    state:()=>({slug:activeSlug,spec:world(),mode,foot:walker.foot,cam:fly,scene:active,ready:!!active&&!switching}),
    waterCamera(eye,yaw,pitch) {
      changeMode("fly");
      fly={eye:[...eye],yaw,pitch};
      document.querySelector('[data-mode="fly"]').setAttribute("aria-pressed","false");
      setFov(fovPreference);
    },
    walkCamera(foot,yaw,pitch) {
      changeMode("walk");
      placeWalker(world(),{foot,yaw,pitch});
      setFov(fovPreference);touch();
    },
    cross:(slug,arrive)=>changeWorld(slug,arrive),support:findSupport,invalidate:touch
  });
  const destinations={
    park:(data?.park?.district?.stops || []).map(([name,foot,yaw],i)=>
      [name,foot,yaw,[.14,.26,.03,-.07,.37,.57][i]||0]),
    hall:[
      ["湖岸码头",[-3.40,-53.2,1.31],Math.PI],
      ["宽阶下的穿行廊",[-8.0,-24.45,2.4],0],
      ["北汀步桥",[2.2,29.5,1.17],-Math.PI/2],
      ["悬楼誊录半层",[-5.84,-7.4,52.98],1.02],
      ["朱亭转台",[-10.93,-17.85,15.75],1.12,.19],
      ["莲盘回折",[13.85,-12.10,20.45],-3.00,.32],
      ["西侧单檐亭",[-38.69,0,27.92],0,.38],
      ["东侧双檐亭",[35.9,0,37.35],Math.PI,.18]
    ],
    underwater:[
      ["外游潮闸",[0,-12.23,-28],-Math.PI/2],
      ["潮声演武场",[48.4,1.55,-22.4],0]
    ]
  };
  function listWalkStops() {
    const places=destinations[activeSlug]||[],menu=$("walk-stop");
    $("walk-stops").hidden=!places.length;
    menu.length=1;
    places.forEach(([name],i)=>menu.add(new Option(name,String(i))));
    menu.value="";
  }
  $("walk-stop").onchange=event=>{
    const key=event.target.value;
    if(key==="" || switching)return;
    const [,point,yaw,pitch=0]=destinations[activeSlug][Number(key)];
    if(findSupport(world(),point,point[2])===null)return;
    changeMode("walk");placeWalker(world(),{foot:[...point],yaw,pitch});
    setFov(fovPreference);insideStation=Boolean(currentStation());event.target.value="";
    canvas.focus({preventScroll:true});touch();
  };
  function changeMode(next,reset=false) {
    if (!data || !world()) return;
    if (next!==mode || reset) exitFreeLook();
    const previous=getCamera();
    waterTravel.stop();
    mode=next;
    for (const button of document.querySelectorAll("[data-mode]"))
      button.setAttribute("aria-pressed",String(button.dataset.mode===next));
    stage.classList.toggle("movable",next!=="orbit");
    stage.classList.toggle("flying",next==="fly");
    if (next==="orbit" && reset) sceneCamera();
    if (next==="walk" && reset) {
      const room=placeRoom();
      placeWalker(world(),room?placePose(room):null);
      setFov(room?.fov||fovPreference);
    }
    if (next==="fly") {
      const base=reset?(placeRoom()?.views[0]||world().orbit):previous;
      const [yaw,pitch]=toYawPitch(base.eye,base.target);
      fly={eye:[...base.eye],yaw,pitch};
    }
    viewHelp();
    touch();
  }
  function viewHelp() {
    canvas.classList.toggle("free-look",looking);
    const movement={orbit:"",walk:"W A S D 移动　",fly:"W A S D 移动　Q / E 升降　"}[mode];
    $("help").textContent=handheld ? "拖动转向 · 双指缩放" : looking ?
      movement+"滑动转向　Esc 返回面板" : "点画面后滑动转向　滚轮或双指捏合缩放";
  }
  function setBusy(message,error=false) {
    const element=$("loader");
    element.hidden=!message;
    element.classList.toggle("error",error);
    $("retry-load").hidden=!error;
    if (message) element.querySelector("b").textContent=message;
  }
  const megabytes=bytes=>Math.round(bytes/1000000)+" MB";
  function refreshQuality() {
    if (!edition) return;
    const download=originalDownload;
    const percent=Math.min(100,Math.floor(100*(download?.bytes||0)/edition.bytes));
    $("open-quality").textContent=handheld ? "画质" : quality==="original"
      ? download?.prepared ? "原精度" : "原精度 · "+percent+"%"
      : "画质";
    $("close-quality").hidden=!entered;
    $("choose-light").firstElementChild.textContent=quality==="original" ? "切回轻量" : "轻量进入";
    $("choose-original").disabled=quality==="original" && entered;
    $("choose-original").firstElementChild.textContent=download?.prepared ? "原精度已启用" : "下载原精度包";
    $("original-size").textContent=megabytes(edition.bytes)+" · 逐场景启用";
    $("quality-download").hidden=!download;
    if (!download) return;
    $("original-progress").value=percent;
    $("retry-original").hidden=!download.error || download.warming || download.storageBlocked;
    const status=$("original-status");
    const message=download.storageBlocked ? "浏览器无法保存资源。当前场景仍可加载，其他场景按需获取。" :
      download.prepared ? "资源包已保存在此浏览器。" :
      download.warming ? "正在下载其余场景 · "+megabytes(download.bytes)+" / "+megabytes(edition.bytes) :
      download.error ? "下载中断，已保存的部分会继续使用。" :
      "正在准备当前场景 · "+megabytes(download.bytes)+" / "+megabytes(edition.bytes);
    if (status.textContent!==message) status.textContent=message;
  }
  function queueQualityUpdate() {
    if (qualityFrame) return;
    qualityFrame=requestAnimationFrame(()=>{
      qualityFrame=0;
      refreshQuality();
    });
  }
  function openQuality() {
    if (!edition || liftMoving || $("game").inert || $("quality-dialog").open) return;
    exitFreeLook();
    refreshQuality();
    $("quality-dialog").showModal();
  }
  function chooseQuality(next) {
    const changed=quality!==next;
    quality=next;
    try { localStorage.setItem(qualityKey,next==="original" ? edition.id : "light"); }
    catch {}
    $("quality-dialog").close();
    if (next==="light" && originalDownload) {
      originalDownload.stop();
      originalDownload=null;
    }
    if (next==="original") {
      options.textures=true;
      $("textures").checked=true;
      save();
    }
    refreshQuality();
    if (!entered) startWorld();
    else if (changed) changeWorld(activePlace||activeSlug,null,true);
  }
  function startWorld() {
    entered=true;
    refreshQuality();
    changeWorld(pendingParkLink?"park":"hall");
  }

  async function loadOriginalMeshes(scene,slug,download,valid,progress) {
    const {meshes,textures}=edition.models[slug];
    const uploading=async()=>{
      const first=scene.originalBatches[slug]||0;
      for (let i=first;i<meshes.length;i++) {
        if (!valid()) return;
        const batch=await download.mesh(meshes[i]);
        if (!valid()) return;
        renderer.addMeshes(scene,batch);
        scene.originalBatches[slug]=i+1;
        progress?.(Math.floor(100*(i+1)/meshes.length));
        // Give input and progress a chance to paint between large GPU uploads.
        await nextFrame();
      }
    };
    await Promise.all([uploading(),renderer.originalTextures(scene,textures,download,valid)]);
  }
  async function getOriginalScene(slug,valid,progress) {
    if (originalScene?.slug===slug) return originalScene;
    if (originalScene) {
      renderer.disposeOriginal(originalScene);
      originalScene=null;
    }
    const download=originalDownload ??= new window.LongyouOriginalDownloads(edition,queueQualityUpdate);
    const spec=data[slug];
    const scene=renderer.makeScene(slug,spec.render,spec.seasonLooks,spec.motion,true);
    scene.originalBatches={};
    const current=()=>valid() && !scene.disposed && !download.signal.aborted;
    try {
      const surfaces=renderer.originalSurface(edition.patterns,download);
      const sky=slug==="hall" && !renderer.originalSky
        ? renderer.originalImage(edition.sky,download,true).then(image=>{ renderer.originalSky=image; }) : null;
      await Promise.all([surfaces,sky,loadOriginalMeshes(scene,slug,download,current,progress)]);
      if (!current()) throw new DOMException("Scene changed","AbortError");
      originalScene=scene;
      return scene;
    } catch(error) {
      renderer.disposeOriginal(scene);
      throw error;
    }
  }
  async function getLightScene(slug,progress) {
    if (!worldLoads.has(slug)) {
      const spec=data[slug];
      const promise=loadPack(data.packs[slug],progress)
        .then(pack=>renderer.load(slug,pack,spec.render,spec.seasonLooks,spec.motion));
      worldLoads.set(slug,promise);
      promise.catch(() => worldLoads.delete(slug));
    }
    return worldLoads.get(slug);
  }
  async function changeWorld(slug,arrive=null,keepView=false) {
    const destination=slug;
    const room=slug==="city" ? cityRoom() : null;
    if (room) {
      slug="park";
      arrive=placePose(room);
    }
    if (!data?.[slug] || !entered || (switching && !keepView)) return;
    const run=++sceneRun;
    const valid=()=>run===sceneRun;
    const original=quality==="original";
    switching=true;
    retry=()=>changeWorld(destination,arrive,keepView);
    exitFreeLook();
    const spec=data[slug], previous=activeSlug;
    const transition=$("transition");
    const cabin=active?.slug===slug?active.liftZ:undefined;
    const modelReady=original ? originalScene?.slug===slug : renderer?.scenes.has(slug);
    const label="正在载入"+spec.render.label+(original?"原精度资源":"");
    if (arrive && !keepView) transition.classList.add("cover");
    if (!modelReady && !initialError) setBusy(label);
    if (!keepView) waterTravel.stop();
    activeSlug=slug;
    listWalkStops();
    activePlace=room ? "city" : null;
    lookout=slug==="park"?findLookout(spec):null;
    winterNotice="";
    winterFailed=false;
    refreshParkTools();
    if (!modelReady)
      $("backdrop").style.backgroundImage='url("'+imageUrl(room?.views[0] || spec.views.find(v=>v.entry) || spec.views[0],true)+'")';
    if (!keepView) {
      chosen=null;
      filter="all";
      if ($("lift-dialog").open) $("lift-dialog").close();
      if ($("station-dialog").open) $("station-dialog").close();
      $("lift-call").hidden=true;
      $("station-call").hidden=true;
      $("portal-hint").textContent="";
      if ($("image-dialog").open) $("image-dialog").close();
      renderGallery();
      if (arrive || mode==="walk") {
        changeMode("walk");
        placeWalker(spec,arrive);
        if (room) setFov(room.fov);
      } else {
        sceneCamera();
        if (mode==="fly") changeMode("fly",true);
      }
      insideStation=Boolean(currentStation(true));
    }
    showWorldLabel();
    try {
      if (initialError) throw initialError;
      if (!original && originalScene) {
        renderer.disposeOriginal(originalScene);
        originalScene=null;
      }
      const progress=percent=>{
        if (valid()) setBusy(label+" · "+percent+"%");
      };
      const scene=await (original?getOriginalScene(slug,valid,progress):getLightScene(slug,progress));
      if (!valid()) return;
      active=scene;
      if (keepView && cabin!==undefined) active.liftZ=cabin;
      setBusy("");
      waterTravel.setPose(active,spec.waterTravel);
      waterTravel.resume(arrive);
      canvas.hidden=false;
      latestResult="ready";
      if (slug==="park" && options.season==="winter") loadWinter();
      if (!booted) {
        booted=true;
        enhance();
      }
      if (original) originalDownload.prefetch();
      if (arrive) await nextFrame();
    } catch(error) {
      if (!valid()) return;
      active=null;
      canvas.hidden=true;
      latestResult=String(error.message||error);
      const message=initialError ? "需要支持 WebGL 2 的现代浏览器。" : original
        ? "原精度资源载入中断。可以重试，或从画质切回轻量。" : "场景下载失败，可重试。";
      setBusy(message,true);
    } finally {
      if (valid()) {
        switching=false;
        refreshParkTools();
        if (transition.classList.contains("cover")) requestAnimationFrame(()=>transition.classList.remove("cover"));
        if (arrive && !keepView) stage.dataset.crossed=previous+"-"+(activePlace||slug);
        touch();
        applyParkLink();
      }
    }
  }
  function showWorldLabel() {
    const room=placeRoom(), spec=world();
    const label=room?.label||spec.render.label;
    $("world-title").textContent=label;
    $("world-lede").textContent=room?.lede||spec.render.lede;
    document.title=label+" · 龙游世界";
    document.querySelectorAll("[data-world]").forEach(button=>{
      const selected=button.dataset.world===(activePlace||activeSlug);
      button.setAttribute("aria-pressed",String(selected));
      button.classList.toggle("current",selected);
    });
  }
  function linkedParkView() {
    if (!data?.park) return null;
    if (location.hash==="#park-lookout") return {lookout:true};
    const id=location.hash.match(/^#park-(S[0-9]{3})$/i)?.[1].toUpperCase();
    const view=id && data.park.seasonalViews?.find(shot=>shot.id===id);
    return view?{view}:null;
  }
  function applyParkLink() {
    if (!pendingParkLink || switching) return;
    if (activeSlug!=="park") {
      changeWorld("park");
      return;
    }
    if (!active) return;
    const {view}=pendingParkLink;
    pendingParkLink=null;
    if (view) matchView(view);
    else goLookout();
  }
  function renderGallery() {
    if ($("workspace").classList.contains("hide-tools") || $("gallery-panel").hidden) return;
    const spec=world();
    const room=placeRoom();
    const sheets=room?[]:(spec.sheets || []);
    const seasons=room?[]:(spec.seasonalViews || []);
    document.querySelector('[data-filter="sheet"]').hidden=!sheets.length;
    document.querySelector('[data-filter="season"]').hidden=!seasons.length;
    const views=[...(room?.views || spec.views),...sheets,...seasons].filter(view=>filter==="all"||view.category===filter);
    const list=$("image-list");
    list.replaceChildren();
    $("gallery-count").textContent=views.length+" 张";
    document.querySelectorAll("[data-filter]").forEach(b => b.setAttribute("aria-pressed",String(b.dataset.filter===filter)));
    views.forEach(view=> {
      const card=document.createElement("button"), img=document.createElement("img");
      card.type="button";
      card.className="image-card";
      img.alt=view.title;
      img.loading="lazy";
      img.decoding="async";
      img.src=imageUrl(view,true);
      const label=document.createElement("span"), id=document.createElement("span");
      label.className="card-label";
      id.className="card-id";
      id.textContent=view.id;
      label.append(id);
      const season=seasonNames[view.season];
      if (season) {
        const chip=document.createElement("span");
        chip.className="season-chip";
        chip.dataset.season=view.season;
        chip.textContent=season;
        label.append(chip);
      }
      label.append(document.createTextNode(view.title));
      card.append(img,label);
      card.addEventListener("click",()=> {
        exitFreeLook();
        chosen=view;
        $("dialog-image").src=imageUrl(view);
        $("dialog-image").alt=view.title;
        $("match-camera").hidden=view.projection==="orthographic";
        $("match-camera").textContent=season?"切换至"+season+"与此机位":"切换至此三维机位";
        $("dialog-title").textContent=view.title;
        $("dialog-caption").textContent=view.projection==="orthographic" ? view.description+" "+view.visibility : view.description;
        $("open-image").href=imageUrl(view);
        $("image-dialog").showModal();
      });
      list.append(card);
    });
  }
  function matchView(view) {
    if (view.season) setSeason(view.season);
    changeMode("orbit");
    setOrbit(view.eye,view.target);
    setFov(shotFov(view));
    touch();
  }
  function setPanel(controls) {
    $("show-views").setAttribute("aria-pressed",String(!controls));
    $("show-controls").setAttribute("aria-pressed",String(controls));
    $("gallery-panel").hidden=controls;
    $("control-panel").hidden=!controls;
    if (!controls && world()) renderGallery();
  }

  function polygonDistance(px,py,a,b) {
    const dx=b[0]-a[0],dy=b[1]-a[1];
    const t=clamp(((px-a[0])*dx+(py-a[1])*dy)/(dx*dx+dy*dy||1),0,1);
    return Math.hypot(px-a[0]-t*dx,py-a[1]-t*dy);
  }
  function inside(p,polygon) {
    const [x,y]=p;
    let yes=false;
    for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
      const a=polygon[i],b=polygon[j];
      if ((a[1]>y)!==(b[1]>y) && x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0]) yes=!yes;
    }
    if (yes) return true;
    return polygon.some((a,i)=>polygonDistance(x,y,a,polygon[(i+1)%polygon.length])<=.07);
  }
  function findSupport(spec,p,currentZ,step=.52) {
    let surfaces=navigationBounds.get(spec);
    if (!surfaces) {
      surfaces=spec.nav.map(surface=>{
        const xs=surface.polygon.map(v=>v[0]),ys=surface.polygon.map(v=>v[1]);
        return {surface, x0:Math.min(...xs)-.07, x1:Math.max(...xs)+.07,
                 y0:Math.min(...ys)-.07, y1:Math.max(...ys)+.07};
      });
      navigationBounds.set(spec,surfaces);
    }
    let best=null;
    for(const {surface,x0,x1,y0,y1} of surfaces) {
      if (p[0]<x0 || p[0]>x1 || p[1]<y0 || p[1]>y1) continue;
      if(!inside(p,surface.polygon)) continue;
      const [x,y,z]=surface.origin,[gx,gy]=surface.grade;
      const floor=z+gx*(p[0]-x)+gy*(p[1]-y);
      const distance=Math.abs(currentZ-floor);
      // A ramp can share its first metres with the plaza or landing underneath.
      // Its top surface is the walkable one while both floors are within a step.
      if (distance<=step && (best===null || floor>best)) best=floor;
    }
    if (best===null) return null;
    for(const blocker of spec.blockers||[]) {
      if (blocker.z0!==undefined && best<blocker.z0 || blocker.z1!==undefined && best>blocker.z1) continue;
      if (blocker.radius && Math.hypot(p[0]-blocker.center[0],p[1]-blocker.center[1])<blocker.radius) return null;
      if (blocker.polygon && inside(p,blocker.polygon)) return null;
    }
    return best;
  }
  const dot = (a,b)=>a.reduce((n,v,i)=>n+v*b[i],0);
  function crossPortal(from,to) {
    const portal=world().portal;
    if (!portal) return false;
    const outward=normalOf(portal);
    const tangent=[-outward[1],outward[0],0];
    const side0=dot(diff(from,portal.center),outward), side1=dot(diff(to,portal.center),outward);
    if (side0>.03 || side1<0 || side1<=side0) return false;
    const contact=add(from,scale(diff(to,from),clamp(-side0/(side1-side0),0,1)));
    const across=dot(diff(contact,portal.center),tangent);
    if (Math.abs(across)>portal.width*.5-.14 || Math.abs(contact[2]-portal.center[2])>.65) return false;
    const slug=activeSlug==="hall"?"park":"hall";
    const dest=data[slug].portal, exit=normalOf(dest);
    const destTangent=[exit[1],-exit[0],0];
    const foot=add(add(dest.center,scale(exit,-1.1)),scale(destTangent,clamp(across,-dest.width*.43,dest.width*.43)));
    const oldYaw=Math.atan2(outward[1],outward[0]), yaw=Math.atan2(-exit[1],-exit[0])+walker.yaw-oldYaw;
    changeWorld(slug,{foot,yaw,pitch:walker.pitch});
    return true;
  }
  // Index static collision volumes locally, independent of the mesh quality.
  // Use small sweeps even on low frame rates, with sliding along the free axis.
  const airCells=new WeakMap();
  function airContacts(spec,point) {
    if(!spec.flightBounds?.length)return [];
    let index=airCells.get(spec);
    const key=(x,y)=>Math.floor(x/12)*4096+Math.floor(y/12);
    if(!index) {
      index=new Map();
      for(const box of spec.flightBounds) {
        for(let i=Math.floor((box[0]-.15)/12);i<=Math.floor((box[3]+.15)/12);i++)
          for(let j=Math.floor((box[1]-.15)/12);j<=Math.floor((box[4]+.15)/12);j++){
            const cell=i*4096+j;
            if(!index.has(cell))index.set(cell,[]);
            index.get(cell).push(box);
          }
      }
      airCells.set(spec,index);
    }
    return index.get(key(point[0],point[1]))||[];
  }
  function airStep(spec,eye,delta){
    if(!spec.flightBounds?.length)return add(eye,delta);
    const pos=eye.slice();
    const insideBox=(p,b)=>p[0]>b[0]-.13&&p[0]<b[3]+.13&&
      p[1]>b[1]-.13&&p[1]<b[4]+.13&&p[2]>b[2]-.13&&p[2]<b[5]+.13;
    const steps=Math.max(1,Math.ceil(Math.hypot(...delta)/.115));
    for(let k=0;k<steps;k++)for(let axis=0;axis<3;axis++){
      if(!delta[axis])continue;
      const next=pos.slice();
      next[axis]+=delta[axis]/steps;
      // A saved viewpoint inside an approximate volume must still be able to exit.
      if(!airContacts(spec,next).some(box=>insideBox(next,box)&&!insideBox(pos,box)))
        pos[axis]=next[axis];
    }
    return pos;
  }
  function stepMotion(dt) {
    if (switching || liftMoving || dialogOpen() || !active || mode==="orbit") return;
    if (waterTravel.update(dt,keys,options.speed)) return;
    let advance=Number(keys.has("w")||keys.has("arrowup"))-Number(keys.has("s")||keys.has("arrowdown"));
    let strafe=Number(keys.has("d")||keys.has("arrowright"))-Number(keys.has("a")||keys.has("arrowleft"));
    let rise=Number(keys.has("e"))-Number(keys.has("q"));
    if (!advance && !strafe && (!rise || mode==="walk")) return;
    const state=mode==="walk"?walker:fly;
    const f=fromYaw(state.yaw,mode==="fly"?state.pitch:0);
    const r=fromYaw(state.yaw-Math.PI/2);
    const direction=norm(add(add(scale(f,advance),scale(r,strafe)),[0,0,mode==="fly"?rise:0]));
    const movement=scale(direction,dt*options.speed*(keys.has("shift")?1.70:1)*(mode==="fly"?3.4:1));
    if (mode==="fly") {
      fly.eye=airStep(world(),fly.eye,movement);
      for(let i=0;i<2;i++) fly.eye[i]=clamp(fly.eye[i],-430,430);
      const [low,high]=world().render.flyZ || [.3,270];
      fly.eye[2]=clamp(fly.eye[2],low,high);
    } else {
      const steps=Math.max(1,Math.ceil(Math.hypot(...movement)/.105));
      const one=scale(movement,1/steps);
      for(let i=0;i<steps;i++){
        const from=walker.foot, proposed=add(from,one);
        if(crossPortal(from,proposed))return;
        for(const wx of [proposed,[proposed[0],from[1],from[2]],[from[0],proposed[1],from[2]]]){
          const floor=findSupport(world(),wx,from[2]);
          if(floor===null)continue;
          walker.foot=[wx[0],wx[1],floor];
          break;
        }
        if(walker.foot===from)break;
      }
      const onStation=Boolean(currentStation());
      if (onStation && !insideStation) chooseDestination();
      insideStation=onStation;
    }
    touch();
  }
  function mapCamera(cam) {
    const map=$("minimap"), ctx=map.getContext("2d"), {width:w,height:h}=map;
    const south=world().district && cam.eye[0]>40 && cam.eye[1]<-105;
    const [x0,y0,x1,y1]=south ? world().district.map : (placeRoom()?.map || world().render.map);
    const size=Math.min((w-20)/(x1-x0),(h-19)/(y1-y0));
    const project=([x,y]) => [
      (x-(x0+x1)/2)*size + w/2,
      -((y-(y0+y1)/2)*size) + h/2,
    ];
    ctx.clearRect(0,0,w,h);
    for(const surface of world().nav) {
      ctx.beginPath();
      surface.polygon.forEach((xy,i)=>{const p=project(xy); if (i) ctx.lineTo(...p); else ctx.moveTo(...p);});
      ctx.closePath();
      ctx.fillStyle=surface.origin[2]>10?"#d2d7aa82":"#8bafa086";
      ctx.fill();
    }
    const lift=world().lift;
    if (lift?.stops?.length) {
      const [x,y]=project(lift.stops[0].center);
      ctx.fillStyle="#6ddecb";
      ctx.fillRect(x-3.5,y-3.5,7,7);
      ctx.font="13px sans-serif";
      ctx.lineWidth=3;
      ctx.strokeStyle="#132c29";
      ctx.strokeText("电梯",x+6,y+4);
      ctx.fillStyle="#dcfff2";
      ctx.fillText("电梯",x+6,y+4);
    }
    if (lookout) {
      const [x,y]=project(lookout.foot);
      ctx.fillStyle="#e5f0cf";
      ctx.beginPath();
      ctx.moveTo(x,y-5); ctx.lineTo(x+5,y); ctx.lineTo(x,y+5); ctx.lineTo(x-5,y);
      ctx.closePath();
      ctx.fill();
    }
    if (world().portal) {
      const [px,py]=project(world().portal.center);
      ctx.fillStyle="#f4c17a";
      ctx.beginPath();
      ctx.arc(px,py,4.5,0,Math.PI*2);
      ctx.fill();
    }
    if (travelPad()) {
      const [x,y]=project(travelPad().center);
      ctx.fillStyle="#8de2cf";
      ctx.beginPath();
      ctx.moveTo(x,y-5);ctx.lineTo(x+5,y);ctx.lineTo(x,y+5);ctx.lineTo(x-5,y);
      ctx.fill();
    }
    const position=mode==="walk"?walker.foot:cam.eye;
    let [cx,cy]=project(position);
    cx=clamp(cx,8,w-8);
    cy=clamp(cy,8,h-8);
    const yaw=mode==="walk"?walker.yaw:toYawPitch(cam.eye,cam.target)[0];
    ctx.save();
    ctx.translate(cx,cy);
    ctx.rotate(-yaw);
    ctx.fillStyle="#fff7df";
    ctx.beginPath();
    ctx.moveTo(8,0);
    ctx.lineTo(-4,-4);
    ctx.lineTo(-2,0);
    ctx.lineTo(-4,4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  function currentLiftStop() {
    if (mode!=="walk" || switching || liftMoving) return null;
    const lift=world()?.lift;
    if (!lift) return null;
    const [x,y,z]=walker.foot;
    return lift.stops.find(stop=>Math.abs(stop.center[2]-z)<.65
      && Math.hypot(stop.center[0]-x,stop.center[1]-y)<=lift.radius) || null;
  }
  function currentStation(allowSwitch=false) {
    if (mode!=="walk" || (switching && !allowSwitch) || liftMoving) return null;
    const station=travelPad();
    if (!station) return null;
    const [x,y,z]=diff(walker.foot,station.center);
    return Math.hypot(x,y)<=station.reach && Math.abs(z)<.42 ? station : null;
  }
  function chooseDestination() {
    const station=currentStation(), dialog=$("station-dialog");
    if (!station || dialog.open || $("lift-dialog").open) return;
    exitFreeLook();
    insideStation=true;
    const choices=$("station-destinations");
    choices.replaceChildren();
    $("station-location").textContent=`当前在${placeRoom()?.label || world().render.label}，请选择去处。`;
    const captions={city:"城东幕墙楼内",park:"南侧入口",underwater:"水下接引厅",hall:"临水岸台"};
    for (const slug of station.destinations) {
      const room=slug==="city" ? cityRoom() : null;
      const next=room?data.park:data[slug];
      if (!next) continue;
      const button=document.createElement("button"), detail=document.createElement("span");
      button.type="button";
      button.dataset.destination=slug;
      button.textContent=room?.label || next.render.label;
      detail.textContent=captions[slug];
      button.append(detail);
      button.onclick=()=>{
        if (!currentStation()) return;
        const point=room?.arrival || next.station?.arrival || next.spawn;
        const supported=findSupport(next,point,point[2],.50);
        if (supported===null) {
          $("station-location").textContent="该目的地的传送落脚点暂不可通行。";
          return;
        }
        dialog.close();
        changeWorld(slug,{foot:[point[0],point[1],supported],yaw:next.station?.yaw??defaultYaw(next),pitch:.015});
      };
      choices.append(button);
    }
    dialog.showModal();
  }
  function chooseFloor() {
    const current=currentLiftStop();
    if (!current) return;
    exitFreeLook();
    const lift=world().lift, ground=lift.stops[0].center[2];
    active.liftZ=current.center[2]-ground;
    touch();
    const list=$("lift-stops");
    list.replaceChildren();
    $("lift-location").textContent="当前在"+current.label;
    for (const stop of world().lift.stops) {
      const button=document.createElement("button");
      button.type="button";
      button.textContent=stop.label+" · "+stop.center[2].toFixed(2)+" m";
      button.disabled=stop===current;
      button.onclick=async()=>{
        if (!currentLiftStop() || stop===current) return;
        const floor=findSupport(world(),stop.center,stop.center[2],.48);
        if (floor===null) {
          $("lift-location").textContent="该层落脚平台暂不可通行";
          return;
        }
        const origin=activeSlug, scene=active, transition=$("transition");
        liftMoving=true;
        scene.liftMoving=true;
        $("lift-dialog").close();
        $("lift-call").hidden=true;
        transition.classList.add("cover");
        try {
          await new Promise(resolve=>setTimeout(resolve,180));
          if (activeSlug!==origin || mode!=="walk") return;
          const [cx,cy]=lift.carCenter, bottom=current.center[2];
          walker={foot:[cx,cy,bottom],yaw:current.yaw??0,pitch:0};
          transition.classList.remove("cover");
          const started=performance.now(), duration=700+Math.abs(floor-bottom)*69;
          while (activeSlug===origin && mode==="walk") {
            const t=clamp((performance.now()-started)/duration,0,1);
            const z=bottom+(floor-bottom)*(t*t*(3-2*t));
            scene.liftZ=z-ground;
            walker.foot=[cx,cy,z];
            touch();
            if(t===1) break;
            await nextFrame();
          }
          if (activeSlug!==origin || mode!=="walk") return;
          scene.liftZ=floor-ground;
          transition.classList.add("cover");
          await new Promise(resolve=>setTimeout(resolve,150));
          if (activeSlug!==origin || mode!=="walk") return;
          walker={foot:[stop.center[0],stop.center[1],floor],yaw:stop.yaw??0,pitch:0};
          stage.dataset.lift=stop.label;
        } finally {
          transition.classList.remove("cover");
          scene.liftMoving=false;
          liftMoving=false;
          touch();
          canvas.focus({preventScroll:true});
        }
      };
      list.append(button);
    }
    $("lift-dialog").showModal();
  }
  function updateReadout(cam) {
    waterTravel.refresh();
    $("lift-call").hidden=!currentLiftStop();
    $("station-call").hidden=!currentStation();
    $("lookout").disabled=switching || liftMoving || !active;
    $("coordinates").textContent=cam.eye.map(value=>value.toFixed(2)).join(", ");
    const groups=active?active.solid.length+active.glass.length+active.water.length:0;
    $("performance").textContent=`${fps} FPS　${groups} 组网格`;
    if (options.map) mapCamera(cam);
    const portal=world().portal, station=travelPad();
    const distance=portal?Math.hypot(...diff(walker.foot,portal.center)):Infinity;
    const stationDistance=station?Math.hypot(...diff(walker.foot,station.center)):Infinity;
    const destination=activeSlug==="hall"?"风息公园":"龙游会馆";
    $("portal-hint").textContent=mode==="walk" && distance<15
      ? (distance<4?`沿黄木通道前行，进入${destination}`:`黄木通道　${Math.round(distance)} 米`)
      : mode==="walk" && stationDistance>=3 && stationDistance<32
        ? `莲心传送阵　${Math.round(stationDistance)} 米` : "";
  }
  function frame(ms) {
    requestAnimationFrame(frame);
    if (!data || $("game").inert) return;
    const elapsed=lastTime ? Math.max(0,(ms-lastTime)/1000) : 0;
    lastTime=ms;
    if (document.hidden) return;
    stepMotion(Math.min(elapsed,.055));
    const cam=getCamera();
    let changed=dirty;
    if (renderer && active && !switching) {
      const resize=renderer.resize(active.original);
      const resources=renderer.resourceVersion!==lastResource;
      const park=activeSlug==="park";
      const playing=park && options.motion && !parkFixed;
      if (playing) parkTime+=Math.min(elapsed,.18);
      const animated=playing && ms-lastDraw>=(handheld?64:renderer.reducedParticles?48:32);
      const water=(!park || !parkFixed) && !renderer.software && active.water.length && ms-lastDraw>250 && document.hasFocus();
      const swimming=activeSlug==="underwater" && options.motion && ms-lastDraw>=(renderer.reducedParticles?115:62);
      if (dirty || resize || resources || water || animated || swimming) {
        const animation=park ? {enabled:options.motion || parkFixed,time:parkTime,fixed:parkFixed} : null;
        renderer.render(active,cam.eye,cam.target,options,ms/1000,animation);
        lastResource=renderer.resourceVersion;
        lastDraw=ms;
        rendered++;
        fpsCounter++;
        changed=true;
        dirty=false;
      }
    }
    if (ms-fpsStart>=1000) {
      fps=Math.round(fpsCounter*1000/Math.max(1000,ms-fpsStart));
      fpsStart=ms;
      fpsCounter=0;
    }
    if ((changed && ms-lastUI>=95) || ms-lastUI>900) {
      lastUI=ms;
      updateReadout(cam);
    }
  }

  function applyZoom(factor) {
    if (mode==="orbit") orbit.distance=clamp(orbit.distance*factor,.36,420);
    else setFov(degrees(2*Math.atan(Math.tan(radians(options.fov)/2)*factor)));
    touch();
  }
  function rotate(dx,dy) {
    const zoom=mode==="orbit"?1:clamp(options.fov/fovPreference,.40,1.28);
    const factor=(mode==="orbit"?.0065:.0049)*options.turn/100*zoom;
    if (mode==="orbit") {
      orbit.yaw-=dx*factor;
      orbit.pitch=clamp(orbit.pitch+dy*factor,Math.min(-1.44,orbit.pitch),Math.max(1.53,orbit.pitch));
    } else {
      const state=mode==="walk"?walker:fly;
      state.yaw-=dx*factor;
      state.pitch=clamp(state.pitch-dy*factor*.86,-1.43,1.43);
    }
    touch();
  }
  canvas.addEventListener("pointerdown",event=> {
    if (event.pointerType==="touch" || looking || drag || (event.button!==0 && event.button!==2)) return;
    if (event.button===2) event.preventDefault();
    dragged=false;
    canvas.setPointerCapture(event.pointerId);
    canvas.focus({preventScroll:true});
    drag={id:event.pointerId,x:event.clientX,y:event.clientY};
  });
  canvas.addEventListener("pointermove",event=> {
    if (drag?.id!==event.pointerId) return;
    const dx=event.clientX-drag.x, dy=event.clientY-drag.y;
    if (!dragged && Math.hypot(dx,dy)<3) return;
    dragged=true;
    rotate(dx,dy);
    drag.x=event.clientX;
    drag.y=event.clientY;
  });
  const release=event=>{ if (drag?.id===event.pointerId) drag=null; };
  ["pointerup","pointercancel","lostpointercapture"].forEach(name=>canvas.addEventListener(name,release));
  canvas.addEventListener("contextmenu",event=>event.preventDefault());
  canvas.addEventListener("click",event=>{
    if (!dragged) enterFreeLook(event);
    dragged=false;
  });
  document.addEventListener("pointerlockchange",()=>{
    if (!mouseLocked() || !looking) exitFreeLook();
  });
  document.addEventListener("mousemove",event=>{
    if (!looking || switching || (!mouseLocked() && event.target!==canvas)) return;
    rotate(clamp(event.movementX,-90,90),clamp(event.movementY,-90,90));
  });

  function touchInput(event) {
    event.preventDefault();
    const touches=event.targetTouches, a=touches[0], b=touches[1];
    if (a && b) {
      const distance=Math.max(1,Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY));
      touchPoint=null;
      if (!pinch || pinch.mode!==mode) {
        pinch={mode,distance,value:mode==="orbit"?orbit.distance:options.fov};
        return;
      }
      const ratio=pinch.distance/distance;
      if (mode==="orbit") orbit.distance=clamp(pinch.value*ratio,.36,420);
      else setFov(degrees(2*Math.atan(Math.tan(radians(pinch.value)/2)*ratio)));
      touch();
      return;
    }
    pinch=null;
    if (a && touchPoint?.id===a.identifier)
      rotate(a.clientX-touchPoint.x,a.clientY-touchPoint.y);
    touchPoint=a?{id:a.identifier,x:a.clientX,y:a.clientY}:null;
  }
  ["touchstart","touchmove","touchend","touchcancel"].forEach(name=>
    canvas.addEventListener(name,touchInput,{passive:false}));
  canvas.addEventListener("wheel",event=> {
    event.preventDefault();
    const delta=event.deltaY*(event.deltaMode===1?18:event.deltaMode===2?150:1);
    applyZoom(Math.exp(clamp(delta,-230,230)*(event.ctrlKey?.012:.0023)));
  },{passive:false});
  let gestureScale=1;
  canvas.addEventListener("gesturestart",event=>{event.preventDefault();gestureScale=1;},{passive:false});
  canvas.addEventListener("gesturechange",event=>{
    event.preventDefault();
    if (!pinch && event.scale>0) applyZoom(gestureScale/event.scale);
    gestureScale=event.scale;
  },{passive:false});
  canvas.addEventListener("gestureend",event=>event.preventDefault(),{passive:false});

  window.addEventListener("keydown",event=> {
    if (event.key==="Escape" && looking) {
      exitFreeLook();
      return;
    }
    if (dialogOpen() || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
    if (event.key==="Enter" && !event.repeat) {
      if (waterTravel.primary()) {event.preventDefault();return;}
      if (currentStation()) {
        event.preventDefault();
        chooseDestination();
        return;
      }
      if (currentLiftStop()) {
        event.preventDefault();
        chooseFloor();
        return;
      }
    }
    const key=event.key.toLowerCase();
    if (["w","a","s","d","q","e","arrowup","arrowdown","arrowleft","arrowright","shift"].includes(key)) {
      if(mode!=="orbit") event.preventDefault();
      keys.add(key);
    }
  });
  window.addEventListener("keyup",event=>keys.delete(event.key.toLowerCase()));
  window.addEventListener("blur",()=>{touchPoint=pinch=null;exitFreeLook();});
  document.addEventListener("visibilitychange",()=>{
    lastTime=0;
    if (!document.hidden) touch();
  });
  window.addEventListener("hashchange",()=>{
    pendingParkLink=linkedParkView();
    applyParkLink();
  });
  motionPreference.addEventListener("change",event=>{
    if (motionOverride) return;
    options.motion=!event.matches;
    $("park-motion").checked=options.motion;
    touch();
  });
  for (const b of document.querySelectorAll("[data-hold]")) {
    b.addEventListener("pointerdown",event=>{
      event.preventDefault();
      b.setPointerCapture(event.pointerId);
      keys.add(b.dataset.hold);
    });
    ["pointerup","pointercancel","lostpointercapture"].forEach(name=>b.addEventListener(name,()=>keys.delete(b.dataset.hold)));
  }

  document.querySelectorAll("[data-world]").forEach(button=>button.onclick=()=>changeWorld(button.dataset.world));
  document.querySelectorAll("[data-mode]").forEach(button=>button.onclick=event=>{
    changeMode(button.dataset.mode,button.dataset.mode==="walk" && mode!=="walk");
    enterFreeLook(event);
  });
  document.querySelectorAll("[data-filter]").forEach(button=>button.onclick=()=>{filter=button.dataset.filter;renderGallery();});
  for (const button of $("park-tools").querySelectorAll("[data-season]"))
    button.onclick=()=>setSeason(button.dataset.season);
  $("lookout").onclick=goLookout;
  $("lift-call").onclick=chooseFloor;
  $("lift-close").onclick=()=>$("lift-dialog").close();
  $("station-call").onclick=chooseDestination;
  $("station-dialog").addEventListener("close",()=>{
    touch();
    canvas.focus({preventScroll:true});
  });
  $("reset-view").onclick=()=>changeMode(mode,true);
  $("show-controls").onclick=()=>setPanel(true);
  $("show-views").onclick=()=>setPanel(false);
  $("open-quality").hidden=!edition;
  $("open-quality").onclick=openQuality;
  $("close-quality").onclick=()=>$("quality-dialog").close();
  $("choose-light").onclick=()=>chooseQuality("light");
  $("choose-original").onclick=()=>chooseQuality("original");
  $("retry-original").onclick=()=>originalDownload?.prefetch();
  $("quality-dialog").addEventListener("cancel",event=>{
    if (entered) return;
    event.preventDefault();
    chooseQuality("light");
  });
  $("match-camera").onclick=()=>{
    if (chosen) matchView(chosen);
    $("image-dialog").close();
    if (handheld && !$("workspace").classList.contains("hide-tools")) $("toggle-panel").click();
  };
  $("toggle-panel").onclick=()=>{
    const tools=$("workspace");
    const hide=tools.classList.toggle("hide-tools");
    $("toggle-panel").setAttribute("aria-expanded",String(!hide));
    if (!hide && world()) renderGallery();
    touch();
  };
  $("fullscreen").onclick=async ()=>{
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (handheld) await requestLandscape();
      else await stage.requestFullscreen?.();
    } catch {}
  };
  $("enter-landscape").onclick=requestLandscape;
  $("retry-load").onclick=()=>initialError?location.reload():retry?.();
  $("retry-frost").onclick=loadWinter;
  portrait.addEventListener("change",updateOrientation);
  canvas.addEventListener("webglcontextlost",event=>{
    event.preventDefault();
    active=null;
    latestResult="context lost";
    initialError=new Error("WebGL context lost");
    setBusy("画面暂时中断，点击重试。",true);
  });
  for(const name of ["fov","speed","turn","exposure"]) {
    $(name).value=options[name];
    const update=()=>{
      options[name]=Number($(name).value);
      $(name+"-value").value=options[name]+({fov:"°",speed:" 米/秒",turn:"%",exposure:" EV"}[name]);
      save();
      touch();
    };
    $(name).addEventListener("input",update);
    update();
  }
  for(const [id,name] of [["fog","fog"],["textures","textures"],["shadows","shadows"],["reflections","reflections"],["show-map","map"]]) {
    $(id).checked=options[name];
    $(id).onchange=()=>{
      options[name]=$(id).checked;
      $("map-box").hidden=!options.map;
      save();
      touch();
    };
  }
  $("map-box").hidden=!options.map;
  $("park-motion").checked=options.motion;
  $("park-motion").onchange=()=>{
    options.motion=$("park-motion").checked;
    motionOverride=true;
    parkFixed=false;
    save();
    touch();
  };
  $("export-camera").onclick=()=>{
    const {eye,target}=getCamera();
    const camera={world:world().render.label,scene:activeSlug,mode,eye,target,unit:"m",axis:"Z up",fovVertical:options.fov,
      lensAt16x9:36/(2*Math.tan(radians(options.fov)/2)*(16/9))};
    if (activeSlug==="park") camera.season=options.season;
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob([JSON.stringify(camera,null,2)],{type:"application/json"}));
    link.download="龙游机位-"+activeSlug+".json";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  };

  function setMotionTime(seconds) {
    if (!Number.isFinite(seconds) || seconds<0 || seconds>86400) return false;
    parkTime=seconds;
    parkFixed=true;
    touch();
    return true;
  }

  window.longyou = Object.freeze({
    status() { return {world:activeSlug,place:activePlace,mode,ready:latestResult==="ready"&&!switching,rendered,
      waterActivity:waterTravel.activity,foot:[...walker.foot],camera:getCamera(),orbitDistance:orbit.distance,fov:options.fov,portal:stage.dataset.crossed,
      season:activeSlug==="park"?options.season:null,error:latestResult!=="ready"?latestResult:"",
      winterReady:Boolean(active?.winterLoaded),landscapeRequired:$("game").inert,fps,
      quality:active ? active.original ? "original" : "light" : null,
      qualityChoice:quality, assetBytes:originalDownload?.bytes||0,
      originalCached:Boolean(originalDownload?.prepared),
      triangles:active ? [...active.solid,...active.glass,...active.water].reduce((sum,p)=>sum+p.count*p.repeat/3,0) : 0,
      patternSize:active?.original ? renderer.originalPatterns?.width : 128,
      canvas:[canvas.width,canvas.height]}; },
    seek(id) {
      const spec=world();
      const view=spec && [...spec.views,...(spec.seasonalViews || []),...(spec.cityRoom?.views || [])].find(view=>view.id===id);
      if (view) matchView(view);
      return Boolean(view);
    },
    setSeason,
    goLookout,
    motion:Object.freeze({
      status() {
        const park=activeSlug==="park" && active?.slug==="park" && !switching;
        const enabled=Boolean(park && (options.motion || parkFixed));
        const effect=enabled ? ({autumn:"leaves",winter:"snow"}[options.season]??null) : null;
        return {time:parkTime,enabled,fixed:parkFixed,playing:enabled && !parkFixed && !document.hidden,effect};
      },
      setTime:setMotionTime,
      async renderAt(seconds,pixels=false) {
        if (document.hidden || switching || active?.slug!=="park" || !setMotionTime(seconds)) return null;
        const before=rendered;
        await nextFrame();
        if (rendered===before || switching || active?.slug!=="park" || !parkFixed || parkTime!==seconds) return null;
        return {time:seconds,frame:rendered,size:[canvas.width,canvas.height],
          ...(pixels?{png:canvas.toDataURL("image/png")}:{})};
      },
      play() {
        parkFixed=false;
        touch();
        return options.motion;
      },
    }),
  });

  pendingParkLink=linkedParkView();
  if (!data) setBusy("场景清单下载失败，可重试。",true);
  else if (!quality) {
    const spec=data[pendingParkLink?"park":"hall"];
    $("backdrop").style.backgroundImage='url("'+imageUrl(spec.views.find(v=>v.entry)||spec.views[0],true)+'")';
    setBusy("");
  }
  updateOrientation();
  requestAnimationFrame(frame);

  function enhance() {
    // Start optional material detail after the first world can be explored.
    const script=document.createElement("script");
    script.src="assets/surface-maps.js";
    script.fetchPriority="low";
    script.onload=()=>renderer.loadPatterns(window.SURFACE_MAPS || []);
    document.head.append(script);
  }
})();
