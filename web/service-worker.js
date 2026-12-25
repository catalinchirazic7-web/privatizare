// Service worker minimal: păstrează jocul utilizabil offline după prima încărcare.
// - fișierele aplicației se iau mereu din rețea (cu revalidare); din cache doar când nu e rețea;
// - pagina principală se cere mereu din rețea când există (ca să primești versiunile noi);
// - videourile și Firebase nu se cache-uiesc (sunt mari sau sunt live).
// La o schimbare de cod, mărește VERSION.

const VERSION = 'privatizare-web-v1.21-r2';

// Titlurile scanate sunt folosite la fiecare ofertă, inclusiv în partidele offline.
const TITLE_CARDS = [
  './carti/act_poli_t.webp',
  './carti/act_electromotor_t.webp',
  './carti/act_helicon_t.webp',
  './carti/act_televiziune_t.webp',
  './carti/act_timisoreana_t.webp',
  './carti/act_unirii_t.webp',
  './carti/act_padurea_verde_t.webp',
  './carti/act_lipscani_t.webp',
  './carti/act_maria_t.webp',
  './carti/act_circumvalatiunii_t.webp',
  './carti/act_ohm_t.webp',
  './carti/act_atelier_cfr_t.webp',
  './carti/act_calea_sagului_t.webp',
  './carti/act_piata_romana_t.webp',
  './carti/act_metalo_tim_t.webp',
  './carti/act_piata_victoriei_t.webp',
  './carti/act_taberei_t.webp',
  './carti/act_aviatica_t.webp',
  './carti/act_memorii_t.webp',
  './carti/act_prichindel_t.webp',
  './carti/act_lahovary_t.webp',
  './carti/act_guban_t.webp',
  './carti/act_telefoane_t.webp',
  './carti/act_continental_t.webp',
  './carti/act_celuloza_t.webp',
  './carti/act_dura_t.webp',
  './carti/act_ambasador_t.webp',
];

const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css',
  './css/menus.css?v=1.21-r2',
  './css/phone.css?v=1.21-r2',
  './js/app.js?v=1.21-r2',
  './js/config.js',
  './js/audio.js',
  './js/storage.js',
  './js/core/actions.js',
  './js/core/loans.js',
  './js/core/fiscal.js',
  './js/core/botAI.js',
  './js/core/catalinAI.js',
  './js/core/cards.js',
  './js/core/dice.js',
  './js/core/model.js',
  './js/core/market.js',
  './js/core/matchSummary.js',
  './js/core/rules.js',
  './js/core/turnEngine.js',
  './js/core/turnOrder.js',
  './js/game/orderView.js',
  './js/game/dieView.js',
  './js/game/board.js',
  './js/game/tileFrames.js',
  './js/game/tableSurface.js',
  './js/game/weatherGpu.js',
  './js/game/game.js',
  './js/game/gameScreen.js',
  './js/game/visuals.js',
  './js/game/propertyStories.js',
  './js/game/propertyCards.js',
  './js/online/controller.js',
  './js/online/events.js',
  './js/online/protocol.js',
  './js/ui/dom.js',
  './js/ui/display.js',
  './js/ui/install.js',
  './js/ui/menus.js',
  './data/board.json',
  './data/board_new.json',
  './img/tabla_noua.webp',
  './data/marea.json',
  './data/national.json',
  './assets/tabla-nationala.webp',
  './assets/anotimpuri.webp',
  './assets/particule.webp',
  './assets/miniaturi.webp',
  './assets/miniaturi-pioni.webp',
  './assets/miniaturi-atelier.webp',
  './assets/miniaturi-oras.webp',
  './assets/miniaturi-uzine.webp',
  './assets/miniaturi-national.webp',
  './img/bill_100.webp',
  './assets/embleme-nationale.svg',
  './assets/sigla-nationala.svg',
  './assets/tabla-marea-privatizare.webp',
  ...TITLE_CARDS,
  './carti/act_continental_a1.webp',
  './data/actions.json',
  './data/cards.json',
  './img/logo_privatizare.webp',
  './img/deck_back_loto.webp',
  './img/deck_back_telex.webp',
  './img/regulament.jpg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-180.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;          // Firebase și CDN-urile: direct din rețea
  if (url.pathname.includes('/media/')) return;             // videourile: direct din rețea

  if (/\/carti\/act_\w+_t\.webp$/.test(url.pathname)) {
    event.respondWith(caches.match(req, { cacheName: VERSION }).then(hit => hit ?? fetch(req)));
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res.ok) {   // o pagină 404/500 nu înlocuiește copia offline bună
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put('./index.html', copy));
          }
          return res;
        })
        .catch(() => caches.match('./index.html')),
    );
    return;
  }

  // rețea întâi (cu revalidare, ca să nu rămână fișiere vechi în cache-ul HTTP); cache doar offline
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req)),
  );
});
