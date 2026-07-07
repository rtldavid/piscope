const TYPE_LABEL = {
  ip: 'IP',
  rtsp: 'RTSP',
  bambu_x1: 'BAMBU X1',
  bambu_p1: 'BAMBU P1/A1',
  prusa_buddy: 'PRUSA',
  custom: 'CUSTOM',
};

let cameras = [];
let current = 0;
let cfg = { webrtc_enabled: false };
let display = { auto_advance: false, interval: 10, grid: false };

// Per-device view overrides (the 👁 VIEW popover) — stored only in this
// browser's localStorage, as a filter on top of the shared console settings.
// Absent key = Auto (follow ⚙ Manage). Keys: overlay 'ring'|'off',
// badges 'hidden', grid bool, auto_advance bool.
const VIEW_KEY = 'piscope_view';
let view = {};
function loadView() {
  try { view = JSON.parse(localStorage.getItem(VIEW_KEY) || '{}') || {}; } catch (_) { view = {}; }
}
function saveView() {
  if (Object.keys(view).length) localStorage.setItem(VIEW_KEY, JSON.stringify(view));
  else localStorage.removeItem(VIEW_KEY);
}
// Effective settings = console values with this device's overrides on top.
function effGrid() { return view.grid != null ? view.grid : !!display.grid; }
function effAdvance() { return view.auto_advance != null ? view.auto_advance : !!display.auto_advance; }

const $ = (id) => document.getElementById(id);
const feed = $('feed'), meta = $('meta'), empty = $('empty'), idxEl = $('index');

// print-stats overlay state
const RING_CIRC = 2 * Math.PI * 19;   // matches r="19" in index.html
let statsTimer = null, statTick = null;         // 5s poll + 1s live-value tick
let statCam = null, statReading = null, statAt = 0;   // last fetched reading + when

// active video players (MSE H264 with MJPEG fallback — see player.js)
let feedPlayer = null;                          // single-view player
const gridPlayers = {};                         // cam.id -> grid-cell player

// display-mode state
let advanceTimer = null;                       // auto-advance interval
let gridActive = false;
let gridStatsTimer = null, gridTickTimer = null;
const gridReading = {};                         // cam.id -> last stats reading
const gridAt = {};                              // cam.id -> when it was fetched (ms)

async function boot() {
  try { cfg = await (await fetch('/api/config')).json(); } catch (_) {}
  try { display = await (await fetch('/api/display')).json(); } catch (_) {}
  await reload();
  setInterval(reload, 15000);          // pick up cameras added in another tab
  setInterval(reloadDisplay, 8000);    // pick up Display-setting changes
  setInterval(checkStatus, 5000);
  setInterval(tickClock, 1000);
  tickClock();
}

async function reloadDisplay() {
  try {
    const d = await (await fetch('/api/display')).json();
    if (JSON.stringify(d) === JSON.stringify(display)) return;
    display = d;
    applyDisplay();
  } catch (_) {}
}

function applyDisplay() {
  if (!cameras.length) { showEmpty(); return; }
  if (effGrid()) enterGrid();
  else {
    exitGrid();
    if (!feedPlayer) show(current, true);   // don't restart a feed that's already live
  }
  resetAutoAdvance();   // a settings change should apply the new interval now
}

async function reload() {
  try {
    const resp = await fetch('/api/cameras');
    if (resp.status === 401) return showAuth('login');   // session expired
    const next = await resp.json();
    const changed = JSON.stringify(next.map(c => c.id)) !== JSON.stringify(cameras.map(c => c.id));
    cameras = next;
    $('t-count').textContent = cameras.length;
    if (current >= cameras.length) current = Math.max(0, cameras.length - 1);
    if (!cameras.length) { showEmpty(); return; }
    renderDots();
    if (effGrid()) enterGrid();
    else { exitGrid(); if (changed || !feedPlayer) show(current, true); }
    setupAutoAdvance();
  } catch (_) {}
}

