/* Print-stats section of the camera form: the source selector and the searchable stat picker.
 * Picked stats are kept in catalog order and pruned to what the chosen source can provide. */
const STATS_UI = {
  prusa:   { label: 'PrusaLink API key',          ph: 'API key from PrusaLink',           note: '(the printer itself — usually NOT the camera IP)' },
  bambu:   { label: 'Bambu access code',          ph: 'blank = reuse the camera’s access code', note: '(same as the camera IP — the Bambu printer)' },
  klipper: { label: 'Moonraker API key (optional)', ph: 'usually leave blank',             note: '(the Moonraker host, e.g. a Pi — add :port if not 7125)' },
};

const statsSelected = new Set();

function showStatsFields() {
  const src = $('f-stats-source').value;
  $('grp-stats-fields').classList.toggle('hidden', src === 'none');
  $('stats-hint-prusa').classList.toggle('hidden', src !== 'prusa');
  $('stats-hint-bambu').classList.toggle('hidden', src !== 'bambu');
  $('stats-hint-klipper').classList.toggle('hidden', src !== 'klipper');
  const ui = STATS_UI[src];
  if (ui) {
    $('stats-cred-label').textContent = ui.label;
    $('f-stats-key').placeholder = ui.ph;
    $('stats-host-note').textContent = ui.note;
  }
  const valid = new Set(STAT_DEFS.optionsFor(src).map(([k]) => k));
  [...statsSelected].forEach((k) => { if (!valid.has(k)) statsSelected.delete(k); });
  updateStatLabel();
  if (!$('stats-dd-panel').classList.contains('hidden')) renderStatOptions();
}

function selectedStatFields() {
  return STAT_DEFS.optionsFor($('f-stats-source').value)
    .map(([k]) => k).filter((k) => statsSelected.has(k));
}

function updateStatLabel() {
  const sel = selectedStatFields();
  const lbl = $('stats-dd-label');
  lbl.classList.toggle('dd-placeholder', sel.length === 0);
  if (!sel.length) { lbl.textContent = 'Add statistics…'; return; }
  const names = sel.map((k) => STAT_DEFS.DEFS[k].label);
  lbl.textContent = names.length <= 2 ? names.join(', ') : `${names.length} statistics`;
}

function statOptionRow(key, def) {
  const row = document.createElement('label');
  row.className = 'dd-opt';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = statsSelected.has(key);
  cb.onchange = () => {
    if (cb.checked) statsSelected.add(key); else statsSelected.delete(key);
    updateStatLabel();
  };
  const span = document.createElement('span');
  span.textContent = def.label;
  row.append(cb, span);
  return row;
}

function renderStatOptions() {
  const q = ($('stats-dd-search').value || '').trim().toLowerCase();
  const opts = STAT_DEFS.optionsFor($('f-stats-source').value);
  const box = $('stats-dd-options');
  box.innerHTML = '';
  const shown = opts.filter(([, def]) => !q || def.label.toLowerCase().includes(q));
  shown.forEach(([key, def]) => box.appendChild(statOptionRow(key, def)));
  if (!shown.length) {
    const none = document.createElement('div');
    none.className = 'dd-empty';
    none.textContent = opts.length ? 'No match' : 'Pick a source first';
    box.appendChild(none);
  }
}

function openStatDd(open) {
  const panel = $('stats-dd-panel');
  const want = open === undefined ? panel.classList.contains('hidden') : open;
  panel.classList.toggle('hidden', !want);
  $('stats-dd-toggle').setAttribute('aria-expanded', want ? 'true' : 'false');
  if (want) { $('stats-dd-search').value = ''; renderStatOptions(); $('stats-dd-search').focus(); }
}

function gatherStats() {
  const statsSource = $('f-stats-source').value;
  if (statsSource === 'none') return { source: 'none' };
  const cred = $('f-stats-key').value.trim();
  const stats = {
    source: statsSource,
    host: $('f-stats-host').value.trim(),
    show_progress: $('f-stats-progress').checked,
    fields: selectedStatFields(),
  };
  if (statsSource === 'bambu') stats.access_code = cred;
  else stats.api_key = cred;
  return stats;
}

function setStatsKeyVisible(on) {
  $('f-stats-key-show').checked = on;
  $('f-stats-key').type = on ? 'text' : 'password';
}

function resetStatsForm() {
  $('f-stats-source').value = 'none'; $('f-stats-host').value = ''; $('f-stats-key').value = '';
  $('f-stats-progress').checked = false;
  statsSelected.clear(); updateStatLabel();
  setStatsKeyVisible(false);
}

function loadStatsForm(sc, keySaved) {
  $('f-stats-source').value = sc.source || 'none';
  $('f-stats-host').value = sc.host || '';
  $('f-stats-key').value = '';
  $('f-stats-progress').checked = !!sc.show_progress;
  statsSelected.clear();
  STAT_DEFS.fields(sc).forEach((k) => statsSelected.add(k));
  setStatsKeyVisible(false);
  showStatsFields();
  if (keySaved) $('f-stats-key').placeholder = 'saved — leave blank to keep';
}

$('f-stats-source').onchange = showStatsFields;
$('stats-dd-toggle').onclick = () => openStatDd();
$('stats-dd-search').addEventListener('input', renderStatOptions);
document.addEventListener('click', (e) => {
  if (!$('stats-dd').contains(e.target)) openStatDd(false);
});
$('f-stats-key-show').onchange = () => {
  $('f-stats-key').type = $('f-stats-key-show').checked ? 'text' : 'password';
};
