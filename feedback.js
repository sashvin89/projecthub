// Reviews and comments, stored as GitHub issues in this repo.
(() => {
  const repo = 'sashvin89/projecthub';
  const boxes = [
    { form: 'reviewForm', list: 'reviewList', prefix: 'Review', empty: 'No reviews yet. Write the first one.' },
    { form: 'commentForm', list: 'commentList', prefix: 'Comment', empty: 'No comments yet. Start the conversation.' }
  ];

  boxes.forEach(b => {
    document.getElementById(b.form).addEventListener('submit', e => {
      e.preventDefault();
      const f = e.target;
      const text = f.elements.text.value.trim();
      if (!text) return;
      const stars = f.elements.stars ? ' ' + f.elements.stars.value + '/5' : '';
      const title = b.prefix + stars + ': ' + text.slice(0, 50);
      window.open('https://github.com/' + repo + '/issues/new?title=' + encodeURIComponent(title) +
        '&body=' + encodeURIComponent(text), '_blank', 'noopener');
    });
  });

  function show(b, issues) {
    const list = document.getElementById(b.list);
    const mine = issues.filter(i => !i.pull_request && i.title.startsWith(b.prefix));
    list.textContent = mine.length ? '' : b.empty;
    mine.forEach(i => {
      const item = document.createElement('article');
      item.className = 'entry';
      const who = document.createElement('small');
      const rating = i.title.match(/^Review ([1-5])\/5/);
      who.textContent = (rating ? '★'.repeat(+rating[1]) + '☆'.repeat(5 - rating[1]) + ' ' : '') +
        i.user.login + ', ' + new Date(i.created_at).toLocaleDateString();
      const body = document.createElement('p');
      body.textContent = i.body || i.title;   // textContent keeps visitor text from running as code
      item.append(who, body);
      list.append(item);
    });
  }

  fetch('https://api.github.com/repos/' + repo + '/issues?state=open&per_page=100')
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(issues => boxes.forEach(b => show(b, issues)))
    .catch(() => boxes.forEach(b => {
      document.getElementById(b.list).textContent = 'Could not load. Refresh the page later.';
    }));
})();
