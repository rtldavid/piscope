/* Add/edit camera form on the Feeds tab: per-type fields, validation, save.
 * Stored credentials never come back from the server, so a blank secret on edit means keep it. */
const URL_HINTS = {
  ip: 'Most IP cams expose an MJPEG or snapshot URL. Check the camera manual or its web UI.',
  rtsp: 'Embed credentials in the URL if needed: rtsp://user:pass@192.168.1.40:554/Streaming/Channels/101',
};
const DEFAULT_CODE_PH = '8-digit code from the printer screen';
let editingSecrets = { code: false, key: false };

const isUrlType = (t) => t === 'ip' || t === 'rtsp';
const isBambuType = (t) => t === 'bambu_x1' || t === 'bambu_p1';

function showGroups() {
  const t = $('f-type').value;
  $('grp-url').classList.toggle('hidden', !isUrlType(t));
  $('grp-bambu').classList.toggle('hidden', !isBambuType(t));
  $('grp-prusa').classList.toggle('hidden', t !== 'prusa_buddy');
  $('grp-custom').classList.toggle('hidden', t !== 'custom');
  $('p1-extra').classList.toggle('hidden', t !== 'bambu_p1');
  $('grp-transcode').classList.toggle('hidden', t !== 'ip');
  $('grp-remote-quality').classList.toggle('hidden', !isH264({ type: t, transcode: $('f-transcode').value }));
  if (URL_HINTS[t]) $('hint-url').textContent = URL_HINTS[t];
}

function gatherFields(type) {
  if (isUrlType(type)) return { url: $('f-url').value.trim() };
  if (isBambuType(type)) return { ip: $('f-ip').value.trim(), access_code: $('f-code').value.trim() };
  if (type === 'prusa_buddy') return { ip: $('f-prusa-ip').value.trim() };
  if (type === 'custom') return { source: $('f-source').value.trim() };
  return {};
}

function gather() {
  const type = $('f-type').value;
  const name = $('f-name').value.trim();
  const fields = gatherFields(type);
  const stats = gatherStats();
  const transcode = type === 'ip' ? $('f-transcode').value : 'off';
  return {
    name, type, fields, stats, transcode,
    remote_quality: isH264({ type, transcode }) && $('f-remote-quality').value === 'low' ? 'low' : 'full',
    show_badge: $('f-show-badge').checked,
  };
}

function validateFeed(c) {
  if (!c.name) return 'Give the camera a name.';
  if (isUrlType(c.type) && !c.fields.url) return 'Enter a stream URL.';
  if (isBambuType(c.type) && (!c.fields.ip || (!c.fields.access_code && !editingSecrets.code))) return 'Enter the printer IP and access code.';
  if (c.type === 'prusa_buddy' && !c.fields.ip) return 'Enter the Buddy Cam IP.';
  if (c.type === 'custom' && !c.fields.source) return 'Enter a go2rtc source string.';
  return null;
}

function validateStats(c) {
  const s = c.stats;
  if (!s) return null;
  if (s.source === 'prusa' && !s.api_key && !editingSecrets.key) return 'Enter the PrusaLink API key, or set print stats to None.';
  if (s.source === 'bambu' && !s.access_code && !editingSecrets.key && !(c.fields && c.fields.access_code) && !editingSecrets.code) return 'Enter the Bambu access code, or use a Bambu camera preset that already has it.';
  if (s.source === 'klipper' && !s.host && !(c.fields && c.fields.ip)) return 'Enter the Moonraker host (IP).';
  return null;
}

function validate(c) {
  return validateFeed(c) || validateStats(c);
}

async function saveCam() {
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
}

function setFormMode(editing) {
  $('form-title').textContent = editing ? 'Edit camera' : 'Add a camera';
  $('save').textContent = editing ? 'Update camera' : 'Save camera';
  $('cancel').classList.toggle('hidden', !editing);
}

function resetForm() {
  editingSecrets = { code: false, key: false };
  $('f-code').placeholder = DEFAULT_CODE_PH;
  $('edit-id').value = '';
  $('f-name').value = ''; $('f-url').value = ''; $('f-ip').value = '';
  $('f-code').value = ''; $('f-source').value = ''; $('f-prusa-ip').value = '';
  resetStatsForm();
  $('f-remote-quality').value = 'full'; $('f-show-badge').checked = true;
  $('f-transcode').value = 'off';
  $('f-type').value = 'ip';
  setFormMode(false);
  showGroups();
  showStatsFields();
}

function loadFeedFields(c) {
  if (c.fields.url) $('f-url').value = c.fields.url;
  if ((c.fields.url || '').includes('•')) {
    $('hint-url').textContent = 'Password hidden — to change this URL, retype it in full (password included). Everything else saves fine as-is.';
  }
  if (c.fields.ip) { $('f-ip').value = c.fields.ip; $('f-prusa-ip').value = c.fields.ip; }
  if (c.fields.source) $('f-source').value = c.fields.source;
}

function editCam(c) {
  $('edit-id').value = c.id;
  $('f-name').value = c.name;
  $('f-type').value = c.type;
  $('f-transcode').value = c.transcode || 'off';
  showGroups();
  loadFeedFields(c);
  const sc = c.stats || {};
  editingSecrets = { code: !!c.fields.access_code_set, key: !!(sc.api_key_set || sc.access_code_set) };
  $('f-code').value = '';
  $('f-code').placeholder = editingSecrets.code ? 'saved — leave blank to keep' : DEFAULT_CODE_PH;
  $('f-remote-quality').value = c.remote_quality === 'low' ? 'low' : 'full';
  $('f-show-badge').checked = c.show_badge !== false;
  loadStatsForm(sc, editingSecrets.key);
  setFormMode(true);
  switchTab('feeds');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

$('f-type').onchange = showGroups;
$('f-transcode').onchange = showGroups;
$('save').onclick = saveCam;
$('cancel').onclick = resetForm;