function showEmpty() {
  empty.classList.remove('hidden');
  if (feedPlayer) { feedPlayer.stop(); feedPlayer = null; }
  setBadge(null); setNoSignal(false); setSpinner(false);
  feed.classList.add('hidden'); meta.classList.add('hidden'); idxEl.classList.add('hidden');
  $('nav').classList.add('hidden'); $('dots').classList.add('hidden');
  stopGridPlayers();
  $('grid').classList.add('hidden'); $('grid').innerHTML = ''; $('grid').dataset.ids = '';
  gridActive = false;
  clearStats(); stopGridStats();
  if (advanceTimer) { clearInterval(advanceTimer); advanceTimer = null; }
}

function stopGridPlayers() {
  Object.values(gridPlayers).forEach(p => { try { p.stop(); } catch (_) {} });
  for (const k in gridPlayers) delete gridPlayers[k];
}

function show(i, force = false) {
  if (!cameras.length) return showEmpty();
  if (!force && i === current) return;
  current = (i + cameras.length) % cameras.length;
  const cam = cameras[current];

  empty.classList.add('hidden');
  meta.classList.remove('hidden'); idxEl.classList.remove('hidden');
  $('nav').classList.remove('hidden'); $('dots').classList.remove('hidden');

  $('feed-name').textContent = cam.name;
  $('feed-type').textContent = TYPE_LABEL[cam.type] || cam.type;
  const n = String(current + 1).padStart(2, '0');
  const total = String(cameras.length).padStart(2, '0');
  idxEl.innerHTML = `<b>${n}</b> / ${total}`;

  // play via WebRTC / MSE / MJPEG — player.js picks the best the link allows.
  if (feedPlayer) feedPlayer.stop();
  setBadge(null);
  setNoSignal(false);
  setSpinner(true);
  feedPlayer = createFeed($('feed-video'), feed, cam, {
    onWait: () => { setSpinner(true); setRec('wait'); setNoSignal(false); },
    onLive: () => { setSpinner(false); setRec('live'); setNoSignal(false); },
    onError: () => { setSpinner(false); setRec('off'); setNoSignal(true); },
    webrtc: cfg.webrtc_enabled,
    onMode: (m) => setBadge(cam.show_badge === false ? null : m),
  });
  setRec('wait');
  renderDots();
  checkStatus();
  startStats(cam);
}

// ---- print-stats overlay ----------------------------------------------------
function clearStats() {
  if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
  if (statTick) { clearInterval(statTick); statTick = null; }
  statCam = null; statReading = null;
  $('stats').classList.add('hidden');
  $('stats-nav').classList.add('hidden');
}

function startStats(cam) {
  clearStats();
  const sc = cam.stats || {};
  const fields = STAT_DEFS.fields(sc);
  if (!sc.source || sc.source === 'none' || !(sc.show_progress || fields.length)) return;
  statCam = cam;
  pollStats(cam);
  statsTimer = setInterval(() => pollStats(cam), 5000);
  statTick = setInterval(renderStats, 1000);   // keep time-left/elapsed live between polls
}

async function pollStats(cam) {
  let r = {};
  try {
    r = await (await fetch(`/api/cameras/${cam.id}/stats?_=${Date.now()}`, { cache: 'no-store' })).json();
  } catch (_) { r = {}; }
  statReading = r; statAt = Date.now();
  renderStats();
}

// Render the single-view overlay from the last reading. Called on each poll and
// once a second (so time-left / elapsed tick without re-fetching).
function renderStats() {
  const cam = statCam;
  if (!cam) return;
  if (view.overlay === 'off') {           // this device: no stats overlay at all
    $('stats').classList.add('hidden');
    $('stats-nav').classList.add('hidden');
    return;
  }
  const sc = cam.stats || {};
  const r = statReading || {};
  const ok = !r.error;
  const printing = ok && r.progress != null;
  const age = Math.round(Math.max(0, (Date.now() - statAt) / 1000));

  // progress ring — only during an active print
  const showRing = sc.show_progress && printing;
  if (showRing) {
    const pct = Math.max(0, Math.min(100, Number(r.progress) || 0));
    $('ring-prog').style.strokeDasharray = RING_CIRC.toFixed(2);
    $('ring-prog').style.strokeDashoffset = (RING_CIRC * (1 - pct / 100)).toFixed(2);
    $('ring-pct').textContent = `${Math.round(pct)}%`;
  }
  $('ring').classList.toggle('hidden', !showRing);

  // selected stat tiles, in the configured order ('ring' devices skip them)
  const tiles = [];
  if (ok && view.overlay !== 'ring') {
    for (const key of STAT_DEFS.fields(sc)) {
      const def = STAT_DEFS.DEFS[key];
      let v = r[key];
      if (!def || v == null) continue;
      if (def.live) {
        if (!printing) continue;                          // print-only value, idle
        if (def.tick) v = Math.max(0, Number(v) + def.tick * age);
      }
      tiles.push(`<div class="stat"><span class="stat-val">${escapeHtml(def.fmt(v))}</span>`
               + `<span class="stat-tag">${escapeHtml(def.tag)}</span></div>`);
    }
  }
  $('stats').classList.toggle('hidden', !(showRing || tiles.length));  // before placeStats: measuring needs it visible
  placeStats(tiles, showRing);
}

