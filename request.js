
(() => {
  const form = document.getElementById('aiRequestForm');
  const textarea = document.getElementById('aiDescription');
  const button = form.querySelector('button[type="submit"]');
  const box = document.getElementById('aiRequestStatus');
  const apiBase = String(window.PROJECTHUB_API_BASE || '').replace(/\/$/, '');
  const storageKey = 'projecthub.aiRequests';
  const terminal = new Set(['Published', 'Failed']);
  let requests = [];
  const activePolls = new Set();

  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (Array.isArray(saved)) requests = saved.filter(item => item && typeof item.key === 'string').slice(-10);
  } catch { /* Local status history is optional. */ }

  const save = () => {
    try { localStorage.setItem(storageKey, JSON.stringify(requests.slice(-10))); } catch { /* Continue without saved history. */ }
  };

  function render() {
    box.replaceChildren();
    if (!apiBase) {
      const setup = document.createElement('p');
      setup.textContent = 'AI generation will be available after the Cloudflare Worker is deployed and connected.';
      box.append(setup);
    }
    for (const item of requests.slice().reverse()) {
      const entry = document.createElement('article');
      entry.className = 'entry';
      const title = document.createElement('h3');
      title.textContent = item.projectTitle || item.description.slice(0, 72);
      const state = document.createElement('p');
      state.textContent = `Status: ${item.status || 'Submitted'}`;
      entry.append(title, state);
      if (item.error) {
        const error = document.createElement('p');
        error.textContent = item.error;
        entry.append(error);
      }
      if (item.status === 'Published' && item.projectTitle) {
        const link = document.createElement('a');
        const slug = item.projectTitle.toLowerCase().replace(/\W+/g, '-');
        link.href = `#p/${slug}`;
        link.textContent = 'Open the published project';
        entry.append(link);
      }
      if (item.status === 'Failed') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = item.id ? 'Retry generation' : 'Submit again';
        retry.dataset.retry = item.key;
        entry.append(retry);
      }
      box.append(entry);
    }
  }

  function update(item, values) {
    Object.assign(item, values);
    save();
    render();
  }

  async function postRequest(item) {
    if (!apiBase) return;
    update(item, { status: 'Submitted', error: '' });
    try {
      const response = await fetch(`${apiBase}/api/requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ description: `Build this project: ${item.description}`, idempotencyKey: item.key })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'The request could not be submitted. Please try again.');
      update(item, { id: data.id, status: data.status || 'Submitted', error: '' });
      poll(item);
    } catch (error) {
      update(item, { status: 'Failed', error: error.message || 'Could not contact the generation service.' });
    }
  }

  async function poll(item) {
    if (!apiBase || !item.id || terminal.has(item.status) || activePolls.has(item.id)) return;
    activePolls.add(item.id);
    try {
      const response = await fetch(`${apiBase}/api/requests/${encodeURIComponent(item.id)}`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not read request status.');
      update(item, { status: data.status, projectTitle: data.projectTitle || item.projectTitle, error: data.error || '' });
    } catch (error) {
      update(item, { error: error.message || 'Status check failed. It will be checked again.' });
    } finally {
      activePolls.delete(item.id);
    }
  }

  async function retry(item) {
    if (!item.id) return postRequest(item);
    update(item, { status: 'Submitted', error: '' });
    try {
      const response = await fetch(`${apiBase}/api/requests/${encodeURIComponent(item.id)}/retry`, { method: 'POST' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'The retry could not be started.');
      update(item, { status: data.status || 'Submitted', error: '' });
      poll(item);
    } catch (error) {
      update(item, { status: 'Failed', error: error.message || 'Could not contact the generation service.' });
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const description = textarea.value.trim();
    if (!apiBase || description.length < 3) return;
    const item = { key: crypto.randomUUID(), id: '', description, status: 'Submitted', projectTitle: '', error: '' };
    requests = [...requests, item].slice(-10);
    textarea.value = '';
    save();
    render();
    postRequest(item);
  });

  box.addEventListener('click', event => {
    const key = event.target?.dataset?.retry;
    const item = requests.find(request => request.key === key);
    if (item) retry(item);
  });

  button.disabled = !apiBase;
  render();
  requests.filter(item => item.id && !terminal.has(item.status)).forEach(item => poll(item));
  setInterval(() => requests.filter(item => item.id && !terminal.has(item.status)).forEach(item => poll(item)), 4000);
})();
