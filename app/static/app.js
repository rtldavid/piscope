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

const $ = (id) => document.getElementById(id);
const feed = $('feed'), meta = $('meta'), empty = $('empty'), idxEl = $('index');

// print-stats overlay state
const RING_CIRC = 2 * Math.PI * 19;   // matches r="19" in index.html
let statsTimer = null, etaTimer = null, etaLeft = null;

// active video players (MSE H264 with MJPEG fallback — see player.js)
let feedPlayer = null;                          // single-view player
const gridPlayers = {};                         // cam.id -> grid-cell player

// display-mode state
let advanceTimer = null;                       // auto-advance interval
let gridActive = false;
let gridStatsTimer = null, gridTickTimer = null;
const gridEta = {};                            // cam.id -> seconds remaining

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
  if (display.grid) enterGrid();
  else { exitGrid(); show(current, true); }
  resetAutoAdvance();   // a settings change should apply the new interval now
}

async function reload() {
  try {
    const next = await (await fetch('/api/cameras')).json();
    const changed = JSON.stringify(next.map(c => c.id)) !== JSON.stringify(cameras.map(c => c.id));
    cameras = next;
    $('t-count').textContent = cameras.length;
    if (current >= cameras.length) current = Math.max(0, cameras.length - 1);
    if (!cameras.length) { showEmpty(); return; }
    renderDots();
    if (display.grid) enterGrid();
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
  if (etaTimer) { clearInterval(etaTimer); etaTimer = null; }
  etaLeft = null;
  $('stats').classList.add('hidden');
}

function fmtEta(s) {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m ${String(sec).padStart(2, '0')}s`;
}

function startStats(cam) {
  clearStats();
  const sc = cam.stats || {};
  if (!sc.source || sc.source === 'none' || !(sc.show_progress || sc.show_eta || sc.show_bed || sc.show_chamber)) return;
  pollStats(cam);
  statsTimer = setInterval(() => pollStats(cam), 5000);
  etaTimer = setInterval(() => {
    if (etaLeft != null && etaLeft > 0) {
      etaLeft -= 1;
      if (sc.show_eta) $('eta-time').textContent = fmtEta(etaLeft);
    }
  }, 1000);
}

async function pollStats(cam) {
  const sc = cam.stats || {};
  let r = {};
  try {
    r = await (await fetch(`/api/cameras/${cam.id}/stats?_=${Date.now()}`, { cache: 'no-store' })).json();
  } catch (_) { r = {}; }

  const ok = !r.error;
  const printing = ok && r.progress != null;

  // progress ring + time-left only make sense during an active print
  const showRing = sc.show_progress && printing;
  if (showRing) {
    const pct = Math.max(0, Math.min(100, Number(r.progress) || 0));
    $('ring-prog').style.strokeDasharray = RING_CIRC.toFixed(2);
    $('ring-prog').style.strokeDashoffset = (RING_CIRC * (1 - pct / 100)).toFixed(2);
    $('ring-pct').textContent = `${Math.round(pct)}%`;
  }
  $('ring').classList.toggle('hidden', !showRing);

  etaLeft = (printing && r.time_left != null) ? Number(r.time_left) : null;
  const showEta = sc.show_eta && etaLeft != null;
  if (showEta) $('eta-time').textContent = fmtEta(etaLeft);
  $('eta').classList.toggle('hidden', !showEta);

  // bed + chamber temp show whenever the printer is reachable — print running or not
  const bed = (ok && r.bed_temp != null) ? Number(r.bed_temp) : null;
  const showBed = sc.show_bed && bed != null;
  if (showBed) $('bed-temp').textContent = `${Math.round(bed)}°C`;
  $('bed').classList.toggle('hidden', !showBed);

  const chamber = (ok && r.chamber_temp != null) ? Number(r.chamber_temp) : null;
  const showChamber = sc.show_chamber && chamber != null;
  if (showChamber) $('chamber-temp').textContent = `${Math.round(chamber)}°C`;
  $('chamber').classList.toggle('hidden', !showChamber);

  $('stats-text').classList.toggle('hidden', !(showEta || showBed || showChamber));
  $('stats').classList.toggle('hidden', !(showRing || showEta || showBed || showChamber));
}

// ---- auto-advance -----------------------------------------------------------
// Idempotent: starts the timer if it should run and isn't already, and stops it
// if it shouldn't — but leaves a running timer untouched so periodic reloads
// don't keep resetting the countdown (which would starve intervals > the reload
// period). Use resetAutoAdvance() to restart the countdown (manual nav / changes).
function setupAutoAdvance() {
  const want = display.auto_advance && !display.grid && cameras.length > 1;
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
      <div class="grid-eta hidden"></div>
      <div class="grid-chamber hidden"></div>
      <div class="grid-bed hidden"></div>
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
  gridTickTimer = setInterval(() => {
    document.querySelectorAll('#grid .grid-cell').forEach(cell => {
      const id = cell.dataset.id;
      if (gridEta[id] != null && gridEta[id] > 0) {
        gridEta[id] -= 1;
        const el = cell.querySelector('.grid-eta');
        if (!el.classList.contains('hidden')) el.textContent = `${fmtEta(gridEta[id])} left`;
      }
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
    const sc = c.stats || {};
    let r = {};
    try {
      r = await (await fetch(`/api/cameras/${c.id}/stats?_=${Date.now()}`, { cache: 'no-store' })).json();
    } catch (_) { r = {}; }
    const printing = !r.error && r.progress != null;
    const configured = sc.source && sc.source !== 'none';

    const bar = cell.querySelector('.grid-bar');
    const showBar = printing && configured && sc.show_progress;
    if (showBar) {
      const pct = Math.max(0, Math.min(100, Number(r.progress) || 0));
      bar.querySelector('span').style.width = `${pct}%`;
    }
    bar.classList.toggle('hidden', !showBar);

    const eta = cell.querySelector('.grid-eta');
    const tl = (printing && r.time_left != null) ? Number(r.time_left) : null;
    const showEta = tl != null && configured && sc.show_eta;
    gridEta[c.id] = showEta ? tl : null;
    if (showEta) eta.textContent = `${fmtEta(tl)} left`;
    eta.classList.toggle('hidden', !showEta);

    // bed temp shows whenever the printer is reachable (print running or not)
    const bedEl = cell.querySelector('.grid-bed');
    const bed = (!r.error && r.bed_temp != null) ? Number(r.bed_temp) : null;
    const showBed = bed != null && configured && sc.show_bed;
    if (showBed) bedEl.textContent = `${Math.round(bed)}°C bed`;
    bedEl.classList.toggle('hidden', !showBed);

    const chamberEl = cell.querySelector('.grid-chamber');
    const chamber = (!r.error && r.chamber_temp != null) ? Number(r.chamber_temp) : null;
    const showChamber = chamber != null && configured && sc.show_chamber;
    if (showChamber) chamberEl.textContent = `${Math.round(chamber)}°C chamber`;
    chamberEl.classList.toggle('hidden', !showChamber);
  }));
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

boot();

// PWA: register the root-scoped service worker (no-op on http:// non-localhost).
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
