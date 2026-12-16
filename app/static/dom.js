/* Shared DOM helpers for the PiScope pages: element lookup, HTML escaping, button flashes.
 * Loaded first on every page so later scripts can rely on these globals. */
const $ = (id) => document.getElementById(id);

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function flashBtn(btn, on, off) {
  btn.textContent = on;
  setTimeout(() => { btn.textContent = off; }, 1400);
}
