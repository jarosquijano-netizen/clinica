(() => {
  let ready = false;
  let user = null;
  let timer;
  let pendingData = null;
  let saving = Promise.resolve(true);
  const localKey = 'clinicaLearner';
  const style = document.createElement('style');
  style.textContent = '.cloud-signout{width:40px;height:40px;flex:none;display:grid;place-items:center;border:1px solid #C1C8C4;border-radius:50%;background:#fff;color:#16382E}.cloud-signout:hover{background:#D7E6DE}.cloud-signout .material-symbols-outlined{font-size:19px}';
  document.head.append(style);
  const api = async (url, options = {}) => {
    const response = await fetch(url, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }, ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || 'Account request failed.'), { status: response.status });
    return data;
  };

  function storeProfile() {
    const name = user?.name || 'Carlos Fernandes';
    const profileName = document.querySelector('.profile b');
    const profileMeta = document.querySelector('.profile small');
    const avatar = document.querySelector('.profile .avatar');
    const greeting = document.querySelector('.sd-greeting h1');
    const goalName = document.querySelector('.sd-goal p');
    if (profileName) profileName.textContent = name;
    if (profileMeta) profileMeta.textContent = user?.email || 'Medical learner · A2';
    if (avatar) avatar.textContent = name.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
    if (greeting) greeting.textContent = `Good morning, ${name.trim().split(/\s+/)[0]}`;
    if (goalName) goalName.textContent = `${name} · Medical learner · A2`;
  }

  async function initialize(saved) {
    if (location.protocol === 'file:') return null;
    try {
      const me = await api('/api/auth/me');
      user = me.user;
      const response = await api('/api/learner-data');
      const cloudData = response.data && typeof response.data === 'object' ? response.data : {};
      if (!Object.keys(cloudData).length) {
        const freshLearnerData = { completed: [], vocabulary: [], scores: {}, tries: {}, pronunciationScores: {}, lessonSessions: [], vocabularyStatus: {} };
        for (const key of Object.keys(saved)) delete saved[key];
        Object.assign(saved, freshLearnerData);
        localStorage.setItem(localKey, JSON.stringify(saved));
        await api('/api/learner-data', { method: 'PUT', body: JSON.stringify({ data: saved }) });
      } else {
        for (const key of Object.keys(saved)) delete saved[key];
        Object.assign(saved, cloudData);
        saved.completed ??= [];
        saved.vocabulary ??= [];
        saved.scores ??= {};
        saved.tries ??= {};
        saved.pronunciationScores ??= {};
        saved.lessonSessions ??= [];
        saved.vocabularyStatus ??= {};
        localStorage.setItem(localKey, JSON.stringify(saved));
      }
      ready = true;
      storeProfile();
      addSignoutControl();
      return user;
    } catch (error) {
      if (error.status === 401) location.replace('/login.html');
      else console.error('Cloud sync could not start:', error.message);
      return null;
    }
  }

  function save(saved) {
    if (!ready) return;
    pendingData = JSON.stringify({ data: saved });
    clearTimeout(timer);
    timer = setTimeout(flush, 650);
  }

  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!ready || !pendingData) return saving;
    const body = pendingData;
    pendingData = null;
    saving = fetch('/api/learner-data', {
      method: 'PUT', credentials: 'same-origin', keepalive: true,
      headers: { 'Content-Type': 'application/json' }, body
    }).then(async response => {
      if (response.ok) return true;
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) location.replace('/login.html');
      throw new Error(data.error || 'Progress sync failed.');
    }).catch(error => {
      pendingData = body;
      console.error('Progress sync failed:', error.message);
      return false;
    });
    return saving;
  }

  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

  function addSignoutControl() {
    const host = document.querySelector('.sd-header-actions,.sp-header-actions,.sv-actions,.sg-head,.top-actions');
    if (!host || host.querySelector('[data-logout]')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cloud-signout';
    button.dataset.logout = 'true';
    button.title = 'Sign out';
    button.setAttribute('aria-label', 'Sign out');
    button.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">logout</span>';
    host.append(button);
  }

  document.addEventListener('click', async event => {
    if (!event.target.closest('[data-logout]')) return;
    const button = event.target.closest('[data-logout]');
    button.disabled = true;
    try {
      if (!await flush()) throw new Error('Your latest progress could not be synced. Please stay signed in and try again.');
      await api('/api/auth/logout', { method: 'POST', body: '{}' });
    } catch (error) {
      console.error('Sign out request failed:', error.message);
      button.disabled = false;
      return;
    }
    ready = false;
    localStorage.removeItem(localKey);
    location.replace('/login.html');
  });

  window.clinicaCloud = { initialize, save, addSignoutControl, refreshProfile: storeProfile, get user() { return user; }, get isReady() { return ready; } };
})();

