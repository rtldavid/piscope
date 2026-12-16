/* Telemetry in the console's top bar: the online-camera count and the clock.
 * Online counts come from the server's cached /api/status, never from probing feeds. */
async function checkStatus() {
  try {
    const st = await (await fetch('/api/status', { cache: 'no-store' })).json();
    $('t-online').textContent = cameras.filter((c) => st[c.id] !== false).length;
  } catch (_) {}
}

function tickClock() {
  $('t-clock').textContent = new Date().toLocaleTimeString('en-GB', { timeZone: 'America/Los_Angeles' });
}
