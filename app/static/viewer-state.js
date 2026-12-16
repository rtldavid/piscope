/* Shared state of the viewer console: the camera list, current feed and console settings.
 * Every other viewer script reads and updates these globals. */
let cameras = [];
let current = 0;
let cfg = { webrtc_enabled: false };
let display = { auto_advance: false, interval: 10, grid: false };
let feedPlayer = null;

const feed = $('feed'), meta = $('meta'), empty = $('empty'), idxEl = $('index');

async function fetchStats(camId) {
  try {
    return await (await fetch(`/api/cameras/${camId}/stats?_=${Date.now()}`, { cache: 'no-store' })).json();
  } catch (_) { return {}; }
}
