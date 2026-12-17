'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../server');

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';

let stopServer;
let base;
let adminToken;
let staffToken;
let taylorToken;
let taylorId;
let riverTicket; // a ticket that belongs to someone other than Taylor
let newTicketId;

async function call(method, path, { token, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function login(email, password) {
  const r = await call('POST', '/api/auth/login', { body: { email, password } });
  assert.equal(r.status, 200, `login failed for ${email}: ${JSON.stringify(r.body)}`);
  return r.body.token;
}

before(async () => {
  const started = await start({
    port: 0,
    databaseUrl: TEST_DB,
    reset: true,
    uploadDir: require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'cc3-app-test-')),
  });
  stopServer = started.stop;
  base = `http://127.0.0.1:${started.port}`;
  adminToken = await login('admin@demo.city', 'Admin123!');
  staffToken = await login('staff@demo.city', 'Staff123!');
});

after(async () => {
  await stopServer();
});

test('seeded demo data is available to staff', async () => {
  const r = await call('GET', '/api/tickets?status=', { token: staffToken });
  assert.equal(r.status, 200);
  assert.ok(r.body.tickets.length >= 15, 'expected sample tickets');
  assert.ok(r.body.tickets.every((t) => /^SR-\d{4}-\d{5}$/.test(t.number)));
  riverTicket = r.body.tickets.find((t) => t.submittedByName === 'Riley Resident');
  assert.ok(riverTicket, 'expected a Riley Resident ticket');
});

test('metadata lists departments, categories, statuses and priorities', async () => {
  const r = await call('GET', '/api/meta', { token: staffToken });
  assert.equal(r.status, 200);
  assert.equal(r.body.departments.length, 5);
  assert.ok(r.body.categories.length >= 8);
  assert.ok(r.body.statuses.some((s) => s.value === 'waiting_citizen' && s.label === 'Waiting on citizen'));
  assert.deepEqual(r.body.priorities.map((p) => p.value), ['low', 'medium', 'high', 'critical']);
});

