const TYPE_LABEL = {
  ip: 'IP', rtsp: 'RTSP', bambu_x1: 'BAMBU X1', bambu_p1: 'BAMBU P1/A1',
  prusa_buddy: 'PRUSA', custom: 'CUSTOM',
};
const URL_HINTS = {
  ip: 'Most IP cams expose an MJPEG or snapshot URL. Check the camera manual or its web UI.',
  rtsp: 'Embed credentials in the URL if needed: rtsp://user:pass@192.168.1.40:554/Streaming/Channels/101',
};

// H264 sources are served via an ffmpeg transcode that can be kept warm, and are
// the only ones with a downscaled remote variant. IP cams are native MJPEG.
const H264_TYPES = new Set(['bambu_x1', 'bambu_p1', 'prusa_buddy', 'rtsp', 'custom']);

const $ = (id) => document.getElementById(id);
let cameras = [];

const DEFAULT_CODE_PH = '8-digit code from the printer screen';
// Credentials never come back from the server (only *_set flags), so track
// whether one is saved for the camera being edited — a blank field then means
// "keep the stored one" instead of "missing".
let editingSecrets = { code: false, key: false };

// --------------------------------------------------------------------------- //
// Tabs
// --------------------------------------------------------------------------- //
function switchTab(name) {
  document.querySelectorAll('#tabs .tab').forEach((b) => {
    b.classList.toggle('on', b.dataset.tab === name);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('hidden', p.id !== `panel-${name}`);
  });
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
}

function initialTab() {
  const h = location.hash.replace('#', '');
  if (['feeds', 'display', 'remote', 'security'].includes(h)) return h;
  if (location.pathname === '/display') return 'display';
  if (location.pathname === '/remote') return 'remote';
  return 'feeds';
}

document.querySelectorAll('#tabs .tab').forEach((b) => {
  b.onclick = () => switchTab(b.dataset.tab);
});

// --------------------------------------------------------------------------- //
// Feed form
// --------------------------------------------------------------------------- //
function showGroups() {
  const t = $('f-type').value;
  $('grp-url').classList.toggle('hidden', !(t === 'ip' || t === 'rtsp'));
  $('grp-bambu').classList.toggle('hidden', !(t === 'bambu_x1' || t === 'bambu_p1'));
  $('grp-prusa').classList.toggle('hidden', t !== 'prusa_buddy');
  $('grp-custom').classList.toggle('hidden', t !== 'custom');
  $('p1-extra').classList.toggle('hidden', t !== 'bambu_p1');
  // The ~480p remote downscale only exists for H264 feeds.
  $('grp-remote-quality').classList.toggle('hidden', !H264_TYPES.has(t));
  if (URL_HINTS[t]) $('hint-url').textContent = URL_HINTS[t];
}
$('f-type').onchange = showGroups;

const STATS_UI = {
  prusa:   { label: 'PrusaLink API key',          ph: 'API key from PrusaLink',           note: '(the printer itself — usually NOT the camera IP)' },
  bambu:   { label: 'Bambu access code',          ph: 'blank = reuse the camera’s access code', note: '(same as the camera IP — the Bambu printer)' },
  klipper: { label: 'Moonraker API key (optional)', ph: 'usually leave blank',             note: '(the Moonraker host, e.g. a Pi — add :port if not 7125)' },
};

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
  // Drop any picked stat the new source can't provide, then refresh the picker.
  const valid = new Set(STAT_DEFS.optionsFor(src).map(([k]) => k));
  [...statsSelected].forEach((k) => { if (!valid.has(k)) statsSelected.delete(k); });
  updateStatLabel();
  if (!$('stats-dd-panel').classList.contains('hidden')) renderStatOptions();
}
$('f-stats-source').onchange = showStatsFields;

// ---- searchable multi-select stat picker ------------------------------------
const statsSelected = new Set();   // field keys chosen for this camera

// Selected fields in catalog order (what gets saved / rendered).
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

