// Service worker for The Light-Bringer.
// App-shell caching so the game is fully playable offline once visited.
// Bump CACHE when shipping new assets to retire the old cache.
const CACHE = "lightbringer-v126";
// Cache storage is shared by EVERY site on the origin (all of <user>.github.io),
// so only ever touch caches carrying our own prefix — anything else belongs to a
// neighbouring game and deleting it breaks that game's offline play.
const CACHE_PREFIX = "lightbringer-";

const ASSETS = [
  // The class-select hub — the unified front door (root). Network-first like the
  // rest of the shell (see isShell): the freshest code always wins online.
  "./",
  "./index.html",
  // The Sin-Eater's Round — the Litany-line PROTOTYPE the hub links as a rite
  // under trial (SIN_EATER_CONCEPT.md). Code that changes often, so it is
  // network-first like the shells (see isShell).
  "./proto/sineater-proto.html",
  "./proto/litany-sim.mjs",
  // Pentagram — the action-combat spinoff (its own page + module, reusing the
  // same art and cities). Network-first like the rest of the shell (see isShell).
  "./pentagram.html",
  "./pentagram.js",
  "./pentagram.webmanifest",
  // The Necromancer's March — the third sibling spinoff (its own page + module).
  // Shell (network-first via isShell) plus its undead art, which has now shipped.
  // Every file listed must exist in art/ (addAll() rejects the whole install on a
  // single 404) — render still falls back to vector primitives when absent.
  "./necro.html",
  "./necro.js",
  "./necro.webmanifest",
  // The Watcher at the Threshold — the fourth sibling spinoff (Lovecraftian), its own
  // page + module. Shell (network-first via isShell) plus its generated PWA icons:
  // gameplay stays fully procedural, with zero PNGs of its own, so no art is listed
  // here yet (the Watcher/host/ward sprites render from vector primitives until that
  // art ships — add them to this list AND bump CACHE when it does).
  "./eldritch.html",
  "./eldritch.js",
  "./eldritch.webmanifest",
  // Watcher campaign establishing scenes (shown on the picker card; silent-fail),
  // generated zero-dep by tools/gen-eld-art.mjs.
  "./art/place-innsmouth.png",
  "./art/place-dunwich.png",
  "./art/place-kingsport.png",
  "./art/place-rlyeh.png",
  // Watcher branding — PWA icons (a glowing Elder Sign over the threshold),
  // generated zero-dep by tools/gen-eld-icons.mjs. Maskable for adaptive launchers.
  "./icons/eldritch-icon-192.png",
  "./icons/eldritch-icon-512.png",
  "./icons/eldritch-icon-180.png",
  "./icons/eldritch-maskable-512.png",
  // The Moon's Hunger — the fifth sibling spinoff (werewolf), its own page + module.
  // Shell (network-first via isShell) plus its generated gameplay art, which has
  // now shipped: the whole base sprite set and the eight campaign establishing
  // scenes below are produced zero-dep by tools/gen-ww-art.mjs (render still
  // falls back to vector primitives when any are absent).
  "./werewolf.html",
  "./werewolf.js",
  "./werewolf.webmanifest",
  // Werewolf gameplay sprites (tools/gen-ww-art.mjs): the built world, the
  // hero's two forms, and the five roles of the watch.
  "./art/stone.png",
  "./art/cottage.png",
  "./art/cairn.png",
  "./art/cairn-marked.png",
  "./art/cairn-cleansed.png",
  "./art/moonwell.png",
  "./art/wolf-human.png",
  "./art/wolf-beast.png",
  "./art/villager.png",
  "./art/hound.png",
  "./art/knight.png",
  "./art/huntsman.png",
  "./art/friar.png",
  // Werewolf campaign establishing scenes (shown on the picker card; silent-fail).
  "./art/village-thornwick.png",
  "./art/village-greymoor.png",
  "./art/village-hollowby.png",
  "./art/village-wulfmere.png",
  "./art/village-ashthorn.png",
  "./art/village-mirefen.png",
  "./art/village-galehead.png",
  "./art/village-direhollow.png",
  // Werewolf branding — PWA icons (a blood-clawed full moon), generated zero-dep by
  // tools/gen-ww-icons.mjs. Maskable variant for adaptive launchers.
  "./icons/werewolf-icon-192.png",
  "./icons/werewolf-icon-512.png",
  "./icons/werewolf-icon-180.png",
  "./icons/werewolf-maskable-512.png",
  // The Iron Rain — the sixth sibling spinoff (WW2 bomber), its own page + module.
  // Shell only (network-first via isShell): it ships fully procedural, with zero
  // gameplay PNGs of its own, so no art is listed here yet (the bomber/fighter/
  // works sprites render from vector primitives until that art ships — add them to
  // this list AND bump CACHE when it does). Its generated PWA icons DO ship (below).
  "./bomber.html",
  "./bomber.js",
  "./bomber.webmanifest",
  // Bomber campaign establishing scenes (shown on the picker card; silent-fail),
  // generated zero-dep by tools/gen-bomber-art.mjs.
  "./art/theatre-channel.png",
  "./art/theatre-yards.png",
  "./art/theatre-pens.png",
  "./art/theatre-ruhr.png",
  // Bomber branding — PWA icons (a bomber silhouette caught in crossing
  // searchlights), generated zero-dep by tools/gen-bomber-icons.mjs. Maskable
  // variant for adaptive launchers.
  "./icons/bomber-icon-192.png",
  "./icons/bomber-icon-512.png",
  "./icons/bomber-icon-180.png",
  "./icons/bomber-maskable-512.png",
  // Necro sprites (gemini-prompts/necro/*). Universal village fabric: four house
  // states, well, altar, grave + spent, the necromancer, both knight faces, the
  // skeleton minion, and the tiled barricade/causeway terrain. ground.png is
  // shared with the parent and already listed below.
  "./art/house-standing.png",
  "./art/house-desecrated.png",
  "./art/house-totem.png",
  "./art/house-reconsecrated.png",
  "./art/well.png",
  "./art/altar.png",
  "./art/grave.png",
  "./art/grave-spent.png",
  "./art/barricade.png",
  "./art/causeway.png",
  "./art/necromancer.png",
  "./art/knight-guard.png",
  "./art/knight-engage.png",
  "./art/skeleton.png",
  // Per-rite skeleton kinds — each raising-rite calls up its own (brute/wight/
  // revenant); render falls back to the base skeleton when absent.
  "./art/skeleton-brute.png",
  "./art/skeleton-wight.png",
  "./art/skeleton-revenant.png",
  // The priest — the chantry's mana-channelling caster (an enemy of the watch).
  "./art/priest.png",
  // Necro village establishing cards (shown on the picker; silent-fail).
  "./art/village-hollowmere.jpg",
  "./art/village-barrows.jpg",
  "./art/village-aubers.jpg",
  "./art/village-fen.jpg",
  // Necro branding — PWA icons (skull crowned with green flame), maskable, and
  // the title-screen logo emblem (skull in a green raising-pentagram).
  "./icons/necro-icon-192.png",
  "./icons/necro-icon-512.png",
  "./icons/necro-icon-180.png",
  "./icons/necro-maskable-512.png",
  "./art/necro-logo.png",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/maskable-512.png",
  "./icons/icon-180.png",
  "./icons/og-image.jpg",
  "./art/title-backdrop.jpg",
  "./art/keeper-sigil.png",
  // Vigil city establishing scenes (shown on the picker card; silent-fail). The
  // first five are painted jpgs; the Foundry, Bastion and the four Edge-Lands
  // cities are generated zero-dep by tools/gen-pg-art.mjs.
  "./art/city-old.jpg",
  "./art/city-ashfold.jpg",
  "./art/city-drowned.jpg",
  "./art/city-glassworks.jpg",
  "./art/city-vesper.jpg",
  "./art/city-foundry.png",
  "./art/city-bastion.png",
  "./art/city-emberwood.png",
  "./art/city-mistmarket.png",
  "./art/city-windward.png",
  "./art/city-last-vigil.png",
  "./art/fresco-sun.jpg",
  "./art/fresco-mercy.jpg",
  "./art/fresco-star.jpg",
  "./art/fresco-veil.jpg",
  "./art/fresco-press.jpg",
  "./art/fresco-child.jpg",
  "./art/fresco-window.jpg",
  "./art/fresco-carrier.jpg",
  "./art/fresco-city.jpg",
  "./art/fresco-rumor.jpg",
  "./art/fresco-morning.jpg",
  "./art/fresco-lamps.jpg",
  "./art/fresco-secret.jpg",
  "./art/fresco-scratch.jpg",
  "./art/fresco-answer.jpg",
  "./art/fresco-ember.jpg",
  "./art/fresco-twoflames.jpg",
  "./art/texture-vellum.jpg",
  "./art/texture-ink.jpg",
  // Gameplay sprites (see ART_PLAN.md; prompts in gemini-prompts/base/).
  // addAll() rejects the whole install if any listed asset 404s, so every
  // file here must exist in art/ — bump CACHE whenever this list changes.
  "./art/ground.png",
  "./art/dwelling-dark.png",
  "./art/dwelling-lit.png",
  "./art/dwelling-awakened.png",
  "./art/dwelling-snuffed.png",
  "./art/conduit.png",
  "./art/press.png",
  "./art/shrine.png",
  // Live-terrain object states (Burning Vigil): charged conduit, spent press,
  // consecrated shrine. Base sprites; the loader falls back if absent.
  "./art/conduit-charged.png",
  "./art/press-spent.png",
  "./art/shrine-consecrated.png",
  // Tiled terrain (Burning Vigil): walkway lane + fence barricade. The render
  // tiles them when present and falls back to procedural lines when absent.
  "./art/pathway.png",
  "./art/fence.png",
  "./art/keeper-node.png",
  "./art/keeper-patrol.png",
  "./art/player-lantern.png",
  "./art/veil-scar.png",
  "./art/flame-spark.png",
  "./art/rain-overlay.png",
  "./art/wind-overlay.png",
  // Per-city sprite re-skins (spriteFor falls back to the base set when absent).
  // Ashfold: ground + four dwelling states + conduit + press + shrine.
  "./art/ashfold/ground.png",
  "./art/ashfold/dwelling-dark.png",
  "./art/ashfold/dwelling-lit.png",
  "./art/ashfold/dwelling-awakened.png",
  "./art/ashfold/dwelling-snuffed.png",
  "./art/ashfold/conduit.png",
  "./art/ashfold/press.png",
  "./art/ashfold/shrine.png",
  // Glassworks: ground + four dwelling states + conduit + press + shrine.
  "./art/glassworks/ground.png",
  "./art/glassworks/dwelling-dark.png",
  "./art/glassworks/dwelling-lit.png",
  "./art/glassworks/dwelling-awakened.png",
  "./art/glassworks/dwelling-snuffed.png",
  "./art/glassworks/conduit.png",
  "./art/glassworks/press.png",
  "./art/glassworks/shrine.png",
  // The Drowned Quarter: ground + four dwelling states + conduit + press + shrine.
  "./art/drowned/ground.png",
  "./art/drowned/dwelling-dark.png",
  "./art/drowned/dwelling-lit.png",
  "./art/drowned/dwelling-awakened.png",
  "./art/drowned/dwelling-snuffed.png",
  "./art/drowned/conduit.png",
  "./art/drowned/press.png",
  "./art/drowned/shrine.png",
  // Vesper Row: ground + four dwelling states + conduit + press + shrine.
  "./art/vesper/ground.png",
  "./art/vesper/dwelling-dark.png",
  "./art/vesper/dwelling-lit.png",
  "./art/vesper/dwelling-awakened.png",
  "./art/vesper/dwelling-snuffed.png",
  "./art/vesper/conduit.png",
  "./art/vesper/press.png",
  "./art/vesper/shrine.png",
];