// Distribute the tiles across the overlay's three spots, in configured order:
// up to 2 beside the ring, then up the column above the ring until it would
// run into the top overlays (feed label / dots), then above the nav arrows.
// Portrait phones keep the original single column beside the ring — their
// control strip below the video has fixed rows with nowhere to overflow to.
function placeStats(tiles, showRing) {
  const side = $('stats-side'), above = $('stats-above'), extra = $('stats-nav');
  const portrait = matchMedia('(orientation: portrait) and (max-width: 600px)').matches;
  let sideT = tiles, aboveT = [], extraT = [];
  if (!portrait) {
    sideT = showRing ? tiles.slice(0, 2) : [];   // beside-the-ring spots only exist with a ring
    const rest = showRing ? tiles.slice(2) : tiles;
    let fit = rest.length;
    if (rest.length) {
      // render the whole remainder, measure how many tiles actually fit, demote the rest
      above.innerHTML = rest.join('');
      above.classList.remove('hidden');
      const h = above.firstElementChild.offsetHeight;
      const g = parseFloat(getComputedStyle(above).rowGap) || 0;
      const room = above.getBoundingClientRect().bottom
                 - $('stage').getBoundingClientRect().top - 56;
      fit = Math.max(0, Math.floor((room + g) / (h + g)));
    }
    aboveT = rest.slice(0, fit);
    extraT = rest.slice(fit);
  }
  side.innerHTML = sideT.join('');
  above.innerHTML = aboveT.join('');
  extra.innerHTML = extraT.join('');
  side.classList.toggle('hidden', !sideT.length);
  above.classList.toggle('hidden', !aboveT.length);
  extra.classList.toggle('hidden', !extraT.length);
  extra.classList.toggle('no-nav', $('nav').classList.contains('hidden'));
}

// re-flow the tile columns when the window/stage geometry changes
window.addEventListener('resize', () => { if (statCam) renderStats(); });

// ---- auto-advance -----------------------------------------------------------
// Idempotent: starts the timer if it should run and isn't already, and stops it
// if it shouldn't — but leaves a running timer untouched so periodic reloads
// don't keep resetting the countdown (which would starve intervals > the reload
// period). Use resetAutoAdvance() to restart the countdown (manual nav / changes).
function setupAutoAdvance() {
  const want = effAdvance() && !effGrid() && cameras.length > 1;
  if (!want) {
    if (advanceTimer) { clearInterval(advanceTimer); advanceTimer = null; }
    return;
  }
  if (!advanceTimer) {
    const ms = Math.max(5, Math.min(60, display.interval || 10)) * 1000;
    advanceTimer = setInterval(() => show(current + 1), ms);
  }
}

function resetAutoAdvance() {
  if (advanceTimer) { clearInterval(advanceTimer); advanceTimer = null; }
  setupAutoAdvance();
}

// ---- grid (all-feeds) view --------------------------------------------------
function enterGrid() {
  renderGrid();
  if (gridActive) return;
  gridActive = true;
  clearStats();
  if (feedPlayer) { feedPlayer.stop(); feedPlayer = null; }
  setBadge(null); setNoSignal(false); setSpinner(false);
  feed.classList.add('hidden'); $('feed-video').classList.add('hidden');
  meta.classList.add('hidden'); idxEl.classList.add('hidden');
  $('stats').classList.add('hidden'); $('nav').classList.add('hidden');
  $('dots').classList.add('hidden'); empty.classList.add('hidden');
  $('grid').classList.remove('hidden');
  startGridStats();
}

