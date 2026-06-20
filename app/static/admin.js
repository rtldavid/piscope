const TYPE_LABEL = {
  ip: 'IP', rtsp: 'RTSP', bambu_x1: 'BAMBU X1', bambu_p1: 'BAMBU P1/A1',
  prusa_buddy: 'PRUSA', custom: 'CUSTOM',
};
const URL_HINTS = {
  ip: 'Most IP cams expose an MJPEG or snapshot URL. Check the camera manual or its web UI.',
  rtsp: 'Embed credentials in the URL if needed: rtsp://user:pass@192.168.1.40:554/Streaming/Channels/101',
};

// H264 sources are served via an ffmpeg transcode that can be kept warm.
// IP cams are native MJPEG and already switch instantly, so no toggle.
const H264_TYPES = new Set(['bambu_x1', 'bambu_p1', 'prusa_buddy', 'rtsp', 'custom']);

const $ = (id) => document.getElementById(id);
let cameras = [];

function showGroups() {
  const t = $('f-type').value;
  $('grp-url').classList.toggle('hidden', !(t === 'ip' || t === 'rtsp'));
  $('grp-bambu').classList.toggle('hidden', !(t === 'bambu_x1' || t === 'bambu_p1'));
  $('grp-prusa').classList.toggle('hidden', t !== 'prusa_buddy');
  $('grp-custom').classList.toggle('hidden', t !== 'custom');
  $('p1-extra').classList.toggle('hidden', t !== 'bambu_p1');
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
}
$('f-stats-source').onchange = showStatsFields;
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
      show_eta: $('f-stats-eta').checked,
      show_bed: $('f-stats-bed').checked,
    };
    if (statsSource === 'bambu') stats.access_code = cred;
    else stats.api_key = cred;
  }
  return { name, type, fields, stats };
}

function validate(c) {
  if (!c.name) return 'Give the camera a name.';
  if ((c.type === 'ip' || c.type === 'rtsp') && !c.fields.url) return 'Enter a stream URL.';
  if ((c.type === 'bambu_x1' || c.type === 'bambu_p1') && (!c.fields.ip || !c.fields.access_code)) return 'Enter the printer IP and access code.';
  if (c.type === 'prusa_buddy' && !c.fields.ip) return 'Enter the Buddy Cam IP.';
  if (c.type === 'custom' && !c.fields.source) return 'Enter a go2rtc source string.';
  if (c.stats && c.stats.source === 'prusa' && !c.stats.api_key) return 'Enter the PrusaLink API key, or set print stats to None.';
  if (c.stats && c.stats.source === 'bambu' && !c.stats.access_code && !(c.fields && c.fields.access_code)) return 'Enter the Bambu access code, or use a Bambu camera preset that already has it.';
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
  $('edit-id').value = '';
  $('f-name').value = ''; $('f-url').value = ''; $('f-ip').value = '';
  $('f-code').value = ''; $('f-source').value = ''; $('f-prusa-ip').value = '';
  $('f-stats-source').value = 'none'; $('f-stats-host').value = ''; $('f-stats-key').value = '';
  $('f-stats-progress').checked = false; $('f-stats-eta').checked = false; $('f-stats-bed').checked = false;
  $('f-stats-key-show').checked = false; $('f-stats-key').type = 'password';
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
  if (c.fields.ip) { $('f-ip').value = c.fields.ip; $('f-prusa-ip').value = c.fields.ip; }
  if (c.fields.access_code) $('f-code').value = c.fields.access_code;
  if (c.fields.source) $('f-source').value = c.fields.source;
  const sc = c.stats || {};
  $('f-stats-source').value = sc.source || 'none';
  $('f-stats-host').value = sc.host || '';
  $('f-stats-key').value = sc.api_key || sc.access_code || '';
  $('f-stats-progress').checked = !!sc.show_progress;
  $('f-stats-eta').checked = !!sc.show_eta;
  $('f-stats-bed').checked = !!sc.show_bed;
  $('f-stats-key-show').checked = false; $('f-stats-key').type = 'password';
  showStatsFields();
  $('form-title').textContent = 'Edit camera';
  $('save').textContent = 'Update camera';
  $('cancel').classList.remove('hidden');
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
  cameras = await (await fetch('/api/cameras')).json();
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
    li.innerHTML = `
      <span class="stat" id="st-${c.id}"></span>
      <span class="nm">${escapeHtml(c.name)}</span>
      <span class="tg">${TYPE_LABEL[c.type] || c.type}</span>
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
  return s.replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

showGroups();
showStatsFields();
load();
setInterval(checkStatus, 6000);

// PWA: register the root-scoped service worker.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
