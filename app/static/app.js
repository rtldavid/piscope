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

const $ = (id) => document.getElementById(id);
const feed = $('feed'), meta = $('meta'), empty = $('empty'), idxEl = $('index');

// print-stats overlay state
const RING_CIRC = 2 * Math.PI * 19;   // matches r="19" in index.html
let statsTimer = null, etaTimer = null, etaLeft = null;

async function boot() {
  try { cfg = await (await fetch('/api/config')).json(); } catch (_) {}
  await reload();
  setInterval(reload, 15000);          // pick up cameras added in another tab
  setInterval(checkStatus, 5000);
  setInterval(tickClock, 1000);
  tickClock();
}

async function reload() {
  try {
    const next = await (await fetch('/api/cameras')).json();
    const changed = JSON.stringify(next.map(c => c.id)) !== JSON.stringify(cameras.map(c => c.id));
    cameras = next;
    $('t-count').textContent = cameras.length;
    if (current >= cameras.length) current = Math.max(0, cameras.length - 1);
    renderDots();
    if (changed || !feed.src) show(current, true);
    if (!cameras.length) showEmpty();
  } catch (_) {}
}

function showEmpty() {
  empty.classList.remove('hidden');
  feed.classList.add('hidden'); meta.classList.add('hidden'); idxEl.classList.add('hidden');
  $('nav').classList.add('hidden');
  clearStats();
}

function show(i, force = false) {
  if (!cameras.length) return showEmpty();
  if (!force && i === current) return;
  current = (i + cameras.length) % cameras.length;
  const cam = cameras[current];

  empty.classList.add('hidden');
  feed.classList.remove('hidden'); meta.classList.remove('hidden'); idxEl.classList.remove('hidden');
  $('nav').classList.remove('hidden');

  $('feed-name').textContent = cam.name;
  $('feed-type').textContent = TYPE_LABEL[cam.type] || cam.type;
  const n = String(current + 1).padStart(2, '0');
  const total = String(cameras.length).padStart(2, '0');
  idxEl.innerHTML = `<b>${n}</b> / ${total}`;

  // cache-bust so switching back re-opens a fresh MJPEG connection
  feed.src = `/proxy/stream.mjpeg?src=${encodeURIComponent(cam.id)}&_=${Date.now()}`;
  feed.onerror = () => setRec(false);
  feed.onload = () => setRec(true);
  setRec(true);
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
  if (!sc.source || sc.source === 'none' || !(sc.show_progress || sc.show_eta || sc.show_bed)) return;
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

  // bed temp shows whenever the printer is reachable — print running or not
  const bed = (ok && r.bed_temp != null) ? Number(r.bed_temp) : null;
  const showBed = sc.show_bed && bed != null;
  if (showBed) $('bed-temp').textContent = `${Math.round(bed)}°C`;
  $('bed').classList.toggle('hidden', !showBed);

  $('stats-text').classList.toggle('hidden', !(showEta || showBed));
  $('stats').classList.toggle('hidden', !(showRing || showEta || showBed));
}

function setRec(online) {
  const rec = $('rec');
  rec.classList.toggle('off', !online);
  $('rec-label').textContent = online ? 'LIVE' : 'NO SIGNAL';
}

function renderDots() {
  const dots = $('dots');
  dots.innerHTML = '';
  cameras.forEach((c, i) => {
    const d = document.createElement('i');
    if (i === current) d.classList.add('on');
    d.title = c.name;
    d.onclick = () => show(i);
    dots.appendChild(d);
  });
}

async function checkStatus() {
  let online = 0;
  await Promise.all(cameras.map(async (c, i) => {
    try {
      const r = await fetch(`/proxy/frame.jpeg?src=${encodeURIComponent(c.id)}&_=${Date.now()}`, { cache: 'no-store' });
      if (r.ok) { online++; if (i === current) setRec(true); }
      else if (i === current) setRec(false);
    } catch (_) { if (i === current) setRec(false); }
  }));
  $('t-online').textContent = online;
}

function tickClock() {
  // Pinned to LA (Pacific) time regardless of the viewing device's timezone.
  $('t-clock').textContent = new Date().toLocaleTimeString('en-GB', { timeZone: 'America/Los_Angeles' });
}

$('prev').onclick = () => show(current - 1);
$('next').onclick = () => show(current + 1);
document.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') show(current - 1);
  if (e.key === 'ArrowRight') show(current + 1);
});

boot();

// PWA: register the root-scoped service worker (no-op on http:// non-localhost).
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