function exitGrid() {
  if (!gridActive) return;
  gridActive = false;
  stopGridStats();
  stopGridPlayers();
  $('grid').classList.add('hidden'); $('grid').innerHTML = ''; $('grid').dataset.ids = '';
}

function renderGrid() {
  const g = $('grid');
  const n = cameras.length;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  g.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  g.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
  const ids = cameras.map(c => c.id).join(',');
  if (g.dataset.ids === ids) return;   // same feeds — keep live connections
  g.dataset.ids = ids;
  stopGridPlayers();
  g.innerHTML = '';
  cameras.forEach(c => {
    const cell = document.createElement('div');
    cell.className = 'grid-cell';
    cell.dataset.id = c.id;
    cell.innerHTML = `
      <video class="grid-feed hidden" muted playsinline></video>
      <img class="grid-feed" alt="">
      <div class="no-signal hidden">
        <div class="ns-box">
          <svg class="ns-x" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <line x1="3" y1="3" x2="35" y2="35"></line>
            <line x1="97" y1="3" x2="65" y2="35"></line>
            <line x1="3" y1="97" x2="35" y2="65"></line>
            <line x1="97" y1="97" x2="65" y2="65"></line>
          </svg>
          <span class="ns-text">NO SIGNAL</span>
        </div>
      </div>
      <div class="spinner hidden" aria-hidden="true">
        <svg class="spin" viewBox="0 0 24 24">
          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(0 12 12)"   opacity=".14"/>
          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(30 12 12)"  opacity=".17"/>
          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(60 12 12)"  opacity=".21"/>
          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(90 12 12)"  opacity=".27"/>
          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(120 12 12)" opacity=".34"/>
          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(150 12 12)" opacity=".43"/>
          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(180 12 12)" opacity=".52"/>
          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(210 12 12)" opacity=".62"/>
          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(240 12 12)" opacity=".72"/>
          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(270 12 12)" opacity=".82"/>
          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(300 12 12)" opacity=".92"/>
          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(330 12 12)" opacity="1"/>
        </svg>
      </div>
      <div class="grid-tag">${escapeHtml(c.name)}</div>
      <div class="grid-badge hidden"></div>
      <div class="grid-stats"></div>
      <div class="grid-bar hidden"><span></span></div>`;
    g.appendChild(cell);
    const badge = cell.querySelector('.grid-badge');
    const nosig = cell.querySelector('.no-signal');
    const spin = cell.querySelector('.spinner');
    gridPlayers[c.id] = createFeed(
      cell.querySelector('video.grid-feed'),
      cell.querySelector('img.grid-feed'),
      c,
      {
        webrtc: cfg.webrtc_enabled,
        onWait: () => { spin.classList.remove('hidden'); nosig.classList.add('hidden'); },
        onLive: () => { spin.classList.add('hidden'); nosig.classList.add('hidden'); },
        onError: () => { spin.classList.add('hidden'); nosig.classList.remove('hidden'); },
        onMode: (m) => {
          const show = c.show_badge !== false && m;
          badge.textContent = show ? m : '';
          badge.classList.toggle('hidden', !show);
        },
      }
    );
  });
}

function startGridStats() {
  stopGridStats();
  pollGridStats();
  gridStatsTimer = setInterval(pollGridStats, 5000);
  // Re-render each cell every second so time-left / elapsed stay live.
  gridTickTimer = setInterval(() => {
    document.querySelectorAll('#grid .grid-cell').forEach(cell => {
      const c = cameras.find(x => x.id === cell.dataset.id);
      if (c) renderGridCell(cell, c);
    });
  }, 1000);
}

function stopGridStats() {
  if (gridStatsTimer) { clearInterval(gridStatsTimer); gridStatsTimer = null; }
  if (gridTickTimer) { clearInterval(gridTickTimer); gridTickTimer = null; }
}

async function pollGridStats() {
  await Promise.all(cameras.map(async c => {
    const cell = document.querySelector(`#grid .grid-cell[data-id="${CSS.escape(c.id)}"]`);
    if (!cell) return;
    let r = {};
    try {
      r = await (await fetch(`/api/cameras/${c.id}/stats?_=${Date.now()}`, { cache: 'no-store' })).json();
    } catch (_) { r = {}; }
    gridReading[c.id] = r; gridAt[c.id] = Date.now();
    renderGridCell(cell, c);
  }));
}

