/* CC3 demo single-page app. Plain JavaScript, no build step.
 * All content is inserted with DOM APIs (never innerHTML), so user text cannot inject markup. */
(() => {
  'use strict';

  const state = { token: localStorage.getItem('cc3.token'), user: null, meta: null };
  const app = document.getElementById('app');

  const DEMO_ACCOUNTS = [
    ['Resident', 'citizen@demo.city', 'Citizen123!'],
    ['Staff', 'staff@demo.city', 'Staff123!'],
    ['Administrator', 'admin@demo.city', 'Admin123!'],
  ];

  // ---------- Small helpers ----------
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else if (key === 'value') el.value = value;
      else if (value === true) el.setAttribute(key, '');
      else el.setAttribute(key, String(value));
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  function selectEl(options, selected) {
    return h('select', {}, options.map(([value, label]) =>
      h('option', { value, selected: value === selected ? true : null }, label)));
  }

  const labeled = (text, control) => h('label', { class: 'field' }, h('span', {}, text), control);
  const card = (...children) => h('section', { class: 'card' }, ...children);
  const table = (headers, rows) => h('div', { class: 'table-wrap' },
    h('table', {},
      h('thead', {}, h('tr', {}, headers.map((text) => h('th', {}, text)))),
      h('tbody', {}, rows.map((cells) => h('tr', {}, cells.map((cell) => h('td', {}, cell)))))));

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const statusLabel = (value) => state.meta?.statuses.find((s) => s.value === value)?.label || value;
  const pill = (status) => h('span', { class: `pill s-${status}` }, statusLabel(status));
  const priorityBadge = (priority) => h('span', { class: `prio p-${priority}` }, cap(priority));
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  const isStaff = () => state.user?.role === 'staff' || state.user?.role === 'admin';
  const isAdmin = () => state.user?.role === 'admin';
  const debounce = (fn, ms) => { let timer; return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); }; };
  const go = (path) => { location.hash = path; };
  const MAX_PHOTO_MB = 5;
  const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

  // Photos are read as base64 and sent in JSON, so the server can apply the same checks as for other input.
  function readPhoto(file) {
    if (!file) throw new Error('Choose a photo first.');
    if (!PHOTO_TYPES.includes(file.type)) throw new Error('Upload a JPEG, PNG or WebP photo.');
    if (file.size > MAX_PHOTO_MB * 1024 * 1024) throw new Error(`Photos must be ${MAX_PHOTO_MB} MB or smaller.`);
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(new Error('Could not read that file.'));
      reader.readAsDataURL(file);
    });
  }

  async function uploadPhoto(ticketId, file) {
    const data = await readPhoto(file);
    return api('POST', `/tickets/${ticketId}/attachments`, { filename: file.name, data });
  }

  // Photos need the sign-in token, which an image tag cannot send, so they are fetched and shown from a local URL.
  async function fetchPhotoUrl(attachmentId) {
    const res = await fetch(`/api/attachments/${attachmentId}`, { headers: { Authorization: `Bearer ${state.token}` } });
    if (!res.ok) throw new Error('Photo unavailable');
    return URL.createObjectURL(await res.blob());
  }

  async function api(method, path, body) {
    const headers = { 'Content-Type': 'application/json' };
    if (state.token) headers.Authorization = `Bearer ${state.token}`;
    const res = await fetch(`/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(data.error || `Something went wrong (${res.status})`);
      error.status = res.status;
      throw error;
    }
    return data;
  }

  function setSession(token, user) {
    state.token = token;
    state.user = user;
    localStorage.setItem('cc3.token', token);
  }

  function clearSession() {
    state.token = null;
    state.user = null;
    state.meta = null;
    localStorage.removeItem('cc3.token');
  }

  async function logout() {
    try { await api('POST', '/auth/logout'); } catch { /* session may already be gone */ }
    clearSession();
    go('/login');
  }

  // ---------- Layout ----------
  function navigation() {
    const links = isStaff()
      ? [['#/tickets', 'Work queue'], ['#/dashboard', 'Dashboard'], ['#/new', 'New request']]
      : [['#/tickets', 'My requests'], ['#/new', 'New request']];
    links.push(['#/settings', 'Notifications']);
    if (isAdmin()) links.push(['#/users', 'Users'], ['#/categories', 'Categories'], ['#/audit', 'Audit log']);
    const roleName = { citizen: 'Resident', staff: 'Staff', admin: 'Administrator' }[state.user.role];
    return h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('strong', {}, 'CC3'), h('span', {}, ' · City in a Box (demo)')),
      h('nav', {}, links.map(([href, text]) => h('a', { href }, text))),
      h('div', { class: 'who' },
        h('span', {}, `${state.user.name} · ${roleName}`),
        h('button', { class: 'ghost small', onclick: logout }, 'Sign out')));
  }

  const layout = (content) => h('div', {}, navigation(), h('main', { class: 'container' }, content));
  const mount = (node) => app.replaceChildren(node);

  // ---------- Sign in and registration ----------
  function authShell(title, form, extras = []) {
    return h('div', { class: 'auth' },
      h('div', { class: 'auth-card' },
        h('p', { class: 'muted small' }, 'CC3 · City in a Box · Demo with sample data'),
        h('h1', {}, title),
        form,
        ...extras));
  }

  async function viewLogin() {
    const config = await api('GET', '/auth/config').catch(() => ({ localLogin: true, oidc: false, ldap: false }));
    const cityButton = config.oidc
      ? h('a', { class: 'button', href: '/api/auth/oidc/login' }, 'Sign in with your city account')
      : null;
    if (!config.localLogin && !config.ldap) {
      return authShell('Sign in', h('div', { class: 'stack' },
        cityButton || h('p', { class: 'error' }, 'No sign-in method is configured.')));
    }
    const error = h('p', { class: 'error', role: 'alert' });
    const email = h('input', { type: config.ldap ? 'text' : 'email', required: true, autocomplete: 'username' });
    const password = h('input', { type: 'password', required: true, autocomplete: 'current-password' });
    const submit = h('button', { type: 'submit' }, 'Sign in');

    const demo = config.localLogin ? h('div', { class: 'demo' },
      h('strong', { class: 'small' }, 'Demo accounts (fictional data)'),
      DEMO_ACCOUNTS.map(([label, mail, pass]) => h('button', {
        type: 'button', class: 'ghost small',
        onclick: () => { email.value = mail; password.value = pass; },
      }, `${label}: ${mail}`))) : null;

    const form = h('form', {
      class: 'stack',
      onsubmit: async (event) => {
        event.preventDefault();
        error.textContent = '';
        submit.disabled = true;
        try {
          const data = await api('POST', '/auth/login', { email: email.value, password: password.value });
          setSession(data.token, data.user);
          go('/tickets');
        } catch (err) {
          error.textContent = err.message;
          submit.disabled = false;
        }
      },
    }, labeled(config.ldap ? 'Email or username' : 'Email', email), labeled('Password', password), error, submit);

    return authShell('Sign in', h('div', { class: 'stack' }, cityButton, form), [
      h('p', { class: 'muted' }, 'New to CC3? ', h('a', { href: '#/register' }, 'Create a resident account')),
      ...(demo ? [demo] : []),
    ]);
  }

  function viewRegister() {
    const error = h('p', { class: 'error', role: 'alert' });
    const name = h('input', { required: true, maxlength: 100, autocomplete: 'name' });
    const email = h('input', { type: 'email', required: true, autocomplete: 'email' });
    const password = h('input', { type: 'password', required: true, minlength: 8, autocomplete: 'new-password' });
    const confirm = h('input', { type: 'password', required: true, minlength: 8, autocomplete: 'new-password' });
    const submit = h('button', { type: 'submit' }, 'Create account');

    const form = h('form', {
      class: 'stack',
      onsubmit: async (event) => {
        event.preventDefault();
        error.textContent = '';
        if (password.value !== confirm.value) {
          error.textContent = 'The two passwords do not match.';
          return;
        }
        submit.disabled = true;
        try {
          const data = await api('POST', '/auth/register', {
            name: name.value, email: email.value, password: password.value,
          });
          setSession(data.token, data.user);
          go('/tickets');
        } catch (err) {
          error.textContent = err.message;
          submit.disabled = false;
        }
      },
    }, labeled('Full name', name), labeled('Email', email),
      labeled('Password (8 or more characters)', password), labeled('Confirm password', confirm),
      error, submit);

    return authShell('Create a resident account', form, [
      h('p', { class: 'muted' }, 'Already registered? ', h('a', { href: '#/login' }, 'Sign in')),
    ]);
  }

  // ---------- Request list (residents: my requests; staff: work queue) ----------
  async function viewTickets() {
    const staff = isStaff();
    const statusOptions = [
      ...(staff ? [['active', 'Open requests'], ['', 'All requests']] : [['', 'All my requests']]),
      ...state.meta.statuses.map((s) => [s.value, s.label]),
    ];
    const status = selectEl(statusOptions, staff ? 'active' : '');
    const search = h('input', { type: 'search', placeholder: 'Search by title or request number', 'aria-label': 'Search requests' });
    const mineBox = h('input', { type: 'checkbox' });
    const mine = staff ? h('label', { class: 'inline' }, mineBox, ' Assigned to me') : null;
    const list = h('div', {}, h('p', { class: 'muted' }, 'Loading…'));

    async function load() {
      const params = new URLSearchParams();
      if (status.value) params.set('status', status.value);
      if (search.value.trim()) params.set('q', search.value.trim());
      if (mineBox.checked) params.set('mine', '1');
      try {
        const { tickets } = await api('GET', `/tickets?${params}`);
        list.replaceChildren(tickets.length
          ? table(
            ['Request', 'Title', 'Category', 'Status', 'Priority', 'Updated'],
            tickets.map((t) => [
              h('a', { href: `#/tickets/${t.id}`, class: 'mono' }, t.number),
              h('a', { href: `#/tickets/${t.id}` }, t.title),
              t.categoryName,
              pill(t.status),
              priorityBadge(t.priority),
              h('span', { class: 'muted small' }, fmtDate(t.updatedAt)),
            ]))
          : h('p', { class: 'muted' }, 'No requests match these filters.'));
      } catch (err) {
        list.replaceChildren(h('p', { class: 'error' }, err.message));
      }
    }

    status.addEventListener('change', load);
    mineBox.addEventListener('change', load);
    search.addEventListener('input', debounce(load, 250));
    load();

    return h('div', { class: 'stack' },
      card(
        h('div', { class: 'row between' },
          h('h1', {}, staff ? 'Work queue' : 'My requests'),
          h('a', { class: 'button', href: '#/new' }, 'New request')),
        h('p', { class: 'muted' }, staff
          ? 'Requests from residents, newest activity first. Open a request to respond or change its status.'
          : 'Track the requests you have submitted. You will see replies from the city here.'),
        h('div', { class: 'toolbar' }, status, search, mine),
        list));
  }

  // ---------- New request ----------
  async function viewNew() {
    const error = h('p', { class: 'error', role: 'alert' });
    const category = selectEl(
      [['', 'Choose a category…'], ...state.meta.categories.map((c) => [String(c.id), `${c.name} (${c.departmentName})`])],
      '',
    );
    const title = h('input', { required: true, maxlength: 140, placeholder: 'For example: Pothole on Oak Street' });
    const location = h('input', { maxlength: 200, placeholder: 'Street address or nearest intersection' });
    const description = h('textarea', {
      rows: 5, required: true, maxlength: 4000,
      placeholder: 'What is happening, where exactly, and how long has it been this way?',
    });
    const photo = h('input', { type: 'file', accept: PHOTO_TYPES.join(','), 'aria-label': 'Photo of the problem' });
    const submit = h('button', { type: 'submit' }, 'Submit request');

    const form = h('form', {
      class: 'stack',
      onsubmit: async (event) => {
        event.preventDefault();
        error.textContent = '';
        if (!category.value) {
          error.textContent = 'Please choose a category.';
          return;
        }
        submit.disabled = true;
        try {
          const data = await api('POST', '/tickets', {
            categoryId: Number(category.value),
            title: title.value,
            location: location.value,
            description: description.value,
          });
          if (photo.files[0]) {
            try {
              await uploadPhoto(data.ticket.id, photo.files[0]);
            } catch (err) {
              // The request is saved either way; the photo can be added on the request page.
              sessionStorage.setItem('cc3.photoNotice', `Your request was saved, but the photo was not added: ${err.message}`);
            }
          }
          go(`/tickets/${data.ticket.id}`);
        } catch (err) {
          error.textContent = err.message;
          submit.disabled = false;
        }
      },
    }, labeled('Category', category), labeled('Title', title),
      labeled('Location (optional)', location), labeled('Describe the problem', description),
      labeled('Photo (optional, JPEG, PNG or WebP, up to 5 MB)', photo),
      error, submit);

    return card(
      h('h1', {}, 'New service request'),
      h('p', { class: 'muted' }, 'Tell us what needs attention. You can follow progress on the My requests page.'),
      form);
  }

  // ---------- Request detail ----------
  async function viewTicket(id) {
    const { ticket, comments, events, attachments } = await api('GET', `/tickets/${id}`);
    const staff = isStaff();
    const closed = ticket.status === 'closed' || ticket.status === 'rejected';
    const notice = sessionStorage.getItem('cc3.photoNotice');
    sessionStorage.removeItem('cc3.photoNotice');

    const timeline = [
      ...comments.map((c) => ({ type: 'comment', at: c.createdAt, data: c })),
      ...events.map((e) => ({ type: 'event', at: e.createdAt, data: e })),
    ].sort((a, b) => a.at.localeCompare(b.at));

    const timelineEl = h('ol', { class: 'timeline' }, timeline.map((item) => (item.type === 'event'
      ? h('li', { class: 'event' }, `${fmtDate(item.at)} · ${item.data.actorName || 'System'}: ${item.data.message}`)
      : h('li', { class: `comment${item.data.internal ? ' internal' : ''}` },
        h('div', { class: 'muted small' },
          `${item.data.authorName}${item.data.internal ? ' · internal note' : ''} · ${fmtDate(item.at)}`),
        h('p', {}, item.data.body)))));

    // Resident reply / staff comment form
    const commentText = h('textarea', {
      rows: 3, maxlength: 2000,
      placeholder: staff ? 'Reply to the resident, or add an internal note.' : 'Add an update or answer a question from the city.',
      'aria-label': 'Comment',
    });
    const internalBox = h('input', { type: 'checkbox' });
    const commentError = h('p', { class: 'error', role: 'alert' });
    const commentSubmit = h('button', { type: 'submit' }, 'Post');
    const commentForm = closed && !staff
      ? h('p', { class: 'muted' }, 'This request is closed. Submit a new request if the problem comes back.')
      : h('form', {
        class: 'stack',
        onsubmit: async (event) => {
          event.preventDefault();
          commentError.textContent = '';
          commentSubmit.disabled = true;
          try {
            await api('POST', `/tickets/${id}/comments`, {
              text: commentText.value,
              internal: staff && internalBox.checked,
            });
            await render();
          } catch (err) {
            commentError.textContent = err.message;
            commentSubmit.disabled = false;
          }
        },
      }, commentText,
        staff ? h('label', { class: 'inline' }, internalBox, ' Internal note (not visible to the resident)') : null,
        commentError, commentSubmit);

    // Staff management panel
    let controls = null;
    if (staff) {
      const statusSel = selectEl(state.meta.statuses.map((s) => [s.value, s.label]), ticket.status);
      const prioritySel = selectEl(state.meta.priorities.map((p) => [p.value, p.label]), ticket.priority);
      const manageError = h('p', { class: 'error', role: 'alert' });
      const save = async (changes) => {
        manageError.textContent = '';
        try {
          await api('PATCH', `/tickets/${id}`, changes);
          await render();
        } catch (err) {
          manageError.textContent = err.message;
        }
      };
      const assignedToMe = ticket.assignedToId === state.user.id;
      controls = card(
        h('h3', {}, 'Manage request'),
        h('div', { class: 'grid2' },
          labeled('Status', statusSel),
          labeled('Priority', prioritySel)),
        h('div', { class: 'row' },
          h('button', { onclick: () => save({ status: statusSel.value, priority: prioritySel.value }) }, 'Save changes'),
          h('button', { class: 'ghost', onclick: () => save({ assignToMe: !assignedToMe }) },
            assignedToMe ? 'Unassign me' : 'Assign to me')),
        manageError);
    }

    const fact = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, value || '—'));

    // Photos: thumbnails, plus an upload control unless the request is closed (staff can always add).
    const photoError = h('p', { class: 'error', role: 'alert' });
    const photoInput = h('input', { type: 'file', accept: PHOTO_TYPES.join(','), 'aria-label': 'Choose a photo' });
    const photoButton = h('button', {
      type: 'button', class: 'ghost',
      onclick: async () => {
        photoError.textContent = '';
        photoButton.disabled = true;
        try {
          await uploadPhoto(id, photoInput.files[0]);
          await render();
        } catch (err) {
          photoError.textContent = err.message;
          photoButton.disabled = false;
        }
      },
    }, 'Add photo');
    const canUpload = staff || !closed;
    const photoGrid = attachments.length
      ? h('div', { class: 'photos' }, attachments.map((a) => {
        const img = h('img', { alt: `Photo: ${a.filename}`, loading: 'lazy' });
        fetchPhotoUrl(a.id).then((url) => { img.src = url; }).catch(() => { img.alt = 'Photo unavailable'; });
        return h('figure', {}, img,
          h('figcaption', { class: 'small muted' }, `${a.filename} · ${a.uploadedByName} · ${fmtDate(a.createdAt)}`));
      }))
      : h('p', { class: 'muted' }, 'No photos yet.');
    const photosCard = card(
      h('h3', {}, 'Photos'),
      notice ? h('p', { class: 'error', role: 'status' }, notice) : null,
      photoGrid,
      canUpload
        ? h('div', { class: 'row' }, photoInput, photoButton)
        : h('p', { class: 'muted small' }, 'Photos cannot be added to a closed request.'),
      photoError);

    return h('div', { class: 'ticket-layout' },
      h('p', {}, h('a', { href: '#/tickets' }, '← Back to requests')),
      card(
        h('div', { class: 'row between' },
          h('div', {}, h('p', { class: 'mono muted' }, ticket.number), h('h1', {}, ticket.title)),
          pill(ticket.status)),
        h('dl', { class: 'facts' },
          fact('Category', ticket.categoryName),
          fact('Department', ticket.departmentName),
          fact('Priority', cap(ticket.priority)),
          fact('Location', ticket.location),
          fact('Submitted by', ticket.submittedByName),
          fact('Assigned to', ticket.assignedToName || 'Unassigned'),
          fact('Submitted', fmtDate(ticket.createdAt)),
          fact('Response target', ticket.dueAt ? fmtDate(ticket.dueAt) : 'None'),
          fact('Status link', `${location.origin}/#/status/${ticket.publicToken}`),
          fact('Last update', fmtDate(ticket.updatedAt)),
          ticket.resolvedAt ? fact('Resolved', fmtDate(ticket.resolvedAt)) : null),
        h('h3', {}, 'Description'),
        h('p', { class: 'pre' }, ticket.description)),
      photosCard,
      controls,
      card(
        h('h3', {}, 'Conversation and history'),
        timelineEl,
        commentForm));
  }

  // ---------- Notification settings (everyone) ----------
  async function viewSettings() {
    const prefs = await api('GET', '/me/notifications');
    const emailBox = h('input', { type: 'checkbox', checked: prefs.notifyEmail ? true : null });
    const smsBox = h('input', { type: 'checkbox', checked: prefs.notifySms ? true : null });
    const phone = h('input', { type: 'tel', maxlength: 20, placeholder: '+1 503 555 1234', value: prefs.phone || '', autocomplete: 'tel' });
    const message = h('p', { class: 'muted', role: 'status' });
    const error = h('p', { class: 'error', role: 'alert' });
    const submit = h('button', { type: 'submit' }, 'Save notification settings');

    const form = h('form', {
      class: 'stack',
      onsubmit: async (event) => {
        event.preventDefault();
        message.textContent = '';
        error.textContent = '';
        submit.disabled = true;
        try {
          const saved = await api('PATCH', '/me/notifications', {
            notifyEmail: emailBox.checked,
            notifySms: smsBox.checked,
            phone: phone.value,
          });
          smsBox.checked = saved.notifySms;
          phone.value = saved.phone || '';
          message.textContent = 'Saved.';
        } catch (err) {
          error.textContent = err.message;
        } finally {
          submit.disabled = false;
        }
      },
    },
    h('label', { class: 'inline' }, emailBox, ' Email me when my request changes or the city replies'),
    h('label', { class: 'inline' }, smsBox, ' Text me the same updates (short messages, no reply text)'),
    labeled('Mobile number for text messages', phone),
    h('p', { class: 'muted small' }, 'Use international format, for example +1 503 555 1234. Internal staff notes are never sent.'),
    message, error, submit);

    return card(
      h('h1', {}, 'Notifications'),
      h('p', { class: 'muted' }, 'Choose how the city can reach you about your requests.'),
      form);
  }

  // ---------- Staff dashboard ----------
  // The export needs the sign-in token, so it is fetched and then saved, rather than opened as a link.
  async function downloadCsv(notice) {
    notice.textContent = 'Preparing…';
    const res = await fetch('/api/reports/requests.csv', { headers: { Authorization: `Bearer ${state.token}` } });
    if (!res.ok) {
      notice.textContent = 'The export failed. Try again.';
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const a = h('a', { href: url, download: `cc3-requests-${new Date().toISOString().slice(0, 10)}.csv` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notice.textContent = '';
  }

  async function viewDashboard() {
    const d = await api('GET', '/dashboard');
    const stat = (label, value, hint) => h('div', { class: 'stat' },
      h('div', { class: 'stat-value' }, value),
      h('div', {}, label),
      h('div', { class: 'muted small' }, hint));
    const max = Math.max(1, ...d.byCategory.map((c) => c.total));
    const closedCount = (d.counts.closed || 0) + (d.counts.rejected || 0);

    const exportNotice = h('span', { class: 'muted small' });
    return h('div', { class: 'stack' },
      h('div', { class: 'row between' },
        h('h1', {}, 'Dashboard'),
        h('div', {}, exportNotice,
          h('button', { class: 'ghost', onclick: () => downloadCsv(exportNotice) }, 'Download requests (CSV)'))),
      h('div', { class: 'stats' },
        stat('Open requests', d.open, `${d.total} requests in total`),
        stat('Overdue', d.overdue, 'Open past their response target'),
        stat('On time', d.slaMetPercent == null ? '—' : `${d.slaMetPercent}%`, 'Resolved within their target'),
        stat('Average days to resolve', d.avgResolutionDays ?? '—', 'Closed and rejected requests'),
        stat('Open for over 7 days', d.aging, 'Needs attention'),
        stat('Closed or rejected', closedCount, 'All time')),
      card(
        h('h3', {}, 'By department'),
        table(['Department', 'Requests', 'Resolved', 'Resolved %'],
          d.byDepartment.map((x) => [
            x.name, x.total, x.resolved, x.total ? `${Math.round((100 * x.resolved) / x.total)}%` : '—',
          ]))),
      card(
        h('h3', {}, 'By category'),
        d.byCategory.map((c) => h('div', { class: 'bar-row' },
          h('span', {}, c.name),
          h('div', { class: 'bar' }, h('i', { style: `width:${((100 * c.total) / max).toFixed(1)}%` })),
          h('span', { class: 'muted' }, c.total)))));
  }

  // ---------- Administration ----------
  async function viewUsers() {
    const { users } = await api('GET', '/users');
    const { notifications } = await api('GET', '/notifications');
    const notice = h('p', { class: 'error', role: 'alert' });
    const deptOptions = [['', '— none —'], ...state.meta.departments.map((d) => [String(d.id), d.name])];

    const rows = users.map((u) => {
      const role = selectEl([['citizen', 'Resident'], ['staff', 'Staff'], ['admin', 'Administrator']], u.role);
      const dept = selectEl(deptOptions, u.departmentId ? String(u.departmentId) : '');
      const save = async () => {
        notice.textContent = '';
        try {
          await api('PATCH', `/users/${u.id}`, {
            role: role.value,
            departmentId: dept.value ? Number(dept.value) : null,
          });
        } catch (err) {
          notice.textContent = err.message;
          role.value = u.role;
          dept.value = u.departmentId ? String(u.departmentId) : '';
        }
      };
      role.addEventListener('change', save);
      dept.addEventListener('change', save);
      return [
        h('div', {}, h('strong', {}, u.name), h('div', { class: 'muted small' }, u.email)),
        role,
        dept,
      ];
    });

    const statusText = { logged: 'Logged (not sent: outbox mode)', queued: 'Queued', sent: 'Sent', failed: 'Failed' };
    const log = notifications.length
      ? table(['When', 'Channel', 'To', 'Message', 'Status'], notifications.map((n) => [
        h('span', { class: 'small muted' }, fmtDate(n.createdAt)),
        n.channel === 'sms' ? 'Text' : 'Email',
        n.recipient,
        n.subject || (n.channel === 'sms' ? 'Text message' : ''),
        n.error ? `${statusText[n.status] || n.status}: ${n.error}` : (statusText[n.status] || n.status),
      ]))
      : h('p', { class: 'muted' }, 'No notifications yet.');

    return h('div', { class: 'stack' },
      card(
        h('h1', {}, 'Users'),
        h('p', { class: 'muted' }, 'Residents can submit and track their own requests. Staff work the queue. Changes save as soon as you make them.'),
        notice,
        table(['Person', 'Role', 'Department'], rows)),
      card(
        h('h3', {}, 'Recent notifications'),
        h('p', { class: 'muted small' }, 'By default CC3 records messages here instead of sending them. Set CC3_EMAIL_PROVIDER or CC3_SMS_PROVIDER to send for real (see the README).'),
        log));
  }

  // ---------- Public status (no sign-in) ----------
  // Shows progress for a request to anyone holding its link. It never shows descriptions, locations or names.
  async function viewPublicStatus(token) {
    let r;
    try {
      r = await api('GET', `/public/requests/${token}`);
    } catch {
      return h('main', { class: 'container' }, card(
        h('h1', {}, 'Request not found'),
        h('p', { class: 'muted' }, 'Check that you opened the full status link from your request page.')));
    }
    return h('main', { class: 'container' }, card(
      h('p', { class: 'mono muted' }, r.number),
      h('h1', {}, r.categoryName),
      h('p', {}, h('span', { class: `pill s-${r.status}` }, r.statusLabel)),
      h('p', {}, `Submitted ${fmtDate(r.submittedAt)}`),
      h('p', {}, r.dueAt ? `Response target: ${fmtDate(r.dueAt)}` : 'No response target applies to this type of request.'),
      r.resolvedAt ? h('p', {}, `Resolved ${fmtDate(r.resolvedAt)}`) : h('p', {}, `Last update ${fmtDate(r.updatedAt)}`),
      h('p', { class: 'muted small' }, 'This page shows progress only. Sign in to CC3 to read replies and add comments.')));
  }

  // ---------- Administration: categories and audit log ----------
  const parseHours = (raw) => (String(raw).trim() === '' ? null : Number(raw));

  async function viewCategories() {
    const { categories } = await api('GET', '/categories');
    const notice = h('p', { class: 'error', role: 'alert' });
    const deptOptions = state.meta.departments.map((d) => [String(d.id), d.name]);
    const hoursInput = (value) => h('input', {
      type: 'number', min: 1, max: 8760, step: 1, placeholder: 'No target',
      value: value === null || value === undefined ? '' : String(value),
    });

    const rows = categories.map((c) => {
      const name = h('input', { value: c.name, maxlength: 60 });
      const dept = selectEl(deptOptions, String(c.departmentId));
      const target = hoursInput(c.slaHours);
      const active = selectEl([['true', 'Active'], ['false', 'Inactive']], String(c.active));
      const save = async () => {
        notice.textContent = '';
        try {
          await api('PATCH', `/categories/${c.id}`, {
            name: name.value,
            departmentId: Number(dept.value),
            slaHours: parseHours(target.value),
            active: active.value === 'true',
          });
        } catch (err) {
          notice.textContent = err.message;
        }
      };
      [name, dept, target, active].forEach((el) => el.addEventListener('change', save));
      return [name, dept, target, h('span', { class: 'small muted' }, 'hours'), active];
    });

    const newName = h('input', { maxlength: 60, placeholder: 'e.g. Abandoned shopping cart' });
    const newDept = selectEl(deptOptions, deptOptions[0] && deptOptions[0][0]);
    const newTarget = hoursInput(null);
    const add = async () => {
      notice.textContent = '';
      try {
        await api('POST', '/categories', {
          name: newName.value,
          departmentId: Number(newDept.value),
          slaHours: parseHours(newTarget.value),
        });
        await render();
      } catch (err) {
        notice.textContent = err.message;
      }
    };

    return h('div', { class: 'stack' },
      card(
        h('h1', {}, 'Categories'),
        h('p', { class: 'muted' }, 'The response target sets the due date on new requests in that category. Changing a target does not move the due date of requests already submitted. Inactive categories stay on old requests but cannot be chosen for new ones.'),
        notice,
        table(['Category', 'Department', 'Target', '', 'Status'], rows)),
      card(
        h('h3', {}, 'Add a category'),
        h('div', { class: 'row' }, newName, newDept, newTarget,
          h('button', { onclick: add }, 'Add category'))));
  }

  const AUDIT_LABELS = {
    'request.update': 'Request changed',
    'user.update': 'Role changed',
    'category.create': 'Category added',
    'category.update': 'Category changed',
    'requests.export': 'CSV exported',
  };

  async function viewAudit() {
    const { entries } = await api('GET', '/audit');
    return card(
      h('h1', {}, 'Audit log'),
      h('p', { class: 'muted' }, 'The 200 most recent changes to requests, roles, categories and exports.'),
      entries.length
        ? table(['When', 'Who', 'Change', 'Detail'], entries.map((e) => [
          h('span', { class: 'small muted' }, fmtDate(e.createdAt)),
          e.actorName || 'System',
          AUDIT_LABELS[e.action] || e.action,
          e.detail,
        ]))
        : h('p', { class: 'muted' }, 'Nothing recorded yet.'));
  }

  // ---------- Routing ----------
  const ROUTES = [
    { re: /^\/tickets$/, view: () => viewTickets() },
    { re: /^\/tickets\/(\d+)$/, view: (m) => viewTicket(Number(m[1])) },
    { re: /^\/new$/, view: () => viewNew() },
    { re: /^\/dashboard$/, view: () => viewDashboard(), role: 'staff' },
    { re: /^\/users$/, view: () => viewUsers(), role: 'admin' },
    { re: /^\/categories$/, view: () => viewCategories(), role: 'admin' },
    { re: /^\/audit$/, view: () => viewAudit(), role: 'admin' },
    { re: /^\/settings$/, view: () => viewSettings() },
  ];

  async function render() {
    // Arrives here after city sign-in: the session token comes in the URL fragment, which is then removed.
    const sso = location.hash.match(/^#\/sso\?token=([0-9a-f]{64})$/);
    if (sso) {
      state.token = sso[1];
      state.user = null;
      localStorage.setItem('cc3.token', sso[1]);
      history.replaceState(null, '', '#/tickets');
    }
    const path = location.hash.replace(/^#/, '') || '/';
    const publicStatus = path.match(/^\/status\/([a-f0-9]{32})$/);
    if (publicStatus) return mount(await viewPublicStatus(publicStatus[1]));
    try {
      if (state.token && !state.user) {
        try {
          state.user = (await api('GET', '/me')).user;
        } catch {
          clearSession();
        }
      }

      if (!state.user) {
        if (path === '/register') return mount(viewRegister());
        if (path !== '/login') return go('/login');
        return mount(await viewLogin());
      }

      if (path === '/login' || path === '/register' || path === '/') return go('/tickets');
      if (!state.meta) state.meta = await api('GET', '/meta');

      const route = ROUTES.find((r) => r.re.test(path));
      if (!route) {
        return mount(layout(card(h('h2', {}, 'Page not found'),
          h('p', {}, 'Use the menu above to find what you need.'))));
      }
      if ((route.role === 'staff' && !isStaff()) || (route.role === 'admin' && !isAdmin())) {
        return mount(layout(card(h('h2', {}, 'Not available'),
          h('p', {}, 'This page is only available to city staff.'))));
      }

      const content = await route.view(path.match(route.re));
      return mount(layout(content));
    } catch (err) {
      return mount(layout(card(h('h2', {}, 'Something went wrong'),
        h('p', { class: 'error' }, err.message),
        h('p', {}, h('a', { href: '#/tickets' }, 'Go to the start page')))));
    }
  }

  window.addEventListener('hashchange', render);
  render();
})();
