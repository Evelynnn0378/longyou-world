"use strict";

const SHELL="longyou-world-shell-v2";
const IMAGES="longyou-world-images-v1";
const scope=new URL(self.registration.scope);
const shell=["./",...['style.css','scene-data.js','renderer.js','original.js','app.js'].map(name=>"assets/"+name+"?v=2")];

self.addEventListener("install",event=>{
  event.waitUntil(caches.open(SHELL).then(cache=>cache.addAll(shell)).then(()=>self.skipWaiting()));
});
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));

async function shellResponse(request, isPage) {
  const cache=await caches.open(SHELL);
  const key=isPage ? scope.href : request;
  const cached=await cache.match(key);
  try {
    const response=await fetch(request,cached?{signal:AbortSignal.timeout(5500)}:{});
    if (response.ok) await cache.put(key,response.clone()).catch(()=>{});
    return response;
  } catch {
    return cached || Response.error();
  }
}
async function imageResponse(request) {
  const cache=await caches.open(IMAGES);
  const cached=await cache.match(request);
  if (cached) return cached;
  const response=await fetch(request);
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
    event.respondWith(shellResponse(request,true));
  else if (/^(?:models\/textures|preview|gallery)\/[^/]+\.webp$/.test(path) ||
           path==="assets/font/LongyouSong.woff2" || path==="assets/hall-sky.webp")
    event.respondWith(imageResponse(request));
  else if (/^assets\/(?:style\.css|(?:app|renderer|scene-data|original|surface-maps)\.js)$/.test(path))
    event.respondWith(shellResponse(request,false));
});
