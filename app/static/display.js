const $ = (id) => document.getElementById(id);
let savedTimer = null;

function flashSaved() {
  const s = $('saved');
  s.classList.add('on');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => s.classList.remove('on'), 1300);
}

async function save() {
  const body = {
    auto_advance: $('d-auto').checked,
    grid: $('d-grid').checked,
    interval: Number($('d-interval').value),
  };
  try {
    await fetch('/api/display', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    flashSaved();
  } catch (_) {}
}

async function load() {
  try {
    const d = await (await fetch('/api/display')).json();
    $('d-auto').checked = !!d.auto_advance;
    $('d-grid').checked = !!d.grid;
    $('d-interval').value = d.interval || 10;
    $('d-interval-val').textContent = d.interval || 10;
  } catch (_) {}
}

$('d-auto').onchange = save;
$('d-grid').onchange = save;
$('d-interval').oninput = () => { $('d-interval-val').textContent = $('d-interval').value; };
$('d-interval').onchange = save;

load();

// PWA: register the root-scoped service worker.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