test('a resident can register, validate input and submit a request', async () => {
  const bad = await call('POST', '/api/auth/register', {
    body: { name: 'Taylor Test', email: 'taylor@example.com', password: 'short' },
  });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /Password must be at least 8/);

  const reg = await call('POST', '/api/auth/register', {
    body: { name: 'Taylor Test', email: 'Taylor@Example.com', password: 'Secret123' },
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.user.role, 'citizen');
  assert.equal(reg.body.user.email, 'taylor@example.com');
  taylorToken = reg.body.token;
  taylorId = reg.body.user.id;

  const dup = await call('POST', '/api/auth/register', {
    body: { name: 'Someone', email: 'citizen@demo.city', password: 'Secret123' },
  });
  assert.equal(dup.status, 409);

  const meta = await call('GET', '/api/meta', { token: taylorToken });
  const categoryId = meta.body.categories[0].id;

  const tooShort = await call('POST', '/api/tickets', {
    token: taylorToken,
    body: { title: 'Hi', description: 'x', categoryId },
  });
  assert.equal(tooShort.status, 400);

  const badCategory = await call('POST', '/api/tickets', {
    token: taylorToken,
    body: { title: 'Pothole on my street', description: 'A large hole near the mailbox.', categoryId: 99999 },
  });
  assert.equal(badCategory.status, 400);

  const created = await call('POST', '/api/tickets', {
    token: taylorToken,
    body: {
      title: 'Pothole on my street',
      description: 'A large hole near the mailbox, about 30cm wide.',
      categoryId,
      location: '12 Elm Court',
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.ticket.status, 'new');
  assert.equal(created.body.ticket.priority, 'medium');
  assert.equal(created.body.ticket.location, '12 Elm Court');
  assert.equal(created.body.events[0].message, 'Request submitted');
  newTicketId = created.body.ticket.id;

  const mine = await call('GET', '/api/tickets', { token: taylorToken });
  assert.equal(mine.body.tickets.length, 1);
  assert.equal(mine.body.tickets[0].id, newTicketId);
});

test('residents only see and change their own requests', async () => {
  const hidden = await call('GET', `/api/tickets/${riverTicket.id}`, { token: taylorToken });
  assert.equal(hidden.status, 404);

  const ownDetail = await call('GET', `/api/tickets/${newTicketId}`, { token: taylorToken });
  assert.equal(ownDetail.status, 200);

  const patch = await call('PATCH', `/api/tickets/${newTicketId}`, {
    token: taylorToken,
    body: { status: 'closed' },
  });
  assert.equal(patch.status, 403);

  const dash = await call('GET', '/api/dashboard', { token: taylorToken });
  assert.equal(dash.status, 403);

  const users = await call('GET', '/api/users', { token: staffToken });
  assert.equal(users.status, 403, 'staff cannot manage users');
});

test('staff work a request; internal notes stay hidden from residents', async () => {
  const patch = await call('PATCH', `/api/tickets/${newTicketId}`, {
    token: staffToken,
    body: { status: 'in_progress', priority: 'high', assignToMe: true },
  });
  assert.equal(patch.status, 200);
  assert.equal(patch.body.ticket.status, 'in_progress');
  assert.equal(patch.body.ticket.priority, 'high');
  assert.equal(patch.body.ticket.assignedToName, 'Sam Staff');
  const messages = patch.body.events.map((e) => e.message);
  assert.ok(messages.includes('Status changed from New to In progress'));
  assert.ok(messages.includes('Priority changed from Medium to High'));

  const internal = await call('POST', `/api/tickets/${newTicketId}/comments`, {
    token: staffToken,
    body: { text: 'Internal: crew can do this Thursday.', internal: true },
  });
  assert.equal(internal.status, 201);
  const pub = await call('POST', `/api/tickets/${newTicketId}/comments`, {
    token: staffToken,
    body: { text: 'We have scheduled a crew visit.', internal: false },
  });
  assert.equal(pub.status, 201);

  const asResident = await call('GET', `/api/tickets/${newTicketId}`, { token: taylorToken });
  const texts = asResident.body.comments.map((c) => c.body);
  assert.ok(texts.includes('We have scheduled a crew visit.'));
  assert.ok(!texts.some((t) => t.startsWith('Internal:')), 'resident must not see internal notes');

  const asStaff = await call('GET', `/api/tickets/${newTicketId}`, { token: staffToken });
  assert.ok(asStaff.body.comments.some((c) => c.internal === true));
});

test('a waiting request returns to in progress when the resident replies', async () => {
  await call('PATCH', `/api/tickets/${newTicketId}`, {
    token: staffToken,
    body: { status: 'waiting_citizen' },
  });
  const reply = await call('POST', `/api/tickets/${newTicketId}/comments`, {
    token: taylorToken,
    body: { text: 'Yes, it is right outside 12 Elm Court.' },
  });
  assert.equal(reply.status, 201);
  assert.equal(reply.body.ticket.status, 'in_progress');
  assert.ok(reply.body.events.some((e) => e.message === 'Status changed from Waiting on citizen to In progress'));
});

test('closing a request records a resolution time and blocks new resident comments', async () => {
  const closed = await call('PATCH', `/api/tickets/${newTicketId}`, {
    token: staffToken,
    body: { status: 'closed' },
  });
  assert.equal(closed.status, 200);
  assert.ok(closed.body.ticket.resolvedAt, 'resolvedAt should be set');

  const blocked = await call('POST', `/api/tickets/${newTicketId}/comments`, {
    token: taylorToken,
    body: { text: 'Still broken!' },
  });
  assert.equal(blocked.status, 409);
});

test('staff queue filters work', async () => {
  const active = await call('GET', '/api/tickets?status=active', { token: staffToken });
  assert.ok(active.body.tickets.every((t) => !['closed', 'rejected'].includes(t.status)));

  const search = await call('GET', '/api/tickets?q=' + encodeURIComponent('bench'), { token: staffToken });
  assert.ok(search.body.tickets.length >= 1);
  assert.ok(search.body.tickets.every((t) => /bench/i.test(t.title) || /SR-/.test(t.number)));

  const mine = await call('GET', '/api/tickets?mine=1', { token: staffToken });
  assert.ok(mine.body.tickets.every((t) => t.assignedToName === 'Sam Staff'));
});

test('dashboard reports totals, departments and categories', async () => {
  const r = await call('GET', '/api/dashboard', { token: staffToken });
  assert.equal(r.status, 200);
  assert.ok(r.body.total >= 16);
  assert.equal(r.body.total, Object.values(r.body.counts).reduce((a, b) => a + b, 0));
  assert.equal(r.body.byDepartment.length, 5);
  assert.ok(r.body.avgResolutionDays === null || r.body.avgResolutionDays >= 0);
  assert.ok(Array.isArray(r.body.byCategory));
});

test('administrators manage roles, with safeguards', async () => {
  const users = await call('GET', '/api/users', { token: adminToken });
  assert.equal(users.status, 200);
  const admin = users.body.users.find((u) => u.email === 'admin@demo.city');
  const riley = users.body.users.find((u) => u.email === 'riley@demo.city');

  const selfDemote = await call('PATCH', `/api/users/${admin.id}`, {
    token: adminToken,
    body: { role: 'staff' },
  });
  assert.equal(selfDemote.status, 400);

  const promote = await call('PATCH', `/api/users/${riley.id}`, {
    token: adminToken,
    body: { role: 'staff', departmentId: 1 },
  });
  assert.equal(promote.status, 200);
  assert.equal(promote.body.user.role, 'staff');

  const revert = await call('PATCH', `/api/users/${riley.id}`, {
    token: adminToken,
    body: { role: 'citizen', departmentId: null },
  });
  assert.equal(revert.status, 200);
  assert.equal(revert.body.user.role, 'citizen');
});

test('bad input and sessions are handled safely', async () => {
  const raw = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{not json',
  });
  assert.equal(raw.status, 400);

  const wrong = await call('POST', '/api/auth/login', {
    body: { email: 'citizen@demo.city', password: 'wrong-password' },
  });
  assert.equal(wrong.status, 401);

  const anon = await call('GET', '/api/tickets');
  assert.equal(anon.status, 401);

  const unknown = await call('GET', '/api/nope', { token: staffToken });
  assert.equal(unknown.status, 404);

  const badStatus = await call('PATCH', `/api/tickets/${newTicketId}`, {
    token: staffToken,
    body: { status: 'bogus' },
  });
  assert.equal(badStatus.status, 400);

  const wrongMethod = await call('DELETE', `/api/tickets/${newTicketId}`, { token: staffToken });
  assert.equal(wrongMethod.status, 405);
});

test('logging out ends the session', async () => {
  const out = await call('POST', '/api/auth/logout', { token: taylorToken });
  assert.equal(out.status, 200);
  const me = await call('GET', '/api/me', { token: taylorToken });
  assert.equal(me.status, 401);
});

test('the web app is served and files outside the public folder are blocked', async () => {
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type'), /text\/html/);
  assert.match(await home.text(), /CC3/);

  const spa = await fetch(base + '/tickets/3');
  assert.equal(spa.status, 200, 'unknown paths fall back to the app');

  const escape = await fetch(base + '/%2e%2e%2fpackage.json');
  assert.equal(escape.status, 403);
});
