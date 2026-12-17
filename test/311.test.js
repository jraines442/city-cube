'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('pg');
const { start } = require('../server');

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';

let stopServer;
let base;
let adminToken;
let staffToken;
let citizenToken;
let potholeId;
let potholeSla;

async function call(method, path, { token, body, raw } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (raw) return { status: res.status, type: res.headers.get('content-type'), text };
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function login(email, password) {
  const r = await call('POST', '/api/auth/login', { body: { email, password } });
  assert.equal(r.status, 200);
  return r.body.token;
}

async function withDb(fn) {
  const client = new Client({ connectionString: TEST_DB });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

before(async () => {
  const started = await start({
    port: 0,
    databaseUrl: TEST_DB,
    reset: true,
    uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-311-test-')),
  });
  stopServer = started.stop;
  base = `http://127.0.0.1:${started.port}`;
  adminToken = await login('admin@demo.city', 'Admin123!');
  staffToken = await login('staff@demo.city', 'Staff123!');
  citizenToken = await login('citizen@demo.city', 'Citizen123!');
  const meta = await call('GET', '/api/meta', { token: citizenToken });
  potholeId = meta.body.categories.find((c) => c.name === 'Pothole').id;
});

after(async () => {
  await stopServer();
});

test('each category carries a response target, and new requests get a due date from it', async () => {
  const before = Date.now();
  const r = await call('POST', '/api/tickets', {
    token: citizenToken,
    body: { title: 'Deep pothole by the crossing', description: 'It is deep enough to catch a bicycle wheel.', categoryId: potholeId, location: 'Crossing' },
  });
  assert.equal(r.status, 201);
  assert.ok(r.body.ticket.dueAt, 'pothole has a 72 hour target');
  const due = Date.parse(r.body.ticket.dueAt);
  potholeSla = due - before;
  assert.ok(Math.abs(potholeSla - 72 * 3600000) < 60000, 'due about 72 hours after submission');
  assert.match(r.body.ticket.publicToken, /^[a-f0-9]{32}$/);
});

test('administrators create and edit categories; residents cannot', async () => {
  const dept = (await call('GET', '/api/meta', { token: citizenToken })).body.categories[0];
  const deptId = (await withDb((c) => c.query('SELECT id FROM departments ORDER BY id LIMIT 1'))).rows[0].id;

  const denied = await call('POST', '/api/categories', { token: citizenToken, body: { name: 'Nope', departmentId: deptId } });
  assert.equal(denied.status, 403);

  const created = await call('POST', '/api/categories', {
    token: adminToken,
    body: { name: 'Abandoned shopping cart', departmentId: deptId, slaHours: 96 },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.category.slaHours, 96);
  assert.ok(dept);

  const dup = await call('POST', '/api/categories', { token: adminToken, body: { name: 'Abandoned shopping cart', departmentId: deptId } });
  assert.equal(dup.status, 400);
  assert.match(dup.body.error, /already exists/);

  const badTarget = await call('PATCH', `/api/categories/${created.body.category.id}`, { token: adminToken, body: { slaHours: 0 } });
  assert.equal(badTarget.status, 400);

  const off = await call('PATCH', `/api/categories/${created.body.category.id}`, { token: adminToken, body: { active: false } });
  assert.equal(off.status, 200);
  assert.equal(off.body.category.active, false);

  const meta = await call('GET', '/api/meta', { token: citizenToken });
  assert.ok(!meta.body.categories.some((c) => c.name === 'Abandoned shopping cart'), 'inactive categories are not offered');

  const refused = await call('POST', '/api/tickets', {
    token: citizenToken,
    body: { title: 'Cart left in the river', description: 'A shopping cart sits in the shallows.', categoryId: created.body.category.id },
  });
  assert.equal(refused.status, 400);
});

test('a category without a target gives requests no due date', async () => {
  const meta = await call('GET', '/api/meta', { token: citizenToken });
  const general = meta.body.categories.find((c) => c.name === 'General question');
  const r = await call('POST', '/api/tickets', {
    token: citizenToken,
    body: { title: 'When is yard waste collected?', description: 'Please confirm the pickup days for this street.', categoryId: general.id },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.ticket.dueAt, null);
});

test('the public status page shows progress without private details', async () => {
  const mine = await call('GET', '/api/tickets?mine=0', { token: citizenToken });
  const ticket = mine.body.tickets.find((t) => t.title === 'Deep pothole by the crossing');
  const detail = await call('GET', `/api/tickets/${ticket.id}`, { token: citizenToken });
  const token = detail.body.ticket.publicToken;

  const r = await call('GET', `/api/public/requests/${token}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.number, ticket.number);
  assert.equal(r.body.statusLabel, 'New');
  assert.ok(r.body.dueAt);
  for (const hidden of ['description', 'location', 'submittedByName', 'assignedToName', 'comments', 'events', 'title']) {
    assert.equal(hidden in r.body, false, `${hidden} must not be public`);
  }

  assert.equal((await call('GET', '/api/public/requests/SR-2026-00001')).status, 404, 'request numbers are not a key');
  assert.equal((await call('GET', `/api/public/requests/${'0'.repeat(32)}`)).status, 404);
});

test('the CSV export is staff-only, escapes formulas and records the export', async () => {
  const denied = await call('GET', '/api/reports/requests.csv', { token: citizenToken, raw: true });
  assert.equal(denied.status, 403);

  // A request whose title starts with a formula must not run in a spreadsheet.
  const danger = await call('POST', '/api/tickets', {
    token: citizenToken,
    body: { title: '=HYPERLINK("https://example.test","click")', description: 'A test title that starts with a formula sign.', categoryId: potholeId, location: 'Lane, "north"' },
  });
  assert.equal(danger.status, 201);

  const r = await call('GET', '/api/reports/requests.csv', { token: staffToken, raw: true });
  assert.equal(r.status, 200);
  assert.match(r.type, /^text\/csv/);
  const lines = r.text.replace(/^﻿/, '').trim().split(/\r\n/);
  assert.equal(lines[0], 'Request number,Title,Location,Category,Department,Status,Priority,Submitted,Due,Resolved,Assigned to');
  assert.ok(lines.some((l) => l.includes(`'=HYPERLINK`)), 'formula is prefixed');
  assert.ok(lines.some((l) => l.includes('"Lane, ""north"""')), 'commas and quotes are escaped');
  assert.ok(!lines.join('\n').includes('Riley Resident'), 'submitter names are not exported');

  const log = await call('GET', '/api/audit', { token: adminToken });
  assert.ok(log.body.entries.some((e) => e.action === 'requests.export'));
});

test('the audit log records staff and administrator changes with the actor', async () => {
  const tickets = await call('GET', '/api/tickets', { token: staffToken });
  const ticket = tickets.body.tickets.find((t) => t.title === 'Deep pothole by the crossing');
  await call('PATCH', `/api/tickets/${ticket.id}`, { token: staffToken, body: { status: 'in_progress', assignToMe: true } });

  const users = await call('GET', '/api/users', { token: adminToken });
  const morgan = users.body.users.find((u) => u.email === 'morgan@demo.city');
  await call('PATCH', `/api/users/${morgan.id}`, { token: adminToken, body: { role: 'staff', departmentId: null } });
  await call('PATCH', `/api/users/${morgan.id}`, { token: adminToken, body: { role: 'citizen' } });

  const log = await call('GET', '/api/audit', { token: adminToken });
  const ticketEntry = log.body.entries.find((e) => e.action === 'request.update' && e.entityId === ticket.id);
  assert.ok(ticketEntry, 'request change recorded');
  assert.equal(ticketEntry.actorName, 'Sam Staff');
  assert.match(ticketEntry.detail, /Status changed to In progress|Status changed from/);
  const roleEntry = log.body.entries.find((e) => e.action === 'user.update' && e.entityId === morgan.id
    && e.detail.includes('role from citizen to staff'));
  assert.ok(roleEntry, 'role change recorded');
  assert.equal(roleEntry.actorName, 'Admin Demo');

  assert.equal((await call('GET', '/api/audit', { token: staffToken })).status, 403, 'only administrators read the log');
});

test('the dashboard counts overdue requests and the share resolved on time', async () => {
  const dash = await call('GET', '/api/dashboard', { token: staffToken });
  assert.equal(typeof dash.body.overdue, 'number');
  assert.ok(dash.body.slaMetPercent === null || (dash.body.slaMetPercent >= 0 && dash.body.slaMetPercent <= 100));

  const tickets = await call('GET', '/api/tickets', { token: staffToken });
  const ticket = tickets.body.tickets.find((t) => t.title === 'Deep pothole by the crossing');
  const before = dash.body.overdue;
  await withDb((c) => c.query("UPDATE tickets SET due_at = now() - interval '1 hour' WHERE id = $1", [ticket.id]));
  const after = await call('GET', '/api/dashboard', { token: staffToken });
  assert.equal(after.body.overdue, before + 1);

  await withDb((c) => c.query("UPDATE tickets SET status = 'closed', resolved_at = now() WHERE id = $1", [ticket.id]));
  const closed = await call('GET', '/api/dashboard', { token: staffToken });
  assert.equal(closed.body.overdue, before, 'closed requests are not overdue');
});

test('short status links redirect to the status page and reject unknown codes', async () => {
  const mine = await call('GET', '/api/tickets', { token: citizenToken });
  const ticket = mine.body.tickets.find((t) => t.title === 'Deep pothole by the crossing');
  const detail = await call('GET', `/api/tickets/${ticket.id}`, { token: citizenToken });
  const { shortCode, publicToken } = detail.body.ticket;
  assert.match(shortCode, /^[a-f0-9]{12}$/);

  const r = await fetch(`${base}/s/${shortCode}`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `/#/status/${publicToken}`);

  assert.equal((await fetch(`${base}/s/${'0'.repeat(12)}`, { redirect: 'manual' })).status, 404);
  assert.equal((await fetch(`${base}/s/not-a-code`, { redirect: 'manual' })).status, 404);
});
