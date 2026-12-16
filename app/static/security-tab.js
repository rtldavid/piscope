/* Security tab of the Manage page: turn the console password on, change it or turn it off.
 * Changes need the current password unless this device already holds a session. */
function renderSecurity(st) {
  $('sec-state').innerHTML = st.enabled
    ? 'Password protection is <b>on</b> — every device must unlock the console.'
    : 'Password protection is <b>off</b> — anyone on your network can view feeds and change settings.';
  $('sec-cur-wrap').classList.toggle('hidden', !st.enabled);
  $('sec-off').classList.toggle('hidden', !st.enabled);
  $('sec-save').textContent = st.enabled ? 'Change password' : 'Enable password';
}

async function postAuthConfig(body) {
  return fetch('/api/auth/config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, current_password: $('sec-cur').value }),
  });
}

async function securityChanged() {
  $('sec-pw').value = $('sec-pw2').value = $('sec-cur').value = '';
  renderSecurity(await fetchAuthStatus());
}

$('sec-save').onclick = async () => {
  const pw = $('sec-pw').value;
  if (pw.length < 4) return alert('Use at least 4 characters.');
  if (pw !== $('sec-pw2').value) return alert("The passwords don't match.");
  const r = await postAuthConfig({ enabled: true, password: pw });
  if (!r.ok) return alert('Save failed — check the current password.');
  await securityChanged();
  flashBtn($('sec-save'), 'Saved ✓', 'Change password');
};

$('sec-off').onclick = async () => {
  if (!confirm('Turn the password off? Anyone on your network will have full access again.')) return;
  const r = await postAuthConfig({ enabled: false });
  if (!r.ok) return alert('Failed — enter the current password above first.');
  await securityChanged();
};
