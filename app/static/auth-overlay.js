/* Console password overlay: the login card and the one-time "protect this console?" setup card.
 * initAuthOverlay(onSkip) wires the cards; authGate(onReady) decides which card, if any, to show. */
async function fetchAuthStatus() {
  try { return await (await fetch('/api/auth/status', { cache: 'no-store' })).json(); }
  catch (_) { return { enabled: false, authed: true, prompted: true }; }
}

function showAuth(which) {
  $('auth-layer').classList.remove('hidden');
  $('auth-login').classList.toggle('hidden', which !== 'login');
  $('auth-setup').classList.toggle('hidden', which !== 'setup');
  (which === 'login' ? $('auth-pw') : $('setup-pw')).focus();
}

async function doLogin() {
  const r = await fetch('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: $('auth-pw').value }),
  }).catch(() => null);
  if (r && r.ok) location.reload();
  else $('auth-err').classList.remove('hidden');
}

function setupErr(msg) {
  const e = $('setup-err');
  e.textContent = msg;
  e.classList.remove('hidden');
}

async function enablePassword() {
  const pw = $('setup-pw').value;
  if (pw.length < 4) return setupErr('Use at least 4 characters.');
  if (pw !== $('setup-pw2').value) return setupErr("The passwords don't match.");
  const r = await fetch('/api/auth/config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, password: pw }),
  }).catch(() => null);
  if (!(r && r.ok)) return setupErr('Could not save — try again.');
  location.reload();
}

async function skipPassword(onSkip) {
  try { await fetch('/api/auth/skip', { method: 'POST' }); } catch (_) {}
  $('auth-layer').classList.add('hidden');
  onSkip();
}

function initAuthOverlay(onSkip) {
  $('auth-go').onclick = doLogin;
  $('auth-pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
  $('setup-go').onclick = () => enablePassword();
  $('setup-skip').onclick = () => skipPassword(onSkip);
  $('setup-pw2').addEventListener('keydown', (e) => { if (e.key === 'Enter') enablePassword(); });
}

function authGate(st, onReady) {
  if (st.enabled && !st.authed) return showAuth('login');
  if (!st.prompted) return showAuth('setup');
  onReady();
}
