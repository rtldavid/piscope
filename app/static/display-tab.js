/* Display tab of the Manage page: shared console auto-advance, interval and grid settings.
 * Every change saves immediately and flashes a short confirmation. */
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
