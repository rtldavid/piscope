/* Saved-camera list on the Feeds tab with reachability dots and per-row actions.
 * Rows can be reordered, edited, deleted or toggled to keep their stream warm. */
let cameras = [];

async function putCam(id, body) {
  await fetch(`/api/cameras/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function toggleWarm(c) {
  await putCam(c.id, { keep_warm: !c.keep_warm });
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
  if (r.status === 401) return showAuth('login');
  cameras = await r.json();
  render();
  checkStatus();
}

function camRowHtml(c) {
  const warmBtn = isH264(c)
    ? `<button class="ghost warm ${c.keep_warm ? 'on' : ''}" data-warm
         title="Keep this stream warm for instant switching (uses ~1 CPU core while on)">
         WARM ${c.keep_warm ? '●' : '○'}</button>`
    : '';
  const ldTag = c.remote_quality === 'low' ? '<span class="tg ld" title="Downscaled ~480p for remote">LD</span>' : '';
  const xcTag = isTranscodedIp(c)
    ? `<span class="tg ld" title="Re-encoded to H264 on the Pi">H264${c.transcode === '720' ? ' 720p' : ''}</span>` : '';
  return `
      <span class="stat" id="st-${c.id}"></span>
      <span class="nm">${escapeHtml(c.name)}</span>
      <span class="tg">${TYPE_LABEL[c.type] || c.type}</span>
      ${xcTag}${ldTag}
      <span class="actions">
        ${warmBtn}
        <button class="ghost" data-up>▲</button>
        <button class="ghost" data-down>▼</button>
        <button class="ghost" data-edit>Edit</button>
        <button class="danger" data-del>Delete</button>
      </span>`;
}

function camRow(c, i) {
  const li = document.createElement('li');
  li.className = 'cam-item';
  li.innerHTML = camRowHtml(c);
  const wb = li.querySelector('[data-warm]');
  if (wb) wb.onclick = () => toggleWarm(c);
  li.querySelector('[data-up]').onclick = () => move(i, -1);
  li.querySelector('[data-down]').onclick = () => move(i, 1);
  li.querySelector('[data-edit]').onclick = () => editCam(c);
  li.querySelector('[data-del]').onclick = () => removeCam(c);
  return li;
}

function render() {
  const list = $('list');
  list.innerHTML = '';
  $('list-empty').style.display = cameras.length ? 'none' : 'block';
  cameras.forEach((c, i) => list.appendChild(camRow(c, i)));
}

async function checkStatus() {
  let st = {};
  try { st = await (await fetch('/api/status', { cache: 'no-store' })).json(); } catch (_) { return; }
  cameras.forEach((c) => {
    const dot = $('st-' + c.id);
    if (dot) dot.className = 'stat ' + (st[c.id] === false ? 'off' : 'on');
  });
}
