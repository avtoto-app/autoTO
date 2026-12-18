const C='autoto-v2',FILES=['./','index.html','cars.js','manifest.webmanifest','icon-192.png','images/car-cover.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>Promise.all(FILES.map(f=>c.add(f).catch(()=>{})))).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!=C).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  if(e.request.method!='GET'||!e.request.url.startsWith(self.location.origin))return;
  e.respondWith(fetch(e.request).then(r=>{if(r.ok){const c=r.clone();caches.open(C).then(x=>x.put(e.request,c))}return r}).catch(()=>caches.match(e.request).then(r=>r||caches.match('index.html'))));
});
const db=()=>new Promise((ok,no)=>{const r=indexedDB.open('autoto',1);r.onupgradeneeded=()=>r.result.createObjectStore('s');r.onsuccess=()=>ok(r.result);r.onerror=no});
self.addEventListener('push',e=>{e.waitUntil((async()=>{
  let ev=[];
  try{const d=await db();ev=await new Promise(ok=>{const q=d.transaction('s').objectStore('s').get('ev');q.onsuccess=()=>ok(q.result||[]);q.onerror=()=>ok([])})}catch(x){}
  const due=ev.filter(x=>x.at<=Date.now()&&!x.done);
  if(!due.length)return self.registration.showNotification('АвтоТО',{body:'Загляните в приложение: возможно, пора обновить пробег или проверить расходники.',icon:'icon-192.png',tag:'autoto'});
  for(const x of due.slice(0,5))await self.registration.showNotification(x.title,{body:x.body,icon:'icon-192.png',tag:x.id});
  due.forEach(x=>x.done=1);
  try{const d=await db();d.transaction('s','readwrite').objectStore('s').put(ev,'ev')}catch(x){}
})())});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil(clients.matchAll({type:'window'}).then(l=>l.length?l[0].focus():clients.openWindow('./')))});
