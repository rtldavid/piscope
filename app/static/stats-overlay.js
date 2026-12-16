/* Print-stats overlay on the single feed: the progress ring plus configured stat tiles.
 * Polls every 5s and re-renders every second so time-left and elapsed stay live. */
const RING_CIRC = 2 * Math.PI * 19;
let statsTimer = null, statTick = null;
let statCam = null, statReading = null, statAt = 0;

function hideStatsOverlay() {
  $('stats').classList.add('hidden');
  $('stats-nav').classList.add('hidden');
}

function clearStats() {
  if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
  if (statTick) { clearInterval(statTick); statTick = null; }
  statCam = null; statReading = null;
  hideStatsOverlay();
}

function startStats(cam) {
  clearStats();
  const sc = cam.stats || {};
  const fields = STAT_DEFS.fields(sc);
  if (!sc.source || sc.source === 'none' || !(sc.show_progress || fields.length)) return;
  statCam = cam;
  pollStats(cam);
  statsTimer = setInterval(() => pollStats(cam), 5000);
  statTick = setInterval(renderStats, 1000);
}

async function pollStats(cam) {
  statReading = await fetchStats(cam.id);
  statAt = Date.now();
  renderStats();
}

function renderRing(r) {
  const pct = Math.max(0, Math.min(100, Number(r.progress) || 0));
  $('ring-prog').style.strokeDasharray = RING_CIRC.toFixed(2);
  $('ring-prog').style.strokeDashoffset = (RING_CIRC * (1 - pct / 100)).toFixed(2);
  $('ring-pct').textContent = `${Math.round(pct)}%`;
}

function statTiles(sc, r, printing) {
  if (r.error || view.overlay === 'ring') return [];
  const age = Math.round(Math.max(0, (Date.now() - statAt) / 1000));
  return STAT_DEFS.visible(sc, r, printing, age).map(({ def, text }) =>
    `<div class="stat"><span class="stat-val">${escapeHtml(text)}</span>`
    + `<span class="stat-tag">${escapeHtml(def.tag)}</span></div>`);
}

function renderStats() {
  const cam = statCam;
  if (!cam) return;
  if (view.overlay === 'off') { hideStatsOverlay(); return; }
  const sc = cam.stats || {};
  const r = statReading || {};
  const printing = !r.error && r.progress != null;
  const showRing = sc.show_progress && printing;
  if (showRing) renderRing(r);
  $('ring').classList.toggle('hidden', !showRing);
  const tiles = statTiles(sc, r, printing);
  $('stats').classList.toggle('hidden', !(showRing || tiles.length));
  placeStats(tiles, showRing);
}

function tilesThatFit(above, rest) {
  above.innerHTML = rest.join('');
  above.classList.remove('hidden');
  const h = above.firstElementChild.offsetHeight;
  const g = parseFloat(getComputedStyle(above).rowGap) || 0;
  const room = above.getBoundingClientRect().bottom
             - $('stage').getBoundingClientRect().top - 56;
  return Math.max(0, Math.floor((room + g) / (h + g)));
}

function fillSpot(el, tiles) {
  el.innerHTML = tiles.join('');
  el.classList.toggle('hidden', !tiles.length);
}

function placeStats(tiles, showRing) {
  const side = $('stats-side'), above = $('stats-above'), extra = $('stats-nav');
  const portrait = matchMedia('(orientation: portrait) and (max-width: 600px)').matches;
  let sideT = tiles, aboveT = [], extraT = [];
  if (!portrait) {
    sideT = showRing ? tiles.slice(0, 2) : [];
    const rest = showRing ? tiles.slice(2) : tiles;
    const fit = rest.length ? tilesThatFit(above, rest) : rest.length;
    aboveT = rest.slice(0, fit);
    extraT = rest.slice(fit);
  }
  fillSpot(side, sideT);
  fillSpot(above, aboveT);
  fillSpot(extra, extraT);
  extra.classList.toggle('no-nav', $('nav').classList.contains('hidden'));
}

window.addEventListener('resize', () => { if (statCam) renderStats(); });
