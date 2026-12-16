/* Remote Access tab of the Manage page: the saved tailnet URL, its QR code and copy buttons.
 * The QR image is rendered server-side at /remote/qr.svg. */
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
