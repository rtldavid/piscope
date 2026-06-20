const $ = (id) => document.getElementById(id);

function renderQR() {
  const u = $('url').value.trim();
  if (u) {
    $('qr').innerHTML = `<img alt="QR code for ${u}" src="/remote/qr.svg?data=${encodeURIComponent(u)}">`;
    $('qr-hint').innerHTML =
      "Scan with your phone's camera to open PiScope, then <b>Add to Home Screen / Install</b>.";
  } else {
    $('qr').innerHTML = '';
    $('qr-hint').textContent = 'Enter your URL above to get a scannable QR code.';
  }
}

async function save() {
  const u = $('url').value.trim();
  await fetch('/api/remote', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: u }),
  });
  flash($('save'), 'Saved ✓', 'Save');
}

function flash(btn, on, off) {
  btn.textContent = on;
  setTimeout(() => { btn.textContent = off; }, 1400);
}

function copyFrom(id, btn) {
  const el = $(id);
  const text = (el.value !== undefined ? el.value : el.textContent).trim();
  if (!text) return;
  navigator.clipboard?.writeText(text);
  if (btn) flash(btn, 'Copied', 'Copy');
}

async function init() {
  let saved = {};
  try { saved = await (await fetch('/api/remote')).json(); } catch (_) {}
  if (saved.url) $('url').value = saved.url;
  renderQR();

  $('url').addEventListener('input', renderQR);
  $('save').onclick = save;
  $('open').onclick = () => { const u = $('url').value.trim(); if (u) window.open(u, '_blank'); };
  document.querySelectorAll('.copy').forEach((b) => {
    b.onclick = () => copyFrom(b.dataset.copy, b);
  });
}

init();
