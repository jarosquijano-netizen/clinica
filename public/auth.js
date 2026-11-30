(() => {
  const form = document.getElementById('auth-form');
  const message = document.getElementById('auth-message');
  const nameField = document.getElementById('name-field');
  const nameInput = document.getElementById('name');
  const emailInput = document.getElementById('email');
  const passwordInput = document.getElementById('password');
  const submit = document.getElementById('auth-submit');
  const submitLabel = document.getElementById('submit-label');
  const termsText = document.getElementById('terms-text');
  const tabs = [...document.querySelectorAll('[data-mode]')];
  let mode = 'signin';

  function setMessage(node, text, kind = '') {
    node.textContent = text;
    node.className = `message${kind ? ` ${kind}` : ''}`;
  }

  function selectMode(next) {
    mode = next;
    tabs.forEach(tab => tab.setAttribute('aria-selected', String(tab.dataset.mode === mode)));
    const signup = mode === 'signup';
    nameField.hidden = !signup;
    nameInput.required = signup;
    passwordInput.autocomplete = signup ? 'new-password' : 'current-password';
    document.getElementById('auth-title').textContent = signup ? 'Create your account' : 'Welcome back, Doctor';
    document.getElementById('auth-subtitle').textContent = signup ? 'Create an account to save your learning and continue on any device.' : 'Sign in to continue your learning.';
    submitLabel.textContent = signup ? 'Create your account' : 'Sign in to your account';
    termsText.textContent = signup
      ? 'Your learning progress is linked to your account. Voice samples are deleted after scoring.'
      : 'Your account keeps your learning progress together. Voice samples are deleted after scoring.';
    setMessage(message, '');
  }

  tabs.forEach(tab => tab.addEventListener('click', () => selectMode(tab.dataset.mode)));
  document.getElementById('password-toggle').addEventListener('click', event => {
    const button = event.currentTarget;
    const reveal = passwordInput.type === 'password';
    passwordInput.type = reveal ? 'text' : 'password';
    button.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');
  });

  async function requestJson(path, options = {}) {
    const response = await fetch(path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }, ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'The request could not be completed.');
    return data;
  }

  requestJson('/api/auth/config').then(config => {
    if (!config.registrationEnabled) document.querySelector('.tabs').hidden = true;
  }).catch(() => {});

  async function importLegacyProgress() {
    let local;
    try { local = JSON.parse(localStorage.getItem('clinicaLearner') || 'null'); } catch { return; }
    if (!local || typeof local !== 'object') return;
    const remote = await requestJson('/api/learner-data');
    if (!remote.data || Object.keys(remote.data).length === 0) {
      await requestJson('/api/learner-data', { method: 'PUT', body: JSON.stringify({ data: local }) });
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    setMessage(message, mode === 'signup' ? 'Creating your secure account…' : 'Signing you in…');
    const payload = { email: emailInput.value.trim(), password: passwordInput.value };
    if (mode === 'signup') payload.name = nameInput.value.trim();
    try {
      await requestJson(mode === 'signup' ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: JSON.stringify(payload) });
      await importLegacyProgress();
      window.location.replace('/');
    } catch (error) {
      setMessage(message, error.message, 'error');
      submit.disabled = false;
    }
  });

  const dialog = document.getElementById('forgot-dialog');
  const forgotForm = document.getElementById('forgot-form');
  document.getElementById('forgot-open').addEventListener('click', () => {
    document.getElementById('forgot-email').value = emailInput.value.trim();
    setMessage(document.getElementById('forgot-message'), '');
    dialog.showModal();
  });
  document.getElementById('forgot-close').addEventListener('click', () => dialog.close());
  forgotForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = document.getElementById('forgot-submit');
    button.disabled = true;
    const status = document.getElementById('forgot-message');
    setMessage(status, 'Sending…');
    try {
      const result = await requestJson('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email: document.getElementById('forgot-email').value.trim() }) });
      setMessage(status, result.message || 'If an account exists, a reset link will be sent.', 'success');
    } catch (error) { setMessage(status, error.message, 'error'); }
    finally { button.disabled = false; }
  });

  if (new URLSearchParams(location.search).has('reset')) setMessage(message, 'Your password was reset. You can sign in now.', 'success');
})();

