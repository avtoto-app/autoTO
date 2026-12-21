const C='autoto-v50',FILES=['./','index.html','cars.js','manifest.webmanifest','icon-192.png','icon-512.png','diagnostics.js','images/car-cover.png','images/kia-cerato-2012.png','images/cerato-cutouts/cerato-silver.png','images/cerato-cutouts/cerato-white.png','images/cerato-cutouts/cerato-gray.png','images/brands/kia.svg','images/brands/bmw.svg','images/brands/mercedes-benz.svg','images/brands/mazda.svg','images/brands/aston-martin.svg','images/brands/hyundai.svg'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>Promise.all(FILES.map(f=>c.add(f).catch(()=>{})))).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET')return;
  const u=new URL(e.request.url);
  const local=u.origin===self.location.origin;
  const logo=(u.hostname==='cdn.jsdelivr.net'&&u.pathname.startsWith('/gh/filippofilip95/car-logos-dataset@v2.8.0/logos/optimized/'))||(u.hostname==='raw.githubusercontent.com'&&u.pathname.startsWith('/cardog-ai/icons/'))||(u.hostname==='cdn.jsdelivr.net'&&u.pathname.startsWith('/gh/vehiclespecs/brand-logos@'))||(u.hostname==='upload.wikimedia.org'&&u.pathname==='/wikipedia/commons/d/da/Haval_2023_logo.svg');
  if(logo){
    e.respondWith(caches.open(C).then(async c=>{
      const hit=await c.match(e.request);if(hit)return hit;
      const r=await fetch(e.request);if(r.ok||r.type==='opaque')await c.put(e.request,r.clone());return r;
    }).catch(()=>caches.match(e.request)));
    return;
  }
  if(!local)return;
  const imageAsset=/\.(?:png|jpe?g|webp|svg)$/i.test(u.pathname);
  if(imageAsset){
    e.respondWith(caches.open(C).then(async c=>{
      const hit=await c.match(e.request);if(hit)return hit;
      const r=await fetch(e.request);if(r.ok)await c.put(e.request,r.clone());return r;
    }).catch(()=>caches.match(e.request).then(hit=>hit||Response.error())));
    return;
  }
  e.respondWith(fetch(e.request,{cache:'no-store'}).then(r=>{if(r.ok){const c=r.clone();caches.open(C).then(x=>x.put(e.request,c))}return r}).catch(()=>caches.match(e.request).then(hit=>{
    if(hit)return hit;
    if(e.request.mode==='navigate')return caches.match('index.html');
    return Response.error();
  })));
});
const db=()=>new Promise((ok,no)=>{const r=indexedDB.open('autoto',1);r.onupgradeneeded=()=>r.result.createObjectStore('s');r.onsuccess=()=>ok(r.result);r.onerror=no});
self.addEventListener('push',e=>{e.waitUntil((async()=>{
  let ev=[];
  try{const d=await db();ev=await new Promise(ok=>{const q=d.transaction('s').objectStore('s').get('ev');q.onsuccess=()=>ok(q.result||[]);q.onerror=()=>ok([])})}catch(x){}
  const due=ev.filter(x=>x.at<=Date.now()&&!x.done);
  if(!due.length)return self.registration.showNotification('АвтоТО',{body:'Загляните в приложение: возможно, пора обновить пробег или проверить расходники.',icon:'icon-192.png',tag:'autoto'});
  for(const x of due.slice(0,5))await self.registration.showNotification(x.title,{body:x.body,icon:'icon-192.png',tag:x.id});
  due.forEach(x=>x.done=1);
  try{const d=await db();const t=d.transaction('s','readwrite');t.objectStore('s').put(ev,'ev')}catch(x){}
})())});
