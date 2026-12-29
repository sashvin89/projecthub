(() => {
  const form = document.getElementById('requestForm');
  const select = document.getElementById('requestProject');
  const button = form.querySelector('button[type="submit"]');
  const status = document.getElementById('requestStatus');
  const repository = 'sashvin89/projecthub';

  fetch('queue.json')
    .then(response => {
      if (!response.ok) throw new Error(`Queue request failed (${response.status})`);
      return response.json();
    })
    .then(queue => {
      if (!Array.isArray(queue)) throw new Error('The project queue has an unexpected format.');
      const names = [...new Set(queue.map(project => project?.name).filter(name => typeof name === 'string' && name.trim()))]
        .sort((a, b) => a.localeCompare(b));
      select.replaceChildren(new Option('Choose a queued project', ''));
      names.forEach(name => select.add(new Option(name, name)));
      select.disabled = names.length === 0;
      button.disabled = names.length === 0;
      status.textContent = names.length
        ? `${names.length} projects are currently available to request.`
        : 'The publishing queue is empty right now.';
    })
    .catch(() => {
      select.replaceChildren(new Option('Could not load the project queue', ''));
      status.textContent = 'Could not load queued projects. Please refresh and try again.';
    });

  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = select.value;
    if (!name) return;
    const details = form.elements.details.value.trim();
    const title = `Request: ${name}`;
    const body = `Requested from ProjectHub: ${name}${details ? `\n\nDetails:\n${details}` : ''}`;
    const url = new URL(`https://github.com/${repository}/issues/new`);
    url.searchParams.set('title', title);
    url.searchParams.set('body', body);
    window.location.assign(url.toString());
  });
})();
