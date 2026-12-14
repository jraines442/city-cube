'use strict';
const crypto = require('node:crypto');
const { createStorage } = require('./storage');
const { HttpError, bad, notFound, sendJson, readJson } = require('./http');
const { bearerToken, currentUser, startSession, endSession, publicUser, isStaff, hashPassword, verifyPassword } = require('./auth');
const { logEvent, nowIso, makeNumber } = require('./db');
const { STATUSES, STATUS_LABELS, PRIORITIES, ROLES, ACTIVE_SQL, EMAIL_RE } = require('./constants');
const { createNotifier } = require('./notify');
const { createOidc } = require('./oidc');
const { createLdap } = require('./ldap');
const { createRateLimiter } = require('./ratelimit');
const { log } = require('./logger');
const { MAX_PHOTO_BYTES, MAX_PHOTOS_PER_TICKET, detectImage, cleanFilename, decodeBase64 } = require('./uploads');

const ok = (body) => ({ status: 200, body });
const created = (body) => ({ status: 201, body });
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// A photo arrives as base64 inside JSON, so the request body must allow for the ~33% size increase.
const PHOTO_BODY_LIMIT = Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 1024;

const TICKET_SELECT = `
  SELECT t.id, t.number, t.title, t.description, t.location, t.status, t.priority,
         t.created_at AS "createdAt", t.updated_at AS "updatedAt", t.resolved_at AS "resolvedAt",
         t.submitted_by AS "submittedById", su.name AS "submittedByName",
         t.assigned_to AS "assignedToId", au.name AS "assignedToName",
         t.category_id AS "categoryId", c.name AS "categoryName",
         t.department_id AS "departmentId", d.name AS "departmentName"
  FROM tickets t
  JOIN users su ON su.id = t.submitted_by
  LEFT JOIN users au ON au.id = t.assigned_to
  JOIN categories c ON c.id = t.category_id
  JOIN departments d ON d.id = t.department_id`;

function str(value, label, min, max) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length === 0) throw bad(`${label} is required`);
  if (text.length < min) throw bad(`${label} must be at least ${min} characters`);
  if (text.length > max) throw bad(`${label} must be ${max} characters or fewer`);
  return text;
}

function normalizeEmail(value) {
  const email = str(value, 'Email', 3, 200).toLowerCase();
  if (!EMAIL_RE.test(email)) throw bad('Enter a valid email address');
  return email;
}

// Accepts common spellings such as "(503) 555-1234" and returns "+15035551234".
function normalizePhone(value) {
  const compact = String(value).replace(/[\s().-]/g, '');
  if (!/^\+[1-9]\d{6,14}$/.test(compact)) {
    throw bad('Enter a mobile number in international format, for example +15035551234');
  }
  return compact;
}

function idParam(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) throw notFound('Not found');
  return id;
}

// The address the request came from. Behind a load balancer, set TRUST_PROXY=true so the first X-Forwarded-For entry is used.
function clientAddress(req) {
  if (process.env.TRUST_PROXY === 'true') {
    const first = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (first) return first;
  }
  return req.socket.remoteAddress || 'unknown';
}