// The install is split in two, because addAll() is all-or-nothing and the full
// list is ~305 MB: a single dropped request used to throw away the whole install
// and leave NO offline play. CORE (code, manifests, icons — a few MB) installs
// atomically; the painted art is optional (every sprite has a vector fallback)
// and is filled in file by file afterwards, resuming wherever it left off.
const isArt = (u) => u.startsWith("./art/");
const CORE = ASSETS.filter((u) => !isArt(u));
const ART = ASSETS.filter(isArt);

const ourCaches = async () => (await caches.keys()).filter((k) => k.startsWith(CACHE_PREFIX));

self.addEventListener("install", (event) => {
  event.waitUntil(
    // `cache: "reload"` makes each precache fetch bypass the browser's HTTP
    // cache, so a new SW version stores the freshly-deployed files — not the
    // stale copies the browser may still be holding from before the deploy.
    caches.open(CACHE)
      .then((c) => c.addAll(CORE.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

// Old caches are NOT dropped here: they still hold the art, and serve it offline
// until fillArt() has replaced every file.
self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Every page asks for this on load (and again when a new worker takes over).
self.addEventListener("message", (event) => {
  if (event.data === "fill-art") event.waitUntil(fillArt());
});

let filling = null;
function fillArt() {
  if (!filling) filling = runFill().finally(() => { filling = null; });
  return filling;
}

async function runFill() {
  const cache = await caches.open(CACHE);
  const queue = [];
  for (const u of ART) if (!(await cache.match(u))) queue.push(u);
  const old = (await ourCaches()).filter((k) => k !== CACHE);
  let missed = 0;
  const worker = async () => {
    for (let u = queue.shift(); u; u = queue.shift()) {
      try {
        // "no-cache" revalidates: unchanged art costs a 304, not a re-download.
        const res = await fetch(new Request(u, { cache: "no-cache" }));
        if (!res.ok) { missed++; continue; }
        await cache.put(u, res);
        // Superseded — free the old copy at once so two sets never pile up.
        for (const k of old) await (await caches.open(k)).delete(u);
      } catch { missed++; } // offline or out of quota: the next page load resumes
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (!missed) await Promise.all(old.map((k) => caches.delete(k)));
}

// Look in the current cache first, then in any older one still awaiting its art.
// The query is ignored so a ?duel=<token> link opens its own game offline.
async function fromCache(req) {
  for (const k of [CACHE, ...(await ourCaches()).filter((n) => n !== CACHE)]) {
    const hit = await (await caches.open(k)).match(req, { ignoreSearch: true });
    if (hit) return hit;
  }
  return undefined;
}

// The app shell — the pages and the compiled game modules — is the *code*, and
// it changes on every deploy. Pinning it cache-first means a shipped fix stays
// invisible behind the old cached copy until the cache version retires it (and
// even then only after every tab closes). So the shell is network-first: when
// online the newest code always wins, and the cache is only the offline
// fallback. Everything else (art, icons, fonts) is large and slow-changing, so
// it stays cache-first — that is what makes the game playable offline at all.
function isShell(url) {
  return url.pathname === "/" || url.pathname.endsWith("/") ||
    url.pathname.endsWith("/index.html") ||
    url.pathname.endsWith("/pentagram.html") || url.pathname.endsWith("/pentagram.js") ||
    url.pathname.endsWith("/necro.html") || url.pathname.endsWith("/necro.js") ||
    url.pathname.endsWith("/eldritch.html") || url.pathname.endsWith("/eldritch.js") ||
    url.pathname.endsWith("/werewolf.html") || url.pathname.endsWith("/werewolf.js") ||
    url.pathname.endsWith("/bomber.html") || url.pathname.endsWith("/bomber.js") ||
    url.pathname.endsWith("/proto/sineater-proto.html") || url.pathname.endsWith("/proto/litany-sim.mjs");
}

// A connection that is up but dead (captive portal, one bar of signal) neither
// answers nor fails; past this wait the cached shell is served instead.
const SHELL_TIMEOUT_MS = 3000;

async function store(req, res) {
  if (!res || res.status !== 200 || res.type !== "basic") return;
  const url = new URL(req.url);
  url.search = ""; // one entry per file, not one per duel link
  await (await caches.open(CACHE)).put(url.href, res);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/sw.js")) return; // the Update button's online probe

  if (isShell(url)) {
    // Network-first: freshest code wins; the cache catches us when offline.
    const fresh = fetch(req, { cache: "no-cache" });
    event.waitUntil(fresh.then((res) => store(req, res.clone())).catch(() => {}));
    event.respondWith(shellResponse(req, fresh));
    return;
  }

  // Cache-first for the heavy, stable assets; fall back to the network and cache it.
  event.respondWith((async () => {
    const hit = await fromCache(req);
    if (hit) return hit;
    const res = await fetch(req); // offline: a plain failure, so the vector fallback draws
    event.waitUntil(store(req, res.clone()).catch(() => {}));
    return res;
  })());
});

async function shellResponse(req, fresh) {
  let timer;
  const timeout = new Promise((r) => { timer = setTimeout(r, SHELL_TIMEOUT_MS); });
  const res = await Promise.race([fresh.catch(() => undefined), timeout]);
  clearTimeout(timer);
  if (res) return res;
  const hit = await fromCache(req);
  if (hit) return hit;
  if (req.mode === "navigate") {
    const hub = await fromCache(new Request("./index.html"));
    if (hub) return hub;
  }
  return fresh; // nothing cached: keep waiting on (or fail with) the network
}