function renderStatOptions() {
  const q = ($('stats-dd-search').value || '').trim().toLowerCase();
  const opts = STAT_DEFS.optionsFor($('f-stats-source').value);
  const box = $('stats-dd-options');
  box.innerHTML = '';
  let shown = 0;
  opts.forEach(([key, def]) => {
    if (q && !def.label.toLowerCase().includes(q)) return;
    shown++;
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
    box.appendChild(row);
  });
  if (!shown) {
    const empty = document.createElement('div');
    empty.className = 'dd-empty';
    empty.textContent = opts.length ? 'No match' : 'Pick a source first';
    box.appendChild(empty);
  }
}

function openStatDd(open) {
  const panel = $('stats-dd-panel');
  const want = open === undefined ? panel.classList.contains('hidden') : open;
  panel.classList.toggle('hidden', !want);
  $('stats-dd-toggle').setAttribute('aria-expanded', want ? 'true' : 'false');
  if (want) { $('stats-dd-search').value = ''; renderStatOptions(); $('stats-dd-search').focus(); }
}
$('stats-dd-toggle').onclick = () => openStatDd();
$('stats-dd-search').addEventListener('input', renderStatOptions);
document.addEventListener('click', (e) => {
  if (!$('stats-dd').contains(e.target)) openStatDd(false);
});
$('f-stats-key-show').onchange = () => {
  $('f-stats-key').type = $('f-stats-key-show').checked ? 'text' : 'password';
};

function gather() {
  const type = $('f-type').value;
  const name = $('f-name').value.trim();
  let fields = {};
  if (type === 'ip' || type === 'rtsp') fields = { url: $('f-url').value.trim() };
  else if (type === 'bambu_x1' || type === 'bambu_p1') fields = { ip: $('f-ip').value.trim(), access_code: $('f-code').value.trim() };
  else if (type === 'prusa_buddy') fields = { ip: $('f-prusa-ip').value.trim() };
  else if (type === 'custom') fields = { source: $('f-source').value.trim() };

  const statsSource = $('f-stats-source').value;
  let stats = { source: 'none' };
  if (statsSource !== 'none') {
    const cred = $('f-stats-key').value.trim();
    stats = {
      source: statsSource,
      host: $('f-stats-host').value.trim(),
      show_progress: $('f-stats-progress').checked,
      fields: selectedStatFields(),
    };
    if (statsSource === 'bambu') stats.access_code = cred;
    else stats.api_key = cred;
  }
  return {
    name, type, fields, stats,
    remote_quality: H264_TYPES.has(type) && $('f-remote-quality').value === 'low' ? 'low' : 'full',
    show_badge: $('f-show-badge').checked,
  };
}

function validate(c) {
  if (!c.name) return 'Give the camera a name.';
  if ((c.type === 'ip' || c.type === 'rtsp') && !c.fields.url) return 'Enter a stream URL.';
  if ((c.type === 'bambu_x1' || c.type === 'bambu_p1') && (!c.fields.ip || (!c.fields.access_code && !editingSecrets.code))) return 'Enter the printer IP and access code.';
  if (c.type === 'prusa_buddy' && !c.fields.ip) return 'Enter the Buddy Cam IP.';
  if (c.type === 'custom' && !c.fields.source) return 'Enter a go2rtc source string.';
  if (c.stats && c.stats.source === 'prusa' && !c.stats.api_key && !editingSecrets.key) return 'Enter the PrusaLink API key, or set print stats to None.';
  if (c.stats && c.stats.source === 'bambu' && !c.stats.access_code && !editingSecrets.key && !(c.fields && c.fields.access_code) && !editingSecrets.code) return 'Enter the Bambu access code, or use a Bambu camera preset that already has it.';
  if (c.stats && c.stats.source === 'klipper' && !c.stats.host && !(c.fields && c.fields.ip)) return 'Enter the Moonraker host (IP).';
  return null;
}

