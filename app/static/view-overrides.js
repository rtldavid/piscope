/* Per-device view overrides behind the VIEW popover, kept only in this browser's localStorage.
 * An absent key means Auto (follow the shared console settings); overrides apply instantly. */
const VIEW_KEY = 'piscope_view';
let view = {};

function loadView() {
  try { view = JSON.parse(localStorage.getItem(VIEW_KEY) || '{}') || {}; } catch (_) { view = {}; }
}

function saveView() {
  if (Object.keys(view).length) localStorage.setItem(VIEW_KEY, JSON.stringify(view));
  else localStorage.removeItem(VIEW_KEY);
}

function effGrid() { return view.grid != null ? view.grid : !!display.grid; }
function effAdvance() { return view.auto_advance != null ? view.auto_advance : !!display.auto_advance; }

function applyView() {
  document.body.classList.toggle('hide-badges', view.badges === 'hidden');
  $('view-btn').classList.toggle('active', Object.keys(view).length > 0);
  if (cameras.length) applyDisplay();
  if (statCam) renderStats();
}

function renderViewPop() {
  document.querySelectorAll('#view-pop .vp-seg').forEach((seg) => {
    const cur = view[seg.dataset.k] == null ? '' : String(view[seg.dataset.k]);
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === cur));
  });
}

function setOverride(k, v) {
  if (v === '') delete view[k];
  else if (k === 'grid' || k === 'auto_advance') view[k] = v === 'true';
  else view[k] = v;
}

function viewChanged() { saveView(); renderViewPop(); applyView(); }

$('view-pop').addEventListener('click', (e) => {
  const b = e.target.closest('.vp-seg button');
  if (!b) return;
  setOverride(b.parentElement.dataset.k, b.dataset.v);
  viewChanged();
});
$('vp-reset').onclick = () => { view = {}; viewChanged(); };
$('view-btn').onclick = () => { renderViewPop(); $('view-pop').classList.toggle('hidden'); };
document.addEventListener('click', (e) => {
  if (!$('view-pop').classList.contains('hidden')
      && !e.target.closest('#view-pop') && !e.target.closest('#view-btn')) {
    $('view-pop').classList.add('hidden');
  }
});
window.addEventListener('storage', (e) => {
  if (e.key === VIEW_KEY) { loadView(); renderViewPop(); applyView(); }
});