function createApi(db, options = {}) {
  const storage = options.storage || createStorage();
  const oidc = options.auth && options.auth.oidc ? createOidc(options.auth.oidc) : null;
  const ldap = options.auth && options.auth.ldap ? createLdap(options.auth.ldap) : null;
  const localLogin = !(options.auth && options.auth.localLogin === false);
  const notifier = options.notifier || createNotifier(db);
  const table = [];
  const limiter = createRateLimiter(db);
  const reporting = options.reportDb || db;

  const route = (method, pattern, auth, handler, extra = {}) => {
    const keys = [];
    const source = pattern.replace(/:(\w+)/g, (_, key) => {
      keys.push(key);
      return '([^/]+)';
    });
    table.push({ method, pattern, re: new RegExp(`^${source}$`), keys, auth, handler, maxBytes: extra.maxBytes, limit: extra.limit });
  };

  // Accounts created by city sign-in have this value instead of a password hash, so password sign-in cannot match them.
  const OIDC_PASSWORD = '!oidc';

  // Finds or creates the account for a verified city identity. The role comes from the provider's groups.
  async function upsertOidcUser(person) {
    return db.tx(async (t) => {
      let row = await t.get('SELECT id FROM users WHERE oidc_sub = ?', [person.sub]);
      if (!row) {
        const byEmail = await t.get('SELECT id, password_hash AS "passwordHash" FROM users WHERE email = ?', [person.email]);
        // Never link to an account that has a local password: anyone can register an email address.
        if (byEmail && byEmail.passwordHash !== OIDC_PASSWORD) {
          throw new HttpError(409, 'An account with this email already exists. Ask an administrator to link it to your city sign-in.');
        }
        row = byEmail || await t.get(
          'INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
          [person.email, person.name, OIDC_PASSWORD, person.role, nowIso()],
        );
      }
      await t.run('UPDATE users SET oidc_sub = ?, name = ?, role = ? WHERE id = ?',
        [person.sub, person.name, person.role, row.id]);
      return row.id;
    });
  }

  // A resident may only see their own requests; staff may see all of them.
  async function loadVisibleTicket(id, user) {
    const ticket = await db.get(`${TICKET_SELECT} WHERE t.id = ?`, [id]);
    if (!ticket) throw notFound('Request not found');
    if (!isStaff(user.role) && ticket.submittedById !== user.id) throw notFound('Request not found');
    return ticket;
  }

  async function ticketDetail(id, user) {
    const ticket = await loadVisibleTicket(id, user);
    const staff = isStaff(user.role);
    const comments = await db.all(
      `SELECT c.id, c.body, c.internal, c.created_at AS "createdAt",
              u.name AS "authorName", u.role AS "authorRole"
       FROM comments c JOIN users u ON u.id = c.author_id
       WHERE c.ticket_id = ? ${staff ? '' : 'AND NOT c.internal'}
       ORDER BY c.created_at, c.id`,
      [id],
    );
    const events = await db.all(
      `SELECT e.id, e.message, e.created_at AS "createdAt", u.name AS "actorName"
       FROM events e LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.ticket_id = ?
       ORDER BY e.created_at, e.id`,
      [id],
    );
    const attachments = await db.all(
      `SELECT a.id, a.filename, a.mime, a.size, a.created_at AS "createdAt", u.name AS "uploadedByName"
       FROM attachments a JOIN users u ON u.id = a.uploaded_by
       WHERE a.ticket_id = ?
       ORDER BY a.created_at, a.id`,
      [id],
    );
    return { ticket, comments, events, attachments };
  }

  async function notificationPrefs(userId) {
    const row = await db.get(
      'SELECT phone, notify_email AS "notifyEmail", notify_sms AS "notifySms" FROM users WHERE id = ?',
      [userId],
    );
    return { phone: row.phone, notifyEmail: row.notifyEmail === true, notifySms: row.notifySms === true };
  }

  // ---------- Auth ----------
  // Sign-in and registration are the easiest targets for guessing, so they are limited per client address.
  const SIGNIN_LIMIT = { max: Number(process.env.SIGNIN_RATE_LIMIT) || 10, windowSeconds: 15 * 60 };

  route('POST', '/api/auth/register', 'none', async ({ body }) => {
    const name = str(body.name, 'Name', 2, 100);
    const email = normalizeEmail(body.email);
    const password = str(body.password, 'Password', 8, 200);
    if (await db.get('SELECT id FROM users WHERE email = ?', [email])) {
      throw new HttpError(409, 'An account with that email already exists');
    }
    const { id: userId } = await db.get(
      'INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
      [email, name, hashPassword(password), 'citizen', nowIso()],
    );
    return created({ token: await startSession(db, userId), user: await publicUser(db, userId) });
  }, { limit: SIGNIN_LIMIT });

  route('GET', '/api/auth/config', 'none', () => ok({ localLogin, oidc: Boolean(oidc), ldap: Boolean(ldap) }));

  // Sign-in with the city's identity provider. The browser is redirected to the provider and back.
  route('GET', '/api/auth/oidc/login', 'none', async () => {
    if (!oidc) throw notFound('City sign-in is not configured');
    return { redirect: await oidc.authorizationUrl(db) };
  });

  route('GET', '/api/auth/oidc/callback', 'none', async ({ url }) => {
    if (!oidc) throw notFound('City sign-in is not configured');
    if (url.searchParams.get('error')) {
      throw new HttpError(400, 'The city sign-in was cancelled or failed. Please try again.');
    }
    const person = await oidc.complete(db, {
      code: url.searchParams.get('code'),
      state: url.searchParams.get('state'),
    });
    const userId = await upsertOidcUser(person);
    // The session token is passed in the URL fragment, which browsers do not send back to the server.
    return { redirect: `/#/sso?token=${await startSession(db, userId)}` };
  });

  route('POST', '/api/auth/login', 'none', async ({ body }) => {
    const password = typeof body.password === 'string' ? body.password : '';
    // With a city directory, the sign-in name can be a username such as jdoe, not only an email address.
    if (ldap) {
      const identifier = typeof body.email === 'string' ? body.email.trim().slice(0, 200) : '';
      const person = await ldap.authenticate(identifier, password);
      if (person) {
        const userId = await upsertOidcUser(person);
        return ok({ token: await startSession(db, userId), user: await publicUser(db, userId) });
      }
    }
    if (!localLogin) {
      if (ldap) throw new HttpError(401, 'Name or password is incorrect');
      throw new HttpError(403, 'Password sign-in is turned off. Use the city sign-in instead.');
    }
    const email = ldap ? String(body.email || '').trim().toLowerCase() : normalizeEmail(body.email);
    const row = await db.get('SELECT id, password_hash FROM users WHERE email = ?', [email]);
    if (!row || row.password_hash === OIDC_PASSWORD || !verifyPassword(password, row.password_hash)) {
      throw new HttpError(401, ldap ? 'Name or password is incorrect' : 'Email or password is incorrect');
    }
    return ok({ token: await startSession(db, row.id), user: await publicUser(db, row.id) });
  }, { limit: SIGNIN_LIMIT });

  route('POST', '/api/auth/logout', 'user', async ({ req }) => {
    await endSession(db, bearerToken(req));
    return ok({ ok: true });
  });

  route('GET', '/api/me', 'user', ({ user }) => ok({ user }));

  // ---------- Notification preferences ----------
  route('GET', '/api/me/notifications', 'user', async ({ user }) => ok(await notificationPrefs(user.id)));

  route('PATCH', '/api/me/notifications', 'user', async ({ body, user }) => {
    const current = await notificationPrefs(user.id);
    const flag = (value, fallback) => (value === undefined ? fallback : value === true);

    let phone = current.phone;
    if (body.phone !== undefined) {
      const raw = typeof body.phone === 'string' ? body.phone.trim() : '';
      phone = raw === '' ? null : normalizePhone(raw);
    }
    const notifyEmail = flag(body.notifyEmail, current.notifyEmail);
    const notifySms = flag(body.notifySms, current.notifySms);
    if (notifySms && !phone) throw bad('Add a mobile number to get text messages');

    await db.run('UPDATE users SET phone = ?, notify_email = ?, notify_sms = ? WHERE id = ?',
      [phone, notifyEmail, notifySms, user.id]);
    return ok(await notificationPrefs(user.id));
  });

  // ---------- Reference data ----------
  route('GET', '/api/meta', 'user', async () => ok({
    departments: await db.all('SELECT id, name FROM departments ORDER BY name'),
    categories: await db.all(
      `SELECT c.id, c.name, d.name AS "departmentName"
       FROM categories c JOIN departments d ON d.id = c.department_id
       ORDER BY c.name`,
    ),
    statuses: STATUSES.map((value) => ({ value, label: STATUS_LABELS[value] })),
    priorities: PRIORITIES.map((value) => ({ value, label: cap(value) })),
  }));

  // ---------- Tickets ----------
  route('GET', '/api/tickets', 'user', async ({ url, user }) => {
    const where = [];
    const args = [];
    if (!isStaff(user.role)) {
      where.push('t.submitted_by = ?');
      args.push(user.id);
    } else if (url.searchParams.get('mine') === '1') {
      where.push('t.assigned_to = ?');
      args.push(user.id);
    }
    const status = url.searchParams.get('status') || '';
    if (status === 'active') {
      where.push(ACTIVE_SQL);
    } else if (STATUSES.includes(status)) {
      where.push('t.status = ?');
      args.push(status);
    }
    const q = (url.searchParams.get('q') || '').trim().slice(0, 100);
    if (q) {
      where.push('(t.title ILIKE ? OR t.number ILIKE ?)');
      args.push(`%${q}%`, `%${q}%`);
    }
    const sql = `${TICKET_SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}
                 ORDER BY t.updated_at DESC LIMIT 200`;
    return ok({ tickets: await db.all(sql, args) });
  });

  route('POST', '/api/tickets', 'user', async ({ body, user }) => {
    const title = str(body.title, 'Title', 5, 140);
    const description = str(body.description, 'Description', 10, 4000);
    const location = typeof body.location === 'string' && body.location.trim()
      ? str(body.location, 'Location', 1, 200)
      : null;
    const category = await db.get('SELECT id, department_id AS "deptId" FROM categories WHERE id = ?',
      [Number(body.categoryId)]);
    if (!category) throw bad('Choose a valid category');

    const ts = nowIso();
    const id = await db.tx(async (t) => {
      const { id: newId } = await t.get(
        `INSERT INTO tickets (title, description, location, category_id, department_id, status, priority,
                              submitted_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'new', 'medium', ?, ?, ?) RETURNING id`,
        [title, description, location, category.id, category.deptId, user.id, ts, ts],
      );
      await t.run('UPDATE tickets SET number = ? WHERE id = ?', [makeNumber(ts, newId), newId]);
      await logEvent(t, newId, user.id, 'Request submitted', ts);
      return newId;
    });
    return created(await ticketDetail(id, user));
  });

  route('GET', '/api/tickets/:id', 'user', async ({ params, user }) => ok(await ticketDetail(idParam(params.id), user)));

  // Staff-only: change status, priority, or assignment.
  route('PATCH', '/api/tickets/:id', 'staff', async ({ params, body, user }) => {
    const id = idParam(params.id);
    const ticket = await db.get('SELECT * FROM tickets WHERE id = ?', [id]);
    if (!ticket) throw notFound('Request not found');

    const ts = nowIso();
    const sets = [];
    const args = [];
    const events = [];
    let newStatus = null;

    if (body.status !== undefined && body.status !== ticket.status) {
      if (!STATUSES.includes(body.status)) throw bad('Choose a valid status');
      const closing = body.status === 'closed' || body.status === 'rejected';
      sets.push('status = ?', 'resolved_at = ?');
      args.push(body.status, closing ? ts : null);
      events.push(`Status changed from ${STATUS_LABELS[ticket.status]} to ${STATUS_LABELS[body.status]}`);
      newStatus = body.status;
    }

    if (body.priority !== undefined && body.priority !== ticket.priority) {
      if (!PRIORITIES.includes(body.priority)) throw bad('Choose a valid priority');
      sets.push('priority = ?');
      args.push(body.priority);
      events.push(`Priority changed from ${cap(ticket.priority)} to ${cap(body.priority)}`);
    }

    if (body.assignToMe !== undefined) {
      const target = body.assignToMe ? user.id : null;
      if (target !== ticket.assigned_to) {
        sets.push('assigned_to = ?');
        args.push(target);
        events.push(target ? `Assigned to ${user.name}` : 'Unassigned');
      }
    }

    if (sets.length === 0) return ok(await ticketDetail(id, user));

    await db.tx(async (t) => {
      sets.push('updated_at = ?');
      args.push(ts);
      await t.run(`UPDATE tickets SET ${sets.join(', ')} WHERE id = ?`, [...args, id]);
      for (const message of events) await logEvent(t, id, user.id, message, ts);
      // The notification job commits with the change, so it is never lost and never sent for a rollback.
      if (newStatus && ticket.submitted_by !== user.id) {
        const label = STATUS_LABELS[newStatus];
        await notifier.notify({
          userId: ticket.submitted_by,
          ticketId: id,
          subject: `Update on ${ticket.number}: ${label}`,
          body: `Your request "${ticket.title}" (${ticket.number}) is now ${label}. Sign in to CC3 to see the details.`,
          smsText: `CC3: request ${ticket.number} is now ${label}. Sign in to CC3 for details.`,
        }, t);
      }
    });
    return ok(await ticketDetail(id, user));
  });

  route('POST', '/api/tickets/:id/comments', 'user', async ({ params, body, user }) => {
    const id = idParam(params.id);
    const ticket = await loadVisibleTicket(id, user);
    const text = str(body.text, 'Comment', 1, 2000);
    const staff = isStaff(user.role);
    const internal = staff && body.internal === true;

    if (!staff && (ticket.status === 'closed' || ticket.status === 'rejected')) {
      throw new HttpError(409, 'This request is closed. Submit a new request if the problem comes back.');
    }

    const ts = nowIso();
    await db.tx(async (t) => {
      await t.run('INSERT INTO comments (ticket_id, author_id, body, internal, created_at) VALUES (?, ?, ?, ?, ?)',
        [id, user.id, text, internal, ts]);
      if (!staff && ticket.status === 'waiting_citizen') {
        await t.run("UPDATE tickets SET status = 'in_progress', updated_at = ? WHERE id = ?", [ts, id]);
        await logEvent(t, id, user.id, 'Status changed from Waiting on citizen to In progress', ts);
      } else {
        await t.run('UPDATE tickets SET updated_at = ? WHERE id = ?', [ts, id]);
      }

      // Internal notes never trigger a message. Public replies notify the other side.
      if (!internal) {
        if (staff && ticket.submittedById !== user.id) {
          await notifier.notify({
            userId: ticket.submittedById,
            ticketId: id,
            subject: `New reply on ${ticket.number}`,
            body: `The city replied to your request "${ticket.title}" (${ticket.number}). Sign in to CC3 to read the reply.`,
            smsText: `CC3: the city replied to request ${ticket.number}. Sign in to CC3 to read it.`,
          }, t);
        }
        if (!staff && ticket.assignedToId && ticket.assignedToId !== user.id) {
          await notifier.notify({
            userId: ticket.assignedToId,
            ticketId: id,
            subject: `Resident replied on ${ticket.number}`,
            body: `${user.name} replied to "${ticket.title}" (${ticket.number}). Sign in to CC3 to read the reply.`,
            smsText: `CC3: a resident replied to request ${ticket.number}. Sign in to CC3 to read it.`,
          }, t);
        }
      }
    });
    return created(await ticketDetail(id, user));
  });

  // ---------- Photos ----------
  // Body: { filename, data } where data is base64 (a data: URL prefix is also accepted).
  route('POST', '/api/tickets/:id/attachments', 'user', async ({ params, body, user }) => {
    const id = idParam(params.id);
    const ticket = await loadVisibleTicket(id, user);
    if (!isStaff(user.role) && (ticket.status === 'closed' || ticket.status === 'rejected')) {
      throw new HttpError(409, 'This request is closed. Submit a new request if the problem comes back.');
    }
    const { n } = await db.get('SELECT COUNT(*)::int AS n FROM attachments WHERE ticket_id = ?', [id]);
    if (n >= MAX_PHOTOS_PER_TICKET) {
      throw bad(`A request can have up to ${MAX_PHOTOS_PER_TICKET} photos`);
    }

    const buffer = decodeBase64(body.data);
    if (!buffer || buffer.length === 0) throw bad('Choose a photo to upload');
    if (buffer.length > MAX_PHOTO_BYTES) throw new HttpError(413, 'Photos must be 5 MB or smaller');
    const kind = detectImage(buffer);
    if (!kind) throw bad('Upload a JPEG, PNG or WebP photo');

    const filename = cleanFilename(body.filename);
    const storageName = crypto.randomBytes(16).toString('hex') + kind.ext;
    await storage.put(storageName, buffer, kind.mime);

    const ts = nowIso();
    try {
      await db.tx(async (t) => {
        await t.run(
          `INSERT INTO attachments (ticket_id, uploaded_by, filename, mime, size, storage_name, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [id, user.id, filename, kind.mime, buffer.length, storageName, ts],
        );
        await logEvent(t, id, user.id, `Photo added: ${filename}`, ts);
        await t.run('UPDATE tickets SET updated_at = ? WHERE id = ?', [ts, id]);
      });
    } catch (err) {
      await storage.remove(storageName);
      throw err;
    }
    return created(await ticketDetail(id, user));
  }, { maxBytes: PHOTO_BODY_LIMIT });

  // Photos are served only to people who can see the request they belong to.
  route('GET', '/api/attachments/:id', 'user', async ({ params, user }) => {
    const id = idParam(params.id);
    const row = await db.get(
      'SELECT ticket_id AS "ticketId", filename, mime, storage_name AS "storageName" FROM attachments WHERE id = ?',
      [id],
    );
    if (!row) throw notFound('Photo not found');
    await loadVisibleTicket(row.ticketId, user);
    let data;
    try {
      data = await storage.get(row.storageName);
    } catch {
      throw notFound('Photo not found');
    }
    return { raw: true, mime: row.mime, filename: row.filename, data };
  });

  // ---------- Staff dashboard ----------
  // Reports read from the replica when DATABASE_REPLICA_URL is set. If the replica is unreachable, the primary answers.
  async function dashboardFrom(db) {
    const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    for (const row of await db.all('SELECT status, COUNT(*)::int AS n FROM tickets GROUP BY status')) {
      counts[row.status] = row.n;
    }
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const open = STATUSES.filter((s) => s !== 'closed' && s !== 'rejected').reduce((a, s) => a + counts[s], 0);
    const avg = (await db.get(
      `SELECT AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 86400.0)::float8 AS days
       FROM tickets WHERE resolved_at IS NOT NULL`,
    )).days;
    const { n: aging } = await db.get(
      `SELECT COUNT(*)::int AS n FROM tickets
       WHERE status NOT IN ('closed', 'rejected')
         AND created_at < now() - interval '7 days'`,
    );
    const byDepartment = await db.all(
      `SELECT d.name, COUNT(t.id)::int AS total,
              COALESCE(SUM(CASE WHEN t.status IN ('closed', 'rejected') THEN 1 ELSE 0 END), 0)::int AS resolved
       FROM departments d LEFT JOIN tickets t ON t.department_id = d.id
       GROUP BY d.id ORDER BY d.name`,
    );
    const byCategory = await db.all(
      `SELECT c.name, COUNT(t.id)::int AS total
       FROM categories c LEFT JOIN tickets t ON t.category_id = c.id
       GROUP BY c.id ORDER BY total DESC, c.name`,
    );
    return {
      total,
      open,
      aging,
      avgResolutionDays: avg == null ? null : Math.round(avg * 10) / 10,
      counts,
      byDepartment,
      byCategory,
    };
  }

  route('GET', '/api/dashboard', 'staff', async () => {
    try {
      const body = await dashboardFrom(reporting);
      return { status: 200, body, headers: { 'X-Data-Source': reporting === db ? 'primary' : 'replica' } };
    } catch (err) {
      if (reporting === db) throw err;
      log('warn', 'replica unavailable for a report; answering from the primary', { message: err.message });
      return { status: 200, body: await dashboardFrom(db), headers: { 'X-Data-Source': 'primary-fallback' } };
    }
  });

  // ---------- Administration ----------
  route('GET', '/api/users', 'admin', async () => ok({
    users: await db.all(
      `SELECT u.id, u.name, u.email, u.role, u.department_id AS "departmentId", d.name AS "departmentName"
       FROM users u LEFT JOIN departments d ON d.id = u.department_id
       ORDER BY u.role, u.name`,
    ),
  }));

  // The notification log. In the default "outbox" mode this is where messages are visible.
  route('GET', '/api/notifications', 'admin', async () => ok({
    notifications: await db.all(
      `SELECT n.id, n.channel, n.recipient, n.subject, n.status, n.error,
              n.created_at AS "createdAt", n.ticket_id AS "ticketId"
       FROM notifications n ORDER BY n.id DESC LIMIT 100`,
    ),
  }));

  route('PATCH', '/api/users/:id', 'admin', async ({ params, body, user }) => {
    const id = idParam(params.id);
    const target = await db.get('SELECT id, role, department_id AS "departmentId" FROM users WHERE id = ?', [id]);
    if (!target) throw notFound('User not found');

    const role = body.role === undefined ? target.role : body.role;
    if (!ROLES.includes(role)) throw bad('Choose a valid role');
    if (target.id === user.id && role !== 'admin') {
      throw bad("You can't remove your own administrator role");
    }

    let departmentId = target.departmentId;
    if (body.departmentId !== undefined) {
      if (body.departmentId === null || body.departmentId === '') {
        departmentId = null;
      } else {
        const dept = await db.get('SELECT id FROM departments WHERE id = ?', [Number(body.departmentId)]);
        if (!dept) throw bad('Choose a valid department');
        departmentId = dept.id;
      }
    }

    await db.run('UPDATE users SET role = ?, department_id = ? WHERE id = ?', [role, departmentId, id]);
    return ok({ user: await publicUser(db, id) });
  });

  // ---------- Dispatcher ----------
  return async function handle(req, res, url) {
    let pathMatched = false;
    for (const entry of table) {
      const m = entry.re.exec(url.pathname);
      if (!m) continue;
      pathMatched = true;
      if (entry.method !== req.method) continue;

      if (entry.limit) {
        const key = `${entry.method} ${entry.pattern} ${clientAddress(req)}`;
        if (!(await limiter.allow(key, entry.limit.max, entry.limit.windowSeconds))) {
          throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.');
        }
      }

      const params = {};
      entry.keys.forEach((key, i) => {
        params[key] = decodeURIComponent(m[i + 1]);
      });

      let body = null;
      if (req.method === 'POST' || req.method === 'PATCH') {
        body = await readJson(req, entry.maxBytes);
        if (!body || typeof body !== 'object' || Array.isArray(body)) body = {};
      }

      const ctx = { req, url, params, body, user: null };
      if (entry.auth !== 'none') {
        ctx.user = await currentUser(db, req);
        if (!ctx.user) throw new HttpError(401, 'Please sign in to continue');
        if (entry.auth === 'staff' && !isStaff(ctx.user.role)) {
          throw new HttpError(403, 'This page is only available to city staff');
        }
        if (entry.auth === 'admin' && ctx.user.role !== 'admin') {
          throw new HttpError(403, 'Only administrators can do that');
        }
      }

      const result = await entry.handler(ctx);
      if (result.redirect) {
        res.writeHead(302, { Location: result.redirect, 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (result.raw) {
        res.writeHead(200, {
          'Content-Type': result.mime,
          'Content-Length': result.data.length,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
        });
        return res.end(result.data);
      }
      return sendJson(res, result.status, result.body, result.headers);
    }
    if (pathMatched) throw new HttpError(405, 'That action is not supported here');
    throw new HttpError(404, 'Unknown API route');
  };
}

module.exports = { createApi };