$('save').onclick = async () => {
  const c = gather();
  const err = validate(c);
  if (err) return alert(err);
  const editId = $('edit-id').value;
  const url = editId ? `/api/cameras/${editId}` : '/api/cameras';
  const method = editId ? 'PUT' : 'POST';
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c) });
  if (!res.ok) return alert('Save failed: ' + (await res.text()));
  resetForm();
  load();
};

$('cancel').onclick = resetForm;

function resetForm() {
  editingSecrets = { code: false, key: false };
  $('f-code').placeholder = DEFAULT_CODE_PH;
  $('edit-id').value = '';
  $('f-name').value = ''; $('f-url').value = ''; $('f-ip').value = '';
  $('f-code').value = ''; $('f-source').value = ''; $('f-prusa-ip').value = '';
  $('f-stats-source').value = 'none'; $('f-stats-host').value = ''; $('f-stats-key').value = '';
  $('f-stats-progress').checked = false;
  statsSelected.clear(); updateStatLabel();
  $('f-stats-key-show').checked = false; $('f-stats-key').type = 'password';
  $('f-remote-quality').value = 'full'; $('f-show-badge').checked = true;
  $('f-type').value = 'ip';
  $('form-title').textContent = 'Add a camera';
  $('save').textContent = 'Save camera';
  $('cancel').classList.add('hidden');
  showGroups();
  showStatsFields();
}

