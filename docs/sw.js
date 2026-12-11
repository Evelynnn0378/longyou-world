"use strict";

const SHELL="longyou-world-shell-v6";
const IMAGES="longyou-world-images-v1";
const scope=new URL(self.registration.scope);
const shell=["./",...['style.css','scene-data.js','renderer.js','original.js','water-travel.js','app.js'].map(name=>"assets/"+name+"?v=6")];

const isLightModel=path=>path.startsWith('models/')&&!path.startsWith('models/original/')&&path.endsWith('.bin');
const isMirrored=path=>isLightModel(path)||/^(?:assets\/[^?]+|models\/textures\/[^/]+\.webp|preview\/[^/]+\.webp)$/.test(path);

const mirrorRoot='https://gcore.jsdelivr.net/gh/Evelynnn0378/longyou-world-web-assets@d014e7af1bef914a4d193fffed88db1dae2b7ed8/docs/';
let mirrorRetryAt=0;
async function fetchAsset(request, path) {
  if (scope.hostname!=="evelynnn0378.github.io"||!mirrorRoot||!isMirrored(path)||Date.now()<mirrorRetryAt||request.headers.has('range')) return fetch(request);
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),3000);
  try {
    const response=await fetch(new URL(path,mirrorRoot),{
      signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer'
    });
    if (response.ok) {
      // Send a same-origin response to keep relative CSS URLs, WebGL images and cache keys intact.
      const type=response.headers.get('content-type')||'application/octet-stream';
      return new Response(response.body,{headers:{'Content-Type':type}});
    }
    response.body?.cancel().catch(()=>{});
    if (response.status>=500) mirrorRetryAt=Date.now()+15000;
  } catch {
    mirrorRetryAt=Date.now()+15000;
  } finally {
    clearTimeout(timer);
  }
  return fetch(request);
}

self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));

let warming;
self.addEventListener("message",event=>{
  if (event.data!=="warm-shell") return;
  warming??=caches.open(SHELL).then(cache=>Promise.all(shell.map(async path=>{
    const key=new URL(path,scope);
    if (await cache.match(key)) return;
    const request=new Request(key);
    const response=await fetchAsset(request,key.pathname.slice(scope.pathname.length));
    if (response.ok) await cache.put(key,response);
  }))).catch(()=>{}).finally(()=>{warming=null});
  event.waitUntil(warming);
});

async function shellResponse(request, isPage, path) {
  const cache=await caches.open(SHELL);
  const key=isPage ? scope.href : request;
  const cached=await cache.match(key);
  if (cached&&!isPage) return cached;
  try {
    const response=isPage
      ? await fetch(request,{cache:"no-cache",signal:cached?AbortSignal.timeout(5500):undefined})
      : await fetchAsset(request,path);
    if (isPage && cached && response.status>=500) return cached;
    if (response.ok) await cache.put(key,response.clone()).catch(()=>{});
    return response;
  } catch {
    return cached || Response.error();
  }
}
async function imageResponse(request,path) {
  const cache=await caches.open(IMAGES);
  const cached=await cache.match(request);
  if (cached) return cached;
  const response=await fetchAsset(request,path);
  if (response.ok) {
    await cache.put(request,response.clone()).catch(()=>{});
    const keys=await cache.keys();
    if (keys.length>96) await cache.delete(keys[0]);
  }
  return response;
}
self.addEventListener("fetch",event=>{
  const {request}=event, url=new URL(request.url);
  if (request.method!=="GET" || url.origin!==scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const path=url.pathname.slice(scope.pathname.length);
  if (request.mode==="navigate" && (path==="" || path==="index.html"))
    event.respondWith(shellResponse(request,true,path));
  else if (/^(?:models\/textures|preview|gallery)\/[^/]+\.webp$/.test(path) ||
           path==="assets/font/LongyouSong.woff2" || path==="assets/hall-sky.webp")
    event.respondWith(imageResponse(request,path));
  else if (isLightModel(path))
    event.respondWith(fetchAsset(request,path));
  else if (/^assets\/(?:style\.css|(?:app|renderer|scene-data|original|water-travel|surface-maps)\.js)$/.test(path))
    event.respondWith(shellResponse(request,false,path));
});
