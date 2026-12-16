/* Tab switching on the unified Manage page, mirrored into the URL hash.
 * Legacy /display and /remote paths open their matching tab. */
const ADMIN_TABS = ['feeds', 'display', 'remote', 'security'];

function switchTab(name) {
  document.querySelectorAll('#tabs .tab').forEach((b) => {
    b.classList.toggle('on', b.dataset.tab === name);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('hidden', p.id !== `panel-${name}`);
  });
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
}

function initialTab() {
  const h = location.hash.replace('#', '');
  if (ADMIN_TABS.includes(h)) return h;
  if (location.pathname === '/display') return 'display';
  if (location.pathname === '/remote') return 'remote';
  return 'feeds';
}

document.querySelectorAll('#tabs .tab').forEach((b) => {
  b.onclick = () => switchTab(b.dataset.tab);
});
