/* Single-feed carousel of the viewer console: loads cameras and settings, shows one feed at a time.
 * Also owns the empty state, the page dots and the prev/next navigation. */
async function boot() {
  try { cfg = await (await fetch('/api/config')).json(); } catch (_) {}
  try { display = await (await fetch('/api/display')).json(); } catch (_) {}
  await reload();
  setInterval(reload, 15000);
  setInterval(reloadDisplay, 8000);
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
    if (!feedPlayer) show(current, true);
  }
  resetAutoAdvance();
}

async function reload() {
  try {
    const resp = await fetch('/api/cameras');
    if (resp.status === 401) return showAuth('login');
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
  clearIndicators();
  feed.classList.add('hidden'); meta.classList.add('hidden'); idxEl.classList.add('hidden');
  $('nav').classList.add('hidden'); $('dots').classList.add('hidden');
  stopGridPlayers();
  clearGrid();
  gridActive = false;
  clearStats(); stopGridStats();
  stopAutoAdvance();
}

function showFeedChrome(cam) {
  empty.classList.add('hidden');
  meta.classList.remove('hidden'); idxEl.classList.remove('hidden');
  $('nav').classList.remove('hidden'); $('dots').classList.remove('hidden');
  $('feed-name').textContent = cam.name;
  $('feed-type').textContent = TYPE_LABEL[cam.type] || cam.type;
  const n = String(current + 1).padStart(2, '0');
  const total = String(cameras.length).padStart(2, '0');
  idxEl.innerHTML = `<b>${n}</b> / ${total}`;
}

function playFeed(cam) {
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
}

function show(i, force = false) {
  if (!cameras.length) return showEmpty();
  if (!force && i === current) return;
  current = (i + cameras.length) % cameras.length;
  const cam = cameras[current];
  showFeedChrome(cam);
  playFeed(cam);
  renderDots();
  checkStatus();
  startStats(cam);
}

function renderDots() {
  const dots = $('dots');
  dots.innerHTML = '';
  cameras.forEach((c, i) => {
    const d = document.createElement('i');
    if (i === current) d.classList.add('on');
    d.title = c.name;
    d.onclick = () => go(i);
    dots.appendChild(d);
  });
}

function go(i) { show(i); resetAutoAdvance(); }

$('prev').onclick = () => go(current - 1);
$('next').onclick = () => go(current + 1);
document.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') go(current - 1);
  if (e.key === 'ArrowRight') go(current + 1);
});
