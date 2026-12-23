const CACHE_NAME = 'srt-sync-player';
const APP_FILES = [
  './',
  'css/styles.css',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'manifest.webmanifest',
  'js/storage.js',
  'js/dom.js',
  'js/srt.js',
  'js/subtitle-formats.js',
  'js/point-map.js',
  'js/audio-features.js',
  'js/ac3.js',
  'js/eac3.js',
  'js/aligner.js',
  'js/matroska.js',
  'js/mp4.js',
  'js/audio-reader.js',
  'js/tracks.js',
  'js/sync.js',
  'js/cue-list.js',
  'js/review.js',
  'js/appearance.js',
  'js/playback.js',
  'js/main.js',
  'js/install.js',
];

async function fetchAndStore(request) {
  const response = await fetch(request, { cache: 'no-cache' });
  if (response.ok) {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_FILES)));
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith(
    fetchAndStore(request).catch(async () => {
      const cached = await caches.match(request, { ignoreSearch: true });
      return cached ?? (request.mode === 'navigate' ? caches.match('./') : Response.error());
    }),
  );
});
