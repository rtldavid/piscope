/* Grid view that tiles every camera feed across the stage, each with its own player.
 * Each cell shows a progress bar and stat chips from its camera's latest printer reading. */
const gridPlayers = {};
let gridActive = false;
let gridStatsTimer = null, gridTickTimer = null;
const gridReading = {};
const gridAt = {};

const NO_SIGNAL_HTML = `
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
      </div>`;

function spinnerHtml() {
  const opacities = ['.14', '.17', '.21', '.27', '.34', '.43', '.52', '.62', '.72', '.82', '.92', '1'];
  const lines = opacities.map((o, i) =>
    `\n          <line x1="12" y1="3" x2="12" y2="6.6" transform="rotate(${i * 30} 12 12)" opacity="${o}"/>`).join('');
  return `
      <div class="spinner hidden" aria-hidden="true">
        <svg class="spin" viewBox="0 0 24 24">${lines}
        </svg>
      </div>`;
}

function gridCellHtml(c) {
  return `
      <video class="grid-feed hidden" muted playsinline></video>
      <img class="grid-feed" alt="">${NO_SIGNAL_HTML}${spinnerHtml()}
      <div class="grid-tag">${escapeHtml(c.name)}</div>
      <div class="grid-badge hidden"></div>
      <div class="grid-stats"></div>
      <div class="grid-bar hidden"><span></span></div>`;
}

function stopGridPlayers() {
  Object.values(gridPlayers).forEach(p => { try { p.stop(); } catch (_) {} });
  for (const k in gridPlayers) delete gridPlayers[k];
}

function clearGrid() {
  $('grid').classList.add('hidden'); $('grid').innerHTML = ''; $('grid').dataset.ids = '';
}

function enterGrid() {
  renderGrid();
  if (gridActive) return;
  gridActive = true;
  clearStats();
  if (feedPlayer) { feedPlayer.stop(); feedPlayer = null; }
  clearIndicators();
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
  clearGrid();
}

function startCellPlayer(cell, c) {
  const badge = cell.querySelector('.grid-badge');
  const nosig = cell.querySelector('.no-signal');
  const spin = cell.querySelector('.spinner');
  return createFeed(cell.querySelector('video.grid-feed'), cell.querySelector('img.grid-feed'), c, {
    webrtc: cfg.webrtc_enabled,
    onWait: () => { spin.classList.remove('hidden'); nosig.classList.add('hidden'); },
    onLive: () => { spin.classList.add('hidden'); nosig.classList.add('hidden'); },
    onError: () => { spin.classList.add('hidden'); nosig.classList.remove('hidden'); },
    onMode: (m) => {
      const show = c.show_badge !== false && m;
      badge.textContent = show ? m : '';
      badge.classList.toggle('hidden', !show);
    },
  });
}

function renderGrid() {
  const g = $('grid');
  const n = cameras.length;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  g.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
  g.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
  const ids = cameras.map(c => c.id).join(',');
  if (g.dataset.ids === ids) return;
  g.dataset.ids = ids;
  stopGridPlayers();
  g.innerHTML = '';
  cameras.forEach(c => {
    const cell = document.createElement('div');
    cell.className = 'grid-cell';
    cell.dataset.id = c.id;
    cell.innerHTML = gridCellHtml(c);
    g.appendChild(cell);
    gridPlayers[c.id] = startCellPlayer(cell, c);
  });
}

function renderAllCells() {
  document.querySelectorAll('#grid .grid-cell').forEach(cell => {
    const c = cameras.find(x => x.id === cell.dataset.id);
    if (c) renderGridCell(cell, c);
  });
}

function startGridStats() {
  stopGridStats();
  pollGridStats();
  gridStatsTimer = setInterval(pollGridStats, 5000);
  gridTickTimer = setInterval(renderAllCells, 1000);
}

function stopGridStats() {
  if (gridStatsTimer) { clearInterval(gridStatsTimer); gridStatsTimer = null; }
  if (gridTickTimer) { clearInterval(gridTickTimer); gridTickTimer = null; }
}

async function pollGridStats() {
  await Promise.all(cameras.map(async c => {
    const cell = document.querySelector(`#grid .grid-cell[data-id="${CSS.escape(c.id)}"]`);
    if (!cell) return;
    gridReading[c.id] = await fetchStats(c.id);
    gridAt[c.id] = Date.now();
    renderGridCell(cell, c);
  }));
}

function renderGridCell(cell, c) {
  const sc = c.stats || {};
  const r = gridReading[c.id] || {};
  const ok = !r.error;
  const printing = ok && r.progress != null;
  const configured = sc.source && sc.source !== 'none';
  const age = Math.round(Math.max(0, (Date.now() - (gridAt[c.id] || 0)) / 1000));
  const bar = cell.querySelector('.grid-bar');
  const showBar = printing && configured && sc.show_progress && view.overlay !== 'off';
  if (showBar) bar.querySelector('span').style.width = `${Math.max(0, Math.min(100, Number(r.progress) || 0))}%`;
  bar.classList.toggle('hidden', !showBar);
  let html = '';
  if (configured && ok && !view.overlay) {
    html = STAT_DEFS.visible(sc, r, printing, age).map(({ def, text }) =>
      `<div class="grid-chip">${escapeHtml(text)} <span>${escapeHtml(def.tag)}</span></div>`).join('');
  }
  cell.querySelector('.grid-stats').innerHTML = html;
}