// Render one grid cell's progress bar + stat chips from its last reading.
function renderGridCell(cell, c) {
  const sc = c.stats || {};
  const r = gridReading[c.id] || {};
  const ok = !r.error;
  const printing = ok && r.progress != null;
  const configured = sc.source && sc.source !== 'none';
  const age = Math.round(Math.max(0, (Date.now() - (gridAt[c.id] || 0)) / 1000));

  // the grid analog of the device overlay filter: bar ≈ ring, chips ≈ tiles
  const bar = cell.querySelector('.grid-bar');
  const showBar = printing && configured && sc.show_progress && view.overlay !== 'off';
  if (showBar) bar.querySelector('span').style.width = `${Math.max(0, Math.min(100, Number(r.progress) || 0))}%`;
  bar.classList.toggle('hidden', !showBar);

  let html = '';
  if (configured && ok && !view.overlay) {
    for (const key of STAT_DEFS.fields(sc)) {
      const def = STAT_DEFS.DEFS[key];
      let v = r[key];
      if (!def || v == null) continue;
      if (def.live) {
        if (!printing) continue;
        if (def.tick) v = Math.max(0, Number(v) + def.tick * age);
      }
      html += `<div class="grid-chip">${escapeHtml(def.fmt(v))} <span>${escapeHtml(def.tag)}</span></div>`;
    }
  }
  cell.querySelector('.grid-stats').innerHTML = html;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

// Tri-state feed indicator, kept in lockstep with the spinner / NO SIGNAL
// screen: 'live' (green), 'wait' (amber, connecting/catching up — matches the
// spinner) or 'off' (red, NO SIGNAL). Never defaults to LIVE while connecting.
function setRec(state) {
  const rec = $('rec');
  rec.classList.toggle('off', state === 'off');
  rec.classList.toggle('wait', state === 'wait');
  $('rec-label').textContent =
    state === 'live' ? 'LIVE' : state === 'off' ? 'NO SIGNAL' : 'CONNECTING';
}

// Encode/transport badge under the dots (WEBRTC / H264 / MJPEG). Hidden when the
// camera opts out (show_badge === false) or no mode is active yet.
function setBadge(mode) {
  const b = $('encode-badge');
  if (!b) return;
  b.textContent = mode || '';
  b.classList.toggle('hidden', !mode);
}

// "NO SIGNAL" placeholder over the single feed when it can't connect.
function setNoSignal(on) {
  const el = $('no-signal');
  if (el) el.classList.toggle('hidden', !on);
}

// Loading spinner over the single feed while the player connects / catches up.
function setSpinner(on) {
  const el = $('spinner');
  if (el) el.classList.toggle('hidden', !on);
}

function renderDots() {
  const dots = $('dots');
  dots.innerHTML = '';
  cameras.forEach((c, i) => {
    const d = document.createElement('i');
    if (i === current) d.classList.add('on');
    d.title = c.name;
    d.onclick = () => { show(i); resetAutoAdvance(); };
    dots.appendChild(d);
  });
}

// Counts how many cameras answer a snapshot probe, for the "online" console
// stat. It must NOT drive the current feed's LIVE/NO SIGNAL indicator: that is
// owned by the player (onLive/onError) so the dot always matches the NO SIGNAL
// screen. The snapshot endpoint can disagree with the live pipeline (e.g. Bambu
// hands back a frame while WebRTC/MSE isn't flowing), which desynced the dot.
async function checkStatus() {
  let online = 0;
  await Promise.all(cameras.map(async (c) => {
    try {
      const r = await fetch(`/proxy/frame.jpeg?src=${encodeURIComponent(c.id)}&_=${Date.now()}`, { cache: 'no-store' });
      if (r.ok) online++;
    } catch (_) {}
  }));
  $('t-online').textContent = online;
}

function tickClock() {
  // Pinned to LA (Pacific) time regardless of the viewing device's timezone.
  $('t-clock').textContent = new Date().toLocaleTimeString('en-GB', { timeZone: 'America/Los_Angeles' });
}

$('prev').onclick = () => { show(current - 1); resetAutoAdvance(); };
$('next').onclick = () => { show(current + 1); resetAutoAdvance(); };
document.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') { show(current - 1); resetAutoAdvance(); }
  if (e.key === 'ArrowRight') { show(current + 1); resetAutoAdvance(); }
});

