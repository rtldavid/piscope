/* Status indicators over the single feed: LIVE dot, transport badge, NO SIGNAL screen, spinner.
 * The player's callbacks drive these so the dot always matches what is on screen. */
function setRec(state) {
  const rec = $('rec');
  rec.classList.toggle('off', state === 'off');
  rec.classList.toggle('wait', state === 'wait');
  $('rec-label').textContent =
    state === 'live' ? 'LIVE' : state === 'off' ? 'NO SIGNAL' : 'CONNECTING';
}

function setBadge(mode) {
  const b = $('encode-badge');
  if (!b) return;
  b.textContent = mode || '';
  b.classList.toggle('hidden', !mode);
}

function setNoSignal(on) {
  const el = $('no-signal');
  if (el) el.classList.toggle('hidden', !on);
}

function setSpinner(on) {
  const el = $('spinner');
  if (el) el.classList.toggle('hidden', !on);
}

function clearIndicators() {
  setBadge(null); setNoSignal(false); setSpinner(false);
}
