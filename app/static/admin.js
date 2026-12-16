/* Manage page entrypoint, loaded last on admin.html after its tab scripts.
 * Opens the requested tab, then gates loading behind the optional console password. */
function startAdmin() {
  load();
  loadDisplay();
  loadRemote();
  setInterval(checkStatus, 6000);
}

async function authBoot() {
  const st = await fetchAuthStatus();
  renderSecurity(st);
  authGate(st, startAdmin);
}

initAuthOverlay(startAdmin);
switchTab(initialTab());
showGroups();
showStatsFields();
authBoot();