function editCam(c) {
  $('edit-id').value = c.id;
  $('f-name').value = c.name;
  $('f-type').value = c.type;
  showGroups();
  if (c.fields.url) $('f-url').value = c.fields.url;
  if ((c.fields.url || '').includes('•')) {
    $('hint-url').textContent = 'Password hidden — to change this URL, retype it in full (password included). Everything else saves fine as-is.';
  }
  if (c.fields.ip) { $('f-ip').value = c.fields.ip; $('f-prusa-ip').value = c.fields.ip; }
  if (c.fields.source) $('f-source').value = c.fields.source;
  const sc = c.stats || {};
  editingSecrets = { code: !!c.fields.access_code_set, key: !!(sc.api_key_set || sc.access_code_set) };
  $('f-code').value = '';
  $('f-code').placeholder = editingSecrets.code ? 'saved — leave blank to keep' : DEFAULT_CODE_PH;
  $('f-remote-quality').value = c.remote_quality === 'low' ? 'low' : 'full';
  $('f-show-badge').checked = c.show_badge !== false;
  $('f-stats-source').value = sc.source || 'none';
  $('f-stats-host').value = sc.host || '';
  $('f-stats-key').value = '';
  $('f-stats-progress').checked = !!sc.show_progress;
  statsSelected.clear();
  STAT_DEFS.fields(sc).forEach((k) => statsSelected.add(k));
  // showStatsFields() below prunes to the source and refreshes the picker label
  $('f-stats-key-show').checked = false; $('f-stats-key').type = 'password';
  showStatsFields();
  if (editingSecrets.key) $('f-stats-key').placeholder = 'saved — leave blank to keep';
  $('form-title').textContent = 'Edit camera';
  $('save').textContent = 'Update camera';
  $('cancel').classList.remove('hidden');
  switchTab('feeds');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function toggleWarm(c) {
  await fetch(`/api/cameras/${c.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keep_warm: !c.keep_warm }),
  });
  load();
}

async function removeCam(c) {
  if (!confirm(`Delete "${c.name}"?`)) return;
  await fetch(`/api/cameras/${c.id}`, { method: 'DELETE' });
  load();
}

async function move(i, dir) {
  const j = i + dir;
  if (j < 0 || j >= cameras.length) return;
  [cameras[i], cameras[j]] = [cameras[j], cameras[i]];
  await fetch('/api/cameras/reorder', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ order: cameras.map(c => c.id) }),
  });
  render();
}

async function load() {
  const r = await fetch('/api/cameras');
  if (r.status === 401) return showAuth('login');   // session expired
  cameras = await r.json();
  render();
  checkStatus();
}

function render() {
  const list = $('list');
  list.innerHTML = '';
  $('list-empty').style.display = cameras.length ? 'none' : 'block';
  cameras.forEach((c, i) => {
    const li = document.createElement('li');
    li.className = 'cam-item';
    const warmBtn = H264_TYPES.has(c.type)
      ? `<button class="ghost warm ${c.keep_warm ? 'on' : ''}" data-warm
           title="Keep this stream warm for instant switching (uses ~1 CPU core while on)">
           WARM ${c.keep_warm ? '●' : '○'}</button>`
      : '';
    const ldTag = c.remote_quality === 'low' ? '<span class="tg ld" title="Downscaled ~480p for remote">LD</span>' : '';
    li.innerHTML = `
      <span class="stat" id="st-${c.id}"></span>
      <span class="nm">${escapeHtml(c.name)}</span>
      <span class="tg">${TYPE_LABEL[c.type] || c.type}</span>
      ${ldTag}
      <span class="actions">
        ${warmBtn}
        <button class="ghost" data-up>▲</button>
        <button class="ghost" data-down>▼</button>
        <button class="ghost" data-edit>Edit</button>
        <button class="danger" data-del>Delete</button>
      </span>`;
    const wb = li.querySelector('[data-warm]');
    if (wb) wb.onclick = () => toggleWarm(c);
    li.querySelector('[data-up]').onclick = () => move(i, -1);
    li.querySelector('[data-down]').onclick = () => move(i, 1);
    li.querySelector('[data-edit]').onclick = () => editCam(c);
    li.querySelector('[data-del]').onclick = () => removeCam(c);
    list.appendChild(li);
  });
}

async function checkStatus() {
  cameras.forEach(async (c) => {
    const dot = $('st-' + c.id);
    if (!dot) return;
    try {
      const r = await fetch(`/proxy/frame.jpeg?src=${encodeURIComponent(c.id)}&_=${Date.now()}`, { cache: 'no-store' });
      dot.className = 'stat ' + (r.ok ? 'on' : 'off');
    } catch (_) { dot.className = 'stat off'; }
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

// --------------------------------------------------------------------------- //
// Display tab
// --------------------------------------------------------------------------- //
let dSavedTimer = null;
function flashDisplaySaved() {
  const s = $('d-saved');
  s.classList.add('on');
  clearTimeout(dSavedTimer);
  dSavedTimer = setTimeout(() => s.classList.remove('on'), 1300);
}

async function saveDisplay() {
  try {
    await fetch('/api/display', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        auto_advance: $('d-auto').checked,
        grid: $('d-grid').checked,
        interval: Number($('d-interval').value),
      }),
    });
    flashDisplaySaved();
  } catch (_) {}
}

async function loadDisplay() {
  try {
    const d = await (await fetch('/api/display')).json();
    $('d-auto').checked = !!d.auto_advance;
    $('d-grid').checked = !!d.grid;
    $('d-interval').value = d.interval || 10;
    $('d-interval-val').textContent = d.interval || 10;
  } catch (_) {}
}

$('d-auto').onchange = saveDisplay;
$('d-grid').onchange = saveDisplay;
$('d-interval').oninput = () => { $('d-interval-val').textContent = $('d-interval').value; };
$('d-interval').onchange = saveDisplay;

// --------------------------------------------------------------------------- //
// Remote Access tab
// --------------------------------------------------------------------------- //
function renderQR() {
  const u = $('r-url').value.trim();
  if (u) {
    $('r-qr').innerHTML = `<img alt="QR code for ${u}" src="/remote/qr.svg?data=${encodeURIComponent(u)}">`;
    $('r-qr-hint').innerHTML =
      "Scan with your phone's camera to open PiScope, then <b>Add to Home Screen / Install</b>.";
  } else {
    $('r-qr').innerHTML = '';
    $('r-qr-hint').textContent = 'Enter your URL above to get a scannable QR code.';
  }
}

function flashBtn(btn, on, off) {
  btn.textContent = on;
  setTimeout(() => { btn.textContent = off; }, 1400);
}

async function saveRemote() {
  const u = $('r-url').value.trim();
  await fetch('/api/remote', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: u }),
  });
  flashBtn($('r-save'), 'Saved ✓', 'Save');
}

function copyFrom(id, btn) {
  const el = $(id);
  const text = (el.value !== undefined ? el.value : el.textContent).trim();
  if (!text) return;
  navigator.clipboard?.writeText(text);
  if (btn) flashBtn(btn, 'Copied', 'Copy');
}

async function loadRemote() {
  let saved = {};
  try { saved = await (await fetch('/api/remote')).json(); } catch (_) {}
  if (saved.url) $('r-url').value = saved.url;
  renderQR();
}

$('r-url').addEventListener('input', renderQR);
$('r-save').onclick = saveRemote;
$('r-open').onclick = () => { const u = $('r-url').value.trim(); if (u) window.open(u, '_blank'); };
document.querySelectorAll('.copy').forEach((b) => { b.onclick = () => copyFrom(b.dataset.copy, b); });

// --------------------------------------------------------------------------- //
// Security tab + login / first-run overlays
// --------------------------------------------------------------------------- //
async function fetchAuthStatus() {
  try { return await (await fetch('/api/auth/status', { cache: 'no-store' })).json(); }
  catch (_) { return { enabled: false, authed: true, prompted: true }; }
}

function renderSecurity(st) {
  $('sec-state').innerHTML = st.enabled
    ? 'Password protection is <b>on</b> — every device must unlock the console.'
    : 'Password protection is <b>off</b> — anyone on your network can view feeds and change settings.';
  $('sec-cur-wrap').classList.toggle('hidden', !st.enabled);
  $('sec-off').classList.toggle('hidden', !st.enabled);
  $('sec-save').textContent = st.enabled ? 'Change password' : 'Enable password';
}

$('sec-save').onclick = async () => {
  const pw = $('sec-pw').value;
  if (pw.length < 4) return alert('Use at least 4 characters.');
  if (pw !== $('sec-pw2').value) return alert("The passwords don't match.");
  const r = await fetch('/api/auth/config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, password: pw, current_password: $('sec-cur').value }),
  });
  if (!r.ok) return alert('Save failed — check the current password.');
  $('sec-pw').value = $('sec-pw2').value = $('sec-cur').value = '';
  renderSecurity(await fetchAuthStatus());
  flashBtn($('sec-save'), 'Saved ✓', 'Change password');
};

$('sec-off').onclick = async () => {
  if (!confirm('Turn the password off? Anyone on your network will have full access again.')) return;
  const r = await fetch('/api/auth/config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false, current_password: $('sec-cur').value }),
  });
  if (!r.ok) return alert('Failed — enter the current password above first.');
  $('sec-pw').value = $('sec-pw2').value = $('sec-cur').value = '';
  renderSecurity(await fetchAuthStatus());
};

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
  startAdmin();
}

$('auth-go').onclick = doLogin;
$('auth-pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
$('setup-go').onclick = () => doSetup(true);
$('setup-skip').onclick = () => doSetup(false);
$('setup-pw2').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSetup(true); });

// --------------------------------------------------------------------------- //
// Boot
// --------------------------------------------------------------------------- //
function startAdmin() {
  load();
  loadDisplay();
  loadRemote();
  setInterval(checkStatus, 6000);
}

async function authBoot() {
  const st = await fetchAuthStatus();
  renderSecurity(st);
  if (st.enabled && !st.authed) return showAuth('login');
  if (!st.prompted) return showAuth('setup');
  startAdmin();
}

switchTab(initialTab());
showGroups();
showStatsFields();
authBoot();

// PWA: register the root-scoped service worker.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
