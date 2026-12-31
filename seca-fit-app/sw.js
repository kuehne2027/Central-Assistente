const V="secafit-app-v6";const SHELL=["./","index.html","manifest.json","icon-192.png","icon-512.png"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(SHELL)));self.skipWaiting()});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))));self.clients.claim()});
self.addEventListener("fetch",e=>{const r=e.request;if(r.method!=="GET"||r.headers.get("range"))return;
  if(r.mode==="navigate"){e.respondWith(fetch(r).then(x=>{caches.open(V).then(c=>c.put("index.html",x.clone()));return x}).catch(()=>caches.match("index.html")));return}
  e.respondWith(caches.match(r).then(m=>m||fetch(r).then(x=>{if(x.ok&&!/\.mp4$/.test(new URL(r.url).pathname))caches.open(V).then(c=>c.put(r,x.clone()));return x})))});
