// Offline support: network-first (so updates show up), falls back to cache when offline.
// Everything the game needs is precached on install so it works fully offline.
const CACHE = 'vilai-v11';
const MODELS = ['house', 'city', 'robber', 'sheep', 'pine', 'tree', 'rock', 'cactus', 'harbor'].map(n => `assets/toy/${n}.glb`);
const AV = ['mom', 'papa', 'iw', 'base', 'bank', 'robber'].map(n => `icons/av/${n}.png`);
const THREE_FILES = ['vendor/three/three.module.js', 'vendor/three/three.core.js',
  'vendor/three/addons/loaders/GLTFLoader.js', 'vendor/three/addons/environments/RoomEnvironment.js',
  'vendor/three/addons/geometries/RoundedBoxGeometry.js', 'vendor/three/addons/utils/BufferGeometryUtils.js', 'vendor/three/addons/utils/SkeletonUtils.js'];
const FILES = ['./', 'index.html', 'css/style.css', 'js/main.js', 'js/game.js', 'js/board.js', 'js/ai.js', 'js/review.js',
  'js/render.js', 'js/render3d.js', 'js/audio.js', 'js/rng.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable.png', 'icons/apple-touch-icon.png',
  ...THREE_FILES, ...MODELS, ...AV];
self.addEventListener('install', e => {
  // add one by one so a single missing file does not break the whole install
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(FILES.map(f => c.add(f).catch(() => console.warn('precache miss', f))))));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
