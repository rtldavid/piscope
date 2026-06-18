const TYPE_LABEL = {
  ip: 'IP',
  rtsp: 'RTSP',
  bambu_x1: 'BAMBU X1',
  bambu_p1: 'BAMBU P1/A1',
  custom: 'CUSTOM',
};

let cameras = [];
let current = 0;
let cfg = { webrtc_enabled: false };

const $ = (id) => document.getElementById(id);
const feed = $('feed'), meta = $('meta'), empty = $('empty'), idxEl = $('index');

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
  $('deck-info').textContent = 'no feeds';
}

function show(i, force = false) {
  if (!cameras.length) return showEmpty();
  if (!force && i === current) return;
  current = (i + cameras.length) % cameras.length;
  const cam = cameras[current];

  empty.classList.add('hidden');
  feed.classList.remove('hidden'); meta.classList.remove('hidden'); idxEl.classList.remove('hidden');

  $('feed-name').textContent = cam.name;
  $('feed-type').textContent = TYPE_LABEL[cam.type] || cam.type;
  const n = String(current + 1).padStart(2, '0');
  const total = String(cameras.length).padStart(2, '0');
  idxEl.innerHTML = `<b>${n}</b> / ${total}`;
  $('deck-info').textContent = `${cam.name} — ${TYPE_LABEL[cam.type] || cam.type}`;

  // cache-bust so switching back re-opens a fresh MJPEG connection
  feed.src = `/proxy/stream.mjpeg?src=${encodeURIComponent(cam.id)}&_=${Date.now()}`;
  feed.onerror = () => setRec(false);
  feed.onload = () => setRec(true);
  setRec(true);
  renderDots();
  checkStatus();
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
  $('t-clock').textContent = new Date().toLocaleTimeString('en-GB');
}

$('prev').onclick = () => show(current - 1);
$('next').onclick = () => show(current + 1);
document.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') show(current - 1);
  if (e.key === 'ArrowRight') show(current + 1);
});

boot();