// ---- 👁 VIEW popover — per-device view overrides ------------------------------
// Everything applies instantly and only to this browser (localStorage).
function applyView() {
  document.body.classList.toggle('hide-badges', view.badges === 'hidden');
  $('view-btn').classList.toggle('active', Object.keys(view).length > 0);
  if (cameras.length) applyDisplay();     // grid/advance overrides (no-op mid-boot)
  if (statCam) renderStats();             // overlay filter
}

// Reflect the stored overrides on the segmented buttons.
function renderViewPop() {
  document.querySelectorAll('#view-pop .vp-seg').forEach((seg) => {
    const cur = view[seg.dataset.k] == null ? '' : String(view[seg.dataset.k]);
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === cur));
  });
}

$('view-pop').addEventListener('click', (e) => {
  const b = e.target.closest('.vp-seg button');
  if (!b) return;
  const k = b.parentElement.dataset.k;
  if (b.dataset.v === '') delete view[k];                                  // back to Auto
  else if (k === 'grid' || k === 'auto_advance') view[k] = b.dataset.v === 'true';
  else view[k] = b.dataset.v;
  saveView(); renderViewPop(); applyView();
});
$('vp-reset').onclick = () => { view = {}; saveView(); renderViewPop(); applyView(); };
$('view-btn').onclick = () => { renderViewPop(); $('view-pop').classList.toggle('hidden'); };
document.addEventListener('click', (e) => {
  if (!$('view-pop').classList.contains('hidden')
      && !e.target.closest('#view-pop') && !e.target.closest('#view-btn')) {
    $('view-pop').classList.add('hidden');
  }
});
// Another tab of this browser changed the overrides — follow along.
window.addEventListener('storage', (e) => {
  if (e.key === VIEW_KEY) { loadView(); renderViewPop(); applyView(); }
});

loadView();
applyView();

// ---- optional console password ----------------------------------------------
// The server gates /api/* and /proxy/* when a password is set. Boot goes
// through /api/auth/status: locked -> login overlay; never-prompted -> the
// one-time "protect this console?" setup card; otherwise straight to boot().
function showAuth(which) {
  $('auth-layer').classList.remove('hidden');
  $('auth-login').classList.toggle('hidden', which !== 'login');
  $('auth-setup').classList.toggle('hidden', which !== 'setup');
  (which === 'login' ? $('auth-pw') : $('setup-pw')).focus();
}

async function doLogin() {
  const r = await fetch('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: $('auth-pw').value }),
  }).catch(() => null);
  if (r && r.ok) location.reload();
  else $('auth-err').classList.remove('hidden');
}

function setupErr(msg) {
  const e = $('setup-err');
  e.textContent = msg;
  e.classList.remove('hidden');
}

async function doSetup(enable) {
  if (enable) {
    const pw = $('setup-pw').value;
    if (pw.length < 4) return setupErr('Use at least 4 characters.');
    if (pw !== $('setup-pw2').value) return setupErr("The passwords don't match.");
    const r = await fetch('/api/auth/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, password: pw }),
    }).catch(() => null);
    if (!(r && r.ok)) return setupErr('Could not save — try again.');
    location.reload();
    return;
  }
  try { await fetch('/api/auth/skip', { method: 'POST' }); } catch (_) {}
  $('auth-layer').classList.add('hidden');
  boot();
}

$('auth-go').onclick = doLogin;
$('auth-pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
$('setup-go').onclick = () => doSetup(true);
$('setup-skip').onclick = () => doSetup(false);
$('setup-pw2').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSetup(true); });

async function authBoot() {
  let st = { enabled: false, authed: true, prompted: true };
  try { st = await (await fetch('/api/auth/status', { cache: 'no-store' })).json(); } catch (_) {}
  if (st.enabled && !st.authed) return showAuth('login');
  if (!st.prompted) return showAuth('setup');
  boot();
}

authBoot();

// PWA: register the root-scoped service worker (no-op on http:// non-localhost).
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
