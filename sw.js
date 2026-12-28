// Service worker của trang "Điểm dừng lộ trình".
// 1) Mở được trang khi mất mạng (dùng bản đã lưu lần trước).
// 2) Trên máy có Background Sync (Chrome Android): gửi các điểm đang chờ khi có mạng lại, kể cả khi trang đã đóng.
//    Máy không hỗ trợ: điểm vẫn nằm trên máy và được gửi khi mở lại trang.
const CACHE='cp-shell-v1';
const LIB='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.min.js';
const ROOT=new URL('./',self.location).href, CFG=new URL('config.js',ROOT).href, LIBU=new URL(LIB,ROOT).href;

self.addEventListener('install',ev=>{
  self.skipWaiting();
  ev.waitUntil(caches.open(CACHE).then(c=>Promise.all([ROOT,CFG,LIBU].map(u=>c.add(u).catch(()=>{})))));
});
self.addEventListener('activate',ev=>ev.waitUntil(self.clients.claim()));

// Ưu tiên bản mới trên mạng; mạng hỏng hoặc quá 4 giây thì dùng bản đã lưu
async function netFirst(ev,key){
  const c=await caches.open(CACHE);
  const net=fetch(ev.request).then(async r=>{if(r.ok)await c.put(key,r.clone());return r});
  ev.waitUntil(net.catch(()=>{}));
  const old=await c.match(key);
  if(!old)return net;
  return Promise.race([net.then(r=>r.ok?r:old).catch(()=>old),new Promise(ok=>setTimeout(()=>ok(old),4000))]);
}
async function cacheFirst(key){
  const c=await caches.open(CACHE),old=await c.match(key);if(old)return old;
  const r=await fetch(key);if(r.ok)await c.put(key,r.clone());return r;
}
self.addEventListener('fetch',ev=>{
  if(ev.request.method!=='GET')return;
  const u=ev.request.url.split(/[?#]/)[0];
  if(ev.request.mode==='navigate'&&(u===ROOT||u===ROOT+'index.html'))ev.respondWith(netFirst(ev,ROOT));
  else if(u===CFG)ev.respondWith(netFirst(ev,CFG));
  else if(u===LIBU)ev.respondWith(cacheFirst(LIBU));
});

/* ---- gửi hàng chờ khi trang đã đóng: trang chép hàng chờ sang IndexedDB 'cp-queue' ---- */
const openDb=()=>new Promise((ok,no)=>{
  const r=indexedDB.open('cp-queue',1);
  r.onupgradeneeded=()=>r.result.createObjectStore('q',{keyPath:'id'});
  r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);
});
const readAll=db=>new Promise((ok,no)=>{
  const r=db.transaction('q').objectStore('q').getAll();
  r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);
});
// Không gỡ dòng khỏi hàng chờ ở đây: trang tự dọn khi mở lại. Gửi trùng thì máy chủ trả 409 theo id, không tạo dòng thứ hai.
async function sendQueue(){
  const db=await openDb();
  try{
    const all=await readAll(db),cfg=all.find(x=>x.id==='_cfg');if(!cfg)return;
    const post=async(table,row)=>{
      const c=new AbortController(),t=setTimeout(()=>c.abort(),20000);
      try{
        const r=await fetch(`${cfg.url}/rest/v1/${table}`,{method:'POST',body:JSON.stringify(row),signal:c.signal,
          headers:{apikey:cfg.anonKey,'Content-Type':'application/json',Prefer:'return=minimal'}});
        // lỗi tạm thời: ném lỗi để trình duyệt tự gọi lại sau; 4xx khác: để trang xử lý khi mở lại
        if(r.status>=500||r.status===408||r.status===429)throw new Error('retry '+r.status);
        return r.ok||r.status===409;
      }finally{clearTimeout(t)}
    };
    for(const e of all.filter(x=>x.id!=='_cfg').sort((a,b)=>a.at-b.at)){
      const ok=e.synced||await post('checkpoints',{id:e.id,route:e.route,at:new Date(e.at).toISOString(),day:e.day});
      if(ok&&e.lat!=null)await post('checkpoint_locations',{id:e.id,lat:e.lat,lng:e.lng,acc:e.acc});
    }
  }finally{db.close()}
}
self.addEventListener('sync',ev=>{if(ev.tag==='cp-flush')ev.waitUntil(sendQueue())});
