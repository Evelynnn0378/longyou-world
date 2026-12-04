"use strict";

(() => {
  const {fetchChunk,decodePack}=window.LongyouRenderer;
  const cacheName="longyou-world-original-v1";

  class OriginalDownloads {
    constructor(edition, changed) {
      this.edition=edition;
      this.changed=changed;
      this.controller=new AbortController();
      this.signal=this.controller.signal;
      this.pending=new Map();
      this.received=new Map();
      this.cached=new Set();
      this.bytes=0;
      this.storageBlocked=false;
      this.error=false;
      this.warming=false;
      this.prepared=false;
      this.cache=this.openCache();
    }

    async openCache() {
      try {
        if (window.caches) return await caches.open(cacheName);
      } catch {}
      this.storageBlocked=true;
      this.changed();
      return null;
    }

    stop() { this.controller.abort(); }

    progress(file, bytes) {
      this.bytes+=bytes-(this.received.get(file)||0);
      this.received.set(file,bytes);
      this.changed();
    }

    get(asset) {
      const {file}=asset;
      if (!this.pending.has(file)) {
        const request=this.read(asset).finally(()=>this.pending.delete(file));
        this.pending.set(file,request);
      }
      return this.pending.get(file);
    }

    async read(asset) {
      const {file,bytes}=asset;
      const cache=await this.cache;
      this.signal.throwIfAborted();
      const stored=await cache?.match(file).catch(()=>null);
      if (stored) {
        const blob=await stored.blob();
        if (blob.size===bytes) {
          this.cached.add(file);
          this.progress(file,bytes);
          return blob;
        }
        await cache.delete(file).catch(()=>{});
      }
      try {
        const content=await fetchChunk(asset,this.signal,size=>this.progress(file,Math.min(size,bytes)));
        this.signal.throwIfAborted();
        const blob=new Blob([content]);
        if (cache && !this.storageBlocked) {
          try {
            await cache.put(file,new Response(blob));
            this.cached.add(file);
          } catch {
            this.storageBlocked=true;
            this.changed();
          }
        }
        return blob;
      } catch(error) {
        this.progress(file,0);
        throw error;
      }
    }

    async mesh(files) {
      const chunks=await Promise.all(files.map(asset=>this.get(asset)));
      this.signal.throwIfAborted();
      return decodePack(new Blob(chunks).stream());
    }

    async prefetch() {
      const cache=await this.cache;
      if (!cache || this.warming || this.prepared || this.storageBlocked || this.signal.aborted) return;
      this.warming=true;
      this.error=false;
      this.changed();
      const edition=this.edition;
      const files=new Map();
      const add=asset=>files.set(asset.file,asset);
      for (const model of Object.values(edition.models)) {
        for (const asset of Object.values(model.textures)) add(asset);
        for (const mesh of model.meshes) mesh.forEach(add);
      }
      edition.patterns.flat().forEach(add);
      add(edition.sky);
      const remaining=Array.from(files.values()).filter(asset=>!this.cached.has(asset.file)).values();
      const worker=async()=>{
        for (const asset of remaining) {
          if (this.storageBlocked || this.signal.aborted) return;
          try { await this.get(asset); }
          catch {
            if (!this.signal.aborted) this.error=true;
          }
        }
      };
      try {
        await Promise.all([worker(),worker(),worker()]);
        this.prepared=this.cached.size===files.size;
      } finally {
        this.warming=false;
        this.changed();
      }
    }
  }

  window.LongyouOriginalDownloads=OriginalDownloads;
})();
