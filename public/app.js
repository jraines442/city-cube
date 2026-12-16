/* CC3 demo single-page app. Plain JavaScript, no build step.
 * All content is inserted with DOM APIs (never innerHTML), so user text cannot inject markup.
 * Every sentence the interface shows comes from public/locales/<language>.json through t(). */
(() => {
  'use strict';

  const LOCALES = [['en', 'English'], ['es', 'Español']];
  // The server sends status, priority and role as codes; the words come from the locale files.
  const STATUS_KEYS = ['new', 'open', 'in_progress', 'waiting_citizen', 'closed', 'rejected'];
  const PRIORITY_KEYS = ['low', 'medium', 'high', 'critical'];
  const ROLE_KEYS = ['citizen', 'staff', 'admin'];
  const DEMO_ACCOUNTS = [
    ['citizen', 'citizen@demo.city', 'Citizen123!'],
    ['staff', 'staff@demo.city', 'Staff123!'],
    ['admin', 'admin@demo.city', 'Admin123!'],
  ];

  function chooseLocale() {
    const saved = localStorage.getItem('cc3.locale');
    if (LOCALES.some(([code]) => code === saved)) return saved;
    return (navigator.language || 'en').toLowerCase().startsWith('es') ? 'es' : 'en';
  }

  const state = {
    token: localStorage.getItem('cc3.token'),
    user: null,
    meta: null,
    locale: chooseLocale(),
    strings: {},
    fallback: {},
    renderSeq: 0,
  };
  const app = document.getElementById('app');

  // ---------- Translations ----------
  async function loadLocale(code) {
    const res = await fetch(`/locales/${code}.json`);
    if (!res.ok) throw new Error(`No translation file for ${code}`);
    return res.json();
  }

  async function loadStrings(code) {
    if (!Object.keys(state.fallback).length) state.fallback = await loadLocale('en');
    state.strings = code === 'en' ? state.fallback : await loadLocale(code).catch(() => state.fallback);
    document.documentElement.lang = code;
  }

  // Looks up a sentence in the current language, falls back to English, and fills in {name} values.
  function t(key, vars = {}) {
    const text = state.strings[key] ?? state.fallback[key] ?? key;
    return text.replace(/\{(\w+)\}/g, (_, name) => (vars[name] === undefined ? '' : String(vars[name])));
  }

  async function setLocale(code) {
    localStorage.setItem('cc3.locale', code);
    state.locale = code;
    await loadStrings(code);
    await render();
  }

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

  // A dropdown. The label gives screen readers a name for the control.
  function selectEl(options, selected, label) {
    return h('select', { 'aria-label': label }, options.map(([value, text]) =>
      h('option', { value, selected: value === selected ? true : null }, text)));
  }

  const labeled = (text, control) => h('label', { class: 'field' }, h('span', {}, text), control);
  const card = (...children) => h('section', { class: 'card' }, ...children);
  const table = (headers, rows) => h('div', { class: 'table-wrap' },
    h('table', {},
      h('thead', {}, h('tr', {}, headers.map((text) => h('th', { scope: 'col' }, text)))),
      h('tbody', {}, rows.map((cells) => h('tr', {}, cells.map((cell) => h('td', {}, cell)))))));

  const statusLabel = (value) => t(`status.${value}`);
  const pill = (status) => h('span', { class: `pill s-${status}` }, statusLabel(status));
  const priorityBadge = (priority) => h('span', { class: `prio p-${priority}` }, t(`priority.${priority}`));
  const roleLabel = (role) => t(`role.${role}`);
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString(state.locale, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  const fmtDay = (iso) => (iso ? new Date(iso).toLocaleDateString(state.locale, { dateStyle: 'medium' }) : '—');
  const isStaff = () => state.user?.role === 'staff' || state.user?.role === 'admin';
  const isAdmin = () => state.user?.role === 'admin';
  const debounce = (fn, ms) => { let timer; return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); }; };
  const go = (path) => { location.hash = path; };
  const MAX_PHOTO_MB = 5;
  const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

  // Photos are read as base64 and sent in JSON, so the server can apply the same checks as for other input.
  function readPhoto(file) {
    if (!file) throw new Error(t('photo.choose'));
    if (!PHOTO_TYPES.includes(file.type)) throw new Error(t('photo.type'));
    if (file.size > MAX_PHOTO_MB * 1024 * 1024) throw new Error(t('photo.tooBig', { max: MAX_PHOTO_MB }));
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(new Error(t('photo.readError')));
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
    if (!res.ok) throw new Error(t('photos.unavailable'));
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
      const error = new Error(data.error || t('api.generic', { status: res.status }));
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
      ? [['#/tickets', t('nav.workQueue')], ['#/dashboard', t('nav.dashboard')], ['#/new', t('nav.newRequest')]]
      : [['#/tickets', t('nav.myRequests')], ['#/new', t('nav.newRequest')]];
    links.push(['#/settings', t('nav.notifications')]);
    if (isAdmin()) {
      links.push(['#/users', t('nav.users')], ['#/categories', t('nav.categories')], ['#/audit', t('nav.audit')]);
    }
    return h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('strong', {}, 'CC3'), h('span', {}, t('brand.tagline'))),
      h('nav', { 'aria-label': t('nav.label') }, links.map(([href, text]) => h('a', { href }, text))),
      h('div', { class: 'who' },
        h('span', {}, `${state.user.name} · ${roleLabel(state.user.role)}`),
        h('button', { class: 'ghost small', onclick: logout }, t('nav.signOut'))));
  }

  const layout = (content) => h('div', {}, navigation(), h('main', { class: 'container' }, content));

  // Every screen ends with the language choice, so it is available before and after sign-in.
  function languagePicker() {
    const select = selectEl(LOCALES, state.locale, t('lang.label'));
    select.addEventListener('change', () => setLocale(select.value));
    return h('footer', { class: 'lang-footer' }, h('label', { class: 'inline' }, `${t('lang.label')} `, select));
  }

  const mount = (node) => app.replaceChildren(node, languagePicker());

  // ---------- Sign in and registration ----------
  function authShell(title, form, extras = []) {
    return h('div', { class: 'auth' },
      h('div', { class: 'auth-card' },
        h('p', { class: 'muted small' }, t('app.tagline')),
        h('h1', {}, title),
        form,
        ...extras));
  }

  async function viewLogin() {
    const config = await api('GET', '/auth/config').catch(() => ({ localLogin: true, oidc: false, ldap: false }));
    const cityButton = config.oidc
      ? h('a', { class: 'button', href: '/api/auth/oidc/login' }, t('login.cityButton'))
      : null;
    if (!config.localLogin && !config.ldap) {
      return authShell(t('login.title'), h('div', { class: 'stack' },
        cityButton || h('p', { class: 'error' }, t('login.notConfigured'))));
    }
    const error = h('p', { class: 'error', role: 'alert' });
    const email = h('input', { type: config.ldap ? 'text' : 'email', required: true, autocomplete: 'username' });
    const password = h('input', { type: 'password', required: true, autocomplete: 'current-password' });
    const submit = h('button', { type: 'submit' }, t('login.submit'));

    const demo = config.localLogin ? h('div', { class: 'demo' },
      h('strong', { class: 'small' }, t('login.demoHeading')),
      DEMO_ACCOUNTS.map(([role, mail, pass]) => h('button', {
        type: 'button', class: 'ghost small',
        onclick: () => { email.value = mail; password.value = pass; },
      }, `${roleLabel(role)}: ${mail}`))) : null;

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
    }, labeled(config.ldap ? t('login.emailOrUser') : t('login.email'), email),
      labeled(t('login.password'), password), error, submit);

    return authShell(t('login.title'), h('div', { class: 'stack' }, cityButton, form), [
      h('p', { class: 'muted' }, `${t('login.newHere')} `, h('a', { href: '#/register' }, t('login.createAccount'))),
      ...(demo ? [demo] : []),
    ]);
  }

  function viewRegister() {
    const error = h('p', { class: 'error', role: 'alert' });
    const name = h('input', { required: true, maxlength: 100, autocomplete: 'name' });
    const email = h('input', { type: 'email', required: true, autocomplete: 'email' });
    const password = h('input', { type: 'password', required: true, minlength: 8, autocomplete: 'new-password' });
    const confirm = h('input', { type: 'password', required: true, minlength: 8, autocomplete: 'new-password' });
    const submit = h('button', { type: 'submit' }, t('register.submit'));

    const form = h('form', {
      class: 'stack',
      onsubmit: async (event) => {
        event.preventDefault();
        error.textContent = '';
        if (password.value !== confirm.value) {
          error.textContent = t('register.mismatch');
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
    }, labeled(t('register.name'), name), labeled(t('register.email'), email),
      labeled(t('register.password'), password), labeled(t('register.confirm'), confirm),
      error, submit);

    return authShell(t('register.title'), form, [
      h('p', { class: 'muted' }, `${t('register.already')} `, h('a', { href: '#/login' }, t('register.signIn'))),
    ]);
  }

  // ---------- Request list (residents: my requests; staff: work queue) ----------
  async function viewTickets() {
    const staff = isStaff();
    const statusOptions = [
      ...(staff ? [['active', t('queue.openRequests')], ['', t('queue.allRequests')]] : [['', t('queue.allMine')]]),
      ...STATUS_KEYS.map((value) => [value, statusLabel(value)]),
    ];
    const status = selectEl(statusOptions, staff ? 'active' : '', t('queue.filterStatus'));
    const search = h('input', { type: 'search', placeholder: t('queue.search'), 'aria-label': t('queue.searchLabel') });
    const mineBox = h('input', { type: 'checkbox' });
    const mine = staff ? h('label', { class: 'inline' }, mineBox, ` ${t('queue.mine')}`) : null;
    const list = h('div', {}, h('p', { class: 'muted' }, t('common.loading')));

    async function load() {
      const params = new URLSearchParams();
      if (status.value) params.set('status', status.value);
      if (search.value.trim()) params.set('q', search.value.trim());
      if (mineBox.checked) params.set('mine', '1');
      try {
        const { tickets } = await api('GET', `/tickets?${params}`);
        list.replaceChildren(tickets.length
          ? table(
            [t('col.request'), t('col.title'), t('col.category'), t('col.status'), t('col.priority'), t('col.updated')],
            tickets.map((ticket) => [
              h('a', { href: `#/tickets/${ticket.id}`, class: 'mono' }, ticket.number),
              h('a', { href: `#/tickets/${ticket.id}` }, ticket.title),
              ticket.categoryName,
              pill(ticket.status),
              priorityBadge(ticket.priority),
              h('span', { class: 'muted small' }, fmtDate(ticket.updatedAt)),
            ]))
          : h('p', { class: 'muted' }, t('queue.empty')));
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
          h('h1', {}, staff ? t('queue.title') : t('residents.title')),
          h('a', { class: 'button', href: '#/new' }, t('nav.newRequest'))),
        h('p', { class: 'muted' }, staff ? t('queue.intro') : t('residents.intro')),
        h('div', { class: 'toolbar' }, status, search, mine),
        list));
  }

  // ---------- New request ----------
  async function viewNew() {
    const error = h('p', { class: 'error', role: 'alert' });
    const category = selectEl(
      [['', t('new.chooseCategory')], ...state.meta.categories.map((c) => [String(c.id), `${c.name} (${c.departmentName})`])],
      '',
      t('field.category'),
    );
    const title = h('input', { required: true, maxlength: 140, placeholder: t('new.titlePlaceholder') });
    const location = h('input', { maxlength: 200, placeholder: t('new.locationPlaceholder') });
    const description = h('textarea', {
      rows: 5, required: true, maxlength: 4000,
      placeholder: t('new.descriptionPlaceholder'),
    });
    const photo = h('input', { type: 'file', accept: PHOTO_TYPES.join(','), 'aria-label': t('new.photoLabel') });
    const submit = h('button', { type: 'submit' }, t('new.submit'));

    const form = h('form', {
      class: 'stack',
      onsubmit: async (event) => {
        event.preventDefault();
        error.textContent = '';
        if (!category.value) {
          error.textContent = t('new.chooseCategoryError');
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
              sessionStorage.setItem('cc3.photoNotice', t('new.photoNotSaved', { message: err.message }));
            }
          }
          go(`/tickets/${data.ticket.id}`);
        } catch (err) {
          error.textContent = err.message;
          submit.disabled = false;
        }
      },
    }, labeled(t('field.category'), category), labeled(t('field.title'), title),
      labeled(t('new.location'), location), labeled(t('new.describe'), description),
      labeled(t('new.photo'), photo),
      error, submit);

    return card(
      h('h1', {}, t('new.title')),
      h('p', { class: 'muted' }, t('new.intro')),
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
      ? h('li', { class: 'event' }, `${fmtDate(item.at)} · ${item.data.actorName || t('ticket.system')}: ${item.data.message}`)
      : h('li', { class: `comment${item.data.internal ? ' internal' : ''}` },
        h('div', { class: 'muted small' },
          `${item.data.authorName}${item.data.internal ? ` · ${t('ticket.internalNote')}` : ''} · ${fmtDate(item.at)}`),
        h('p', {}, item.data.body)))));

    // Resident reply / staff comment form
    const commentText = h('textarea', {
      rows: 3, maxlength: 2000,
      placeholder: staff ? t('ticket.replyPlaceholder') : t('ticket.updatePlaceholder'),
      'aria-label': t('ticket.comment'),
    });
    const internalBox = h('input', { type: 'checkbox' });
    const commentError = h('p', { class: 'error', role: 'alert' });
    const commentSubmit = h('button', { type: 'submit' }, t('ticket.post'));
    const commentForm = closed && !staff
      ? h('p', { class: 'muted' }, t('ticket.closedForResident'))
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
        staff ? h('label', { class: 'inline' }, internalBox, ` ${t('ticket.internalCheck')}`) : null,
        commentError, commentSubmit);

    // Staff management panel
    let controls = null;
    if (staff) {
      const statusSel = selectEl(STATUS_KEYS.map((value) => [value, statusLabel(value)]), ticket.status, t('field.status'));
      const prioritySel = selectEl(PRIORITY_KEYS.map((value) => [value, t(`priority.${value}`)]), ticket.priority, t('field.priority'));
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
        h('h3', {}, t('ticket.manage')),
        h('div', { class: 'grid2' },
          labeled(t('field.status'), statusSel),
          labeled(t('field.priority'), prioritySel)),
        h('div', { class: 'row' },
          h('button', { onclick: () => save({ status: statusSel.value, priority: prioritySel.value }) }, t('ticket.save')),
          h('button', { class: 'ghost', onclick: () => save({ assignToMe: !assignedToMe }) },
            assignedToMe ? t('ticket.unassignMe') : t('ticket.assignMe'))),
        manageError);
    }

    const fact = (label, value) => h('div', {}, h('dt', {}, label), h('dd', {}, value || '—'));

    // Photos: thumbnails, plus an upload control unless the request is closed (staff can always add).
    const photoError = h('p', { class: 'error', role: 'alert' });
    const photoInput = h('input', { type: 'file', accept: PHOTO_TYPES.join(','), 'aria-label': t('photos.choose') });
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
    }, t('photos.add'));
    const canUpload = staff || !closed;
    const photoGrid = attachments.length
      ? h('div', { class: 'photos' }, attachments.map((a) => {
        const img = h('img', { alt: t('photos.alt', { name: a.filename }), loading: 'lazy' });
        fetchPhotoUrl(a.id).then((url) => { img.src = url; }).catch(() => { img.alt = t('photos.altUnavailable'); });
        return h('figure', {}, img,
          h('figcaption', { class: 'small muted' }, `${a.filename} · ${a.uploadedByName} · ${fmtDate(a.createdAt)}`));
      }))
      : h('p', { class: 'muted' }, t('photos.none'));
    const photosCard = card(
      h('h3', {}, t('photos.heading')),
      notice ? h('p', { class: 'error', role: 'status' }, notice) : null,
      photoGrid,
      canUpload
        ? h('div', { class: 'row' }, photoInput, photoButton)
        : h('p', { class: 'muted small' }, t('photos.closed')),
      photoError);

    return h('div', { class: 'ticket-layout' },
      h('p', {}, h('a', { href: '#/tickets' }, t('ticket.back'))),
      card(
        h('div', { class: 'row between' },
          h('div', {}, h('p', { class: 'mono muted' }, ticket.number), h('h1', {}, ticket.title)),
          pill(ticket.status)),
        h('dl', { class: 'facts' },
          fact(t('field.category'), ticket.categoryName),
          fact(t('field.department'), ticket.departmentName),
          fact(t('field.priority'), t(`priority.${ticket.priority}`)),
          fact(t('field.location'), ticket.location),
          fact(t('field.submittedBy'), ticket.submittedByName),
          fact(t('field.assignedTo'), ticket.assignedToName || t('field.unassigned')),
          fact(t('field.submitted'), fmtDate(ticket.createdAt)),
          fact(t('field.responseTarget'), ticket.dueAt ? fmtDate(ticket.dueAt) : t('field.none')),
          fact(t('field.statusLink'), `${location.origin}/#/status/${ticket.publicToken}`),
          fact(t('field.lastUpdate'), fmtDate(ticket.updatedAt)),
          ticket.resolvedAt ? fact(t('field.resolved'), fmtDate(ticket.resolvedAt)) : null),
        h('h3', {}, t('ticket.description')),
        h('p', { class: 'pre' }, ticket.description)),
      photosCard,
      controls,
      card(
        h('h3', {}, t('ticket.history')),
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
    const submit = h('button', { type: 'submit' }, t('settings.save'));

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
          message.textContent = t('settings.saved');
        } catch (err) {
          error.textContent = err.message;
        } finally {
          submit.disabled = false;
        }
      },
    },
    h('label', { class: 'inline' }, emailBox, ` ${t('settings.email')}`),
    h('label', { class: 'inline' }, smsBox, ` ${t('settings.sms')}`),
    labeled(t('settings.phone'), phone),
    h('p', { class: 'muted small' }, t('settings.phoneHelp')),
    message, error, submit);

    return card(
      h('h1', {}, t('settings.title')),
      h('p', { class: 'muted' }, t('settings.intro')),
      form);
  }

  // ---------- Dashboard (staff) ----------
  // The export needs the sign-in token, so it is fetched and then saved, rather than opened as a link.
  async function downloadCsv(notice) {
    notice.textContent = t('dash.preparing');
    const res = await fetch('/api/reports/requests.csv', { headers: { Authorization: `Bearer ${state.token}` } });
    if (!res.ok) {
      notice.textContent = t('dash.exportFailed');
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
    const exportNotice = h('span', { class: 'muted small', role: 'status' });
    return h('div', { class: 'stack' },
      h('div', { class: 'row between' },
        h('h1', {}, t('dash.title')),
        h('div', {}, exportNotice,
          h('button', { class: 'ghost', onclick: () => downloadCsv(exportNotice) }, t('dash.download')))),
      h('div', { class: 'stats' },
        stat(t('dash.open'), d.open, t('dash.totalHint', { total: d.total })),
        stat(t('dash.overdue'), d.overdue, t('dash.overdueHint')),
        stat(t('dash.onTime'), d.slaMetPercent == null ? '—' : `${d.slaMetPercent}%`, t('dash.onTimeHint')),
        stat(t('dash.avgDays'), d.avgResolutionDays ?? '—', t('dash.avgHint')),
        stat(t('dash.aging'), d.aging, t('dash.agingHint')),
        stat(t('dash.closedRejected'), closedCount, t('dash.allTime'))),
      card(
        h('h3', {}, t('dash.byDepartment')),
        table([t('dash.department'), t('dash.requests'), t('dash.resolved'), t('dash.resolvedPct')],
          d.byDepartment.map((x) => [
            x.name, x.total, x.resolved, x.total ? `${Math.round((100 * x.resolved) / x.total)}%` : '—',
          ]))),
      card(
        h('h3', {}, t('dash.byCategory')),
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
    const deptOptions = [['', t('users.noDept')], ...state.meta.departments.map((d) => [String(d.id), d.name])];

    const rows = users.map((u) => {
      const role = selectEl(ROLE_KEYS.map((r) => [r, roleLabel(r)]), u.role, t('users.roleFor', { name: u.name }));
      const dept = selectEl(deptOptions, u.departmentId ? String(u.departmentId) : '', t('users.deptFor', { name: u.name }));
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

    const log = notifications.length
      ? table([t('col.when'), t('col.channel'), t('col.to'), t('col.message'), t('col.status')], notifications.map((n) => [
        h('span', { class: 'small muted' }, fmtDate(n.createdAt)),
        n.channel === 'sms' ? t('notif.text') : t('notif.email'),
        n.recipient,
        n.subject || (n.channel === 'sms' ? t('notif.textMessage') : ''),
        n.error
          ? t('notif.failedWith', { status: t(`notif.${n.status}`), error: n.error })
          : t(`notif.${n.status}`),
      ]))
      : h('p', { class: 'muted' }, t('users.noNotifications'));

    return h('div', { class: 'stack' },
      card(
        h('h1', {}, t('users.title')),
        h('p', { class: 'muted' }, t('users.intro')),
        notice,
        table([t('col.person'), t('col.role'), t('col.department')], rows)),
      card(
        h('h3', {}, t('users.recent')),
        h('p', { class: 'muted small' }, t('users.outboxNote')),
        log));
  }

  // ---------- Administration: categories and audit log ----------
  const parseHours = (raw) => (String(raw).trim() === '' ? null : Number(raw));

  async function viewCategories() {
    const { categories } = await api('GET', '/categories');
    const notice = h('p', { class: 'error', role: 'alert' });
    const deptOptions = state.meta.departments.map((d) => [String(d.id), d.name]);
    const hoursInput = (value, label) => h('input', {
      type: 'number', min: 1, max: 8760, step: 1, placeholder: t('cat.noTarget'),
      value: value === null || value === undefined ? '' : String(value),
      'aria-label': label,
    });

    const rows = categories.map((c) => {
      const name = h('input', { value: c.name, maxlength: 60, 'aria-label': t('cat.rowName', { name: c.name }) });
      const dept = selectEl(deptOptions, String(c.departmentId), t('cat.rowDept', { name: c.name }));
      const target = hoursInput(c.slaHours, t('cat.rowTarget', { name: c.name }));
      const active = selectEl([['true', t('cat.active')], ['false', t('cat.inactive')]], String(c.active), t('cat.rowStatus', { name: c.name }));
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
      return [name, dept, target, h('span', { class: 'small muted' }, t('cat.hours')), active];
    });

    const newName = h('input', { maxlength: 60, placeholder: t('cat.namePlaceholder'), 'aria-label': t('cat.name') });
    const newDept = selectEl(deptOptions, deptOptions[0] && deptOptions[0][0], t('cat.department'));
    const newTarget = hoursInput(null, t('cat.target'));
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
        h('h1', {}, t('cat.title')),
        h('p', { class: 'muted' }, t('cat.intro')),
        notice,
        table([t('col.category'), t('col.department'), t('col.target'), '', t('col.status')], rows)),
      card(
        h('h3', {}, t('cat.addHeading')),
        h('div', { class: 'row' }, newName, newDept, newTarget,
          h('button', { onclick: add }, t('cat.addButton')))));
  }

  async function viewAudit() {
    const { entries } = await api('GET', '/audit');
    return card(
      h('h1', {}, t('audit.title')),
      h('p', { class: 'muted' }, t('audit.intro')),
      entries.length
        ? table([t('col.when'), t('col.who'), t('col.change'), t('col.detail')], entries.map((e) => [
          h('span', { class: 'small muted' }, fmtDate(e.createdAt)),
          e.actorName || t('ticket.system'),
          t(`audit.${e.action}`),
          e.detail,
        ]))
        : h('p', { class: 'muted' }, t('audit.none')));
  }

  // ---------- Public status (no sign-in) ----------
  // Shows progress for a request to anyone holding its link. It never shows descriptions, locations or names.
  async function viewPublicStatus(token) {
    let r;
    try {
      r = await api('GET', `/public/requests/${token}`);
    } catch {
      return h('main', { class: 'container' }, card(
        h('h1', {}, t('public.notFound')),
        h('p', { class: 'muted' }, t('public.checkLink'))));
    }
    return h('main', { class: 'container' }, card(
      h('p', { class: 'mono muted' }, r.number),
      h('h1', {}, r.categoryName),
      h('p', {}, h('span', { class: `pill s-${r.status}` }, statusLabel(r.status))),
      h('p', {}, t('public.submitted', { date: fmtDate(r.submittedAt) })),
      h('p', {}, r.dueAt ? t('public.target', { date: fmtDate(r.dueAt) }) : t('public.noTarget')),
      r.resolvedAt
        ? h('p', {}, t('public.resolved', { date: fmtDate(r.resolvedAt) }))
        : h('p', {}, t('public.lastUpdate', { date: fmtDate(r.updatedAt) })),
      h('p', { class: 'muted small' }, t('public.progressOnly'))));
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
    // Each render gets a number. If a newer one starts before this one finishes, this one must not show its screen.
    const seq = ++state.renderSeq;
    const show = (node) => { if (seq === state.renderSeq) mount(node); };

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
    if (publicStatus) return show(await viewPublicStatus(publicStatus[1]));
    try {
      if (state.token && !state.user) {
        try {
          state.user = (await api('GET', '/me')).user;
        } catch {
          clearSession();
        }
      }

      if (!state.user) {
        if (path === '/register') return show(viewRegister());
        if (path !== '/login') return go('/login');
        return show(await viewLogin());
      }

      if (path === '/login' || path === '/register' || path === '/') return go('/tickets');
      if (!state.meta) state.meta = await api('GET', '/meta');

      const route = ROUTES.find((r) => r.re.test(path));
      if (!route) {
        return show(layout(card(h('h2', {}, t('page.notFound')),
          h('p', {}, t('page.useMenu')))));
      }
      if ((route.role === 'staff' && !isStaff()) || (route.role === 'admin' && !isAdmin())) {
        return show(layout(card(h('h2', {}, t('page.notAvailable')),
          h('p', {}, t('page.staffOnly')))));
      }

      const content = await route.view(path.match(route.re));
      return show(layout(content));
    } catch (err) {
      return show(layout(card(h('h2', {}, t('page.error')),
        h('p', { class: 'error' }, err.message),
        h('p', {}, h('a', { href: '#/tickets' }, t('page.startPage'))))));
    }
  }

  window.addEventListener('hashchange', render);
  loadStrings(state.locale).then(render);
})();
