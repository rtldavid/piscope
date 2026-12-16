/* Viewer console entrypoint, loaded last on index.html after its feature scripts.
 * Applies this device's view overrides, then gates boot behind the optional console password. */
async function authBoot() {
  authGate(await fetchAuthStatus(), boot);
}

loadView();
applyView();
initAuthOverlay(boot);
authBoot();
