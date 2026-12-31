// 앱 파일을 기기에 담아 두어 인터넷 없이도 열리게 한다. 메모는 여기서 다루지 않는다(localStorage).
// 버전은 build.mjs가 내용에 맞춰 넣는다. 새 버전을 받으면 화면이 스스로 새로 열린다(build.mjs의 swapIn).
const APP = 'memo-app-ffa3fa8b18', FONTS = 'memo-fonts';
const FILES = ['./', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'install.js', 'sync-config.js', 'sync.js', 'firebase-sdk.js'];
const isFont = u => u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com';

self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(APP);
  await c.addAll(FILES.map(f => new Request(f, {cache: 'reload'})));
  await self.skipWaiting();
})()));

self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('memo-app-') && k !== APP) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (isFont(u)) e.respondWith(font(e.request));
  else if (u.href.startsWith(self.registration.scope)) e.respondWith(app(e.request));
});

async function app(req) {
  const c = await caches.open(APP);
  return await c.match(req.mode === 'navigate' ? './' : req, {ignoreSearch: true}) || fetch(req);
}
async function font(req) {
  const c = await caches.open(FONTS), hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) await c.put(req, res.clone());
  return res;
}
