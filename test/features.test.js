'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');

// A valid 1x1 PNG.
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';

let stopServer;
let worker;
let db;
let base;
let uploadDir;
let staffToken;
let caseyToken;
let morganToken;
let rileyToken;
let caseyId;
let staffId;

async function call(method, urlPath, { token, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + urlPath, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

async function login(email, password) {
  const r = await call('POST', '/api/auth/login', { body: { email, password } });
  assert.equal(r.status, 200, `login failed for ${email}`);
  return r.body.token;
}

async function findTicket(title) {
  const r = await call('GET', '/api/tickets?status=', { token: staffToken });
  const ticket = r.body.tickets.find((t) => t.title === title);
  assert.ok(ticket, `expected ticket "${title}"`);
  return ticket;
}

const userIdOf = async (email) => (await db.get('SELECT id FROM users WHERE email = ?', [email])).id;
// Notifications are written by the background worker, so run it before reading them.
const notesFor = async (id) => {
  await worker.drain();
  return db.all('SELECT channel, recipient, subject, body, status FROM notifications WHERE user_id = ? ORDER BY id', [id]);
};

before(async () => {
  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-test-photos-'));
  const started = await start({
    port: 0,
    databaseUrl: TEST_DB,
    reset: true,
    uploadDir,
    // Outbox only: the tests never contact an email or SMS provider.
    notifyConfig: {
      email: { provider: 'outbox', webhookUrl: '', from: 'test' },
      sms: { provider: 'outbox', twilioSid: '', twilioToken: '', from: '' },
    },
  });
  stopServer = started.stop;
  worker = started.worker;
  db = started.db;
  base = `http://127.0.0.1:${started.port}`;
  staffToken = await login('staff@demo.city', 'Staff123!');
  caseyToken = await login('citizen@demo.city', 'Citizen123!');
  morganToken = await login('morgan@demo.city', 'Citizen123!');
  rileyToken = await login('riley@demo.city', 'Citizen123!');
  caseyId = await userIdOf('citizen@demo.city');
  staffId = await userIdOf('staff@demo.city');
});

after(async () => {
  await stopServer();
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

test('status changes notify the resident, and internal notes do not', async () => {
  const ticket = await findTicket('Couch dumped behind the plaza');
  const before = (await notesFor(caseyId)).length;

  const patch = await call('PATCH', `/api/tickets/${ticket.id}`, { token: staffToken, body: { status: 'open' } });
  assert.equal(patch.status, 200);
  const afterStatus = await notesFor(caseyId);
  assert.equal(afterStatus.length, before + 1, 'status change should notify the resident');
  const last = afterStatus[afterStatus.length - 1];
  assert.equal(last.channel, 'email');
  assert.equal(last.status, 'logged', 'default outbox mode records the message without sending');
  assert.match(last.subject, /^Update on SR-\d{4}-\d{5}: Open$/);

  const internal = await call('POST', `/api/tickets/${ticket.id}/comments`, {
    token: staffToken,
    body: { text: 'Internal: check the camera first.', internal: true },
  });
  assert.equal(internal.status, 201);
  assert.equal((await notesFor(caseyId)).length, before + 1, 'internal notes must not notify anyone');
});

test('a public staff reply notifies the resident without copying the reply text', async () => {
  const ticket = await findTicket('Couch dumped behind the plaza');
  const reply = await call('POST', `/api/tickets/${ticket.id}/comments`, {
    token: staffToken,
    body: { text: 'Crew visit is booked for Thursday morning.' },
  });
  assert.equal(reply.status, 201);
  const latest = (await notesFor(caseyId)).pop();
  assert.match(latest.subject, /^New reply on SR-/);
  assert.ok(!latest.body.includes('Thursday'), 'the message must point to CC3, not repeat the reply');
});

test('text messages are opt-in and need a mobile number in international format', async () => {
  const noPhone = await call('PATCH', '/api/me/notifications', { token: caseyToken, body: { notifySms: true } });
  assert.equal(noPhone.status, 400);
  assert.match(noPhone.body.error, /Add a mobile number/);

  const badPhone = await call('PATCH', '/api/me/notifications', { token: caseyToken, body: { phone: '503-555-1234' } });
  assert.equal(badPhone.status, 400);
  assert.match(badPhone.body.error, /international format/);

  const saved = await call('PATCH', '/api/me/notifications', {
    token: caseyToken,
    body: { phone: '+1 (503) 555-1234', notifySms: true },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.phone, '+15035551234');
  assert.equal(saved.body.notifySms, true);

  const ticket = await findTicket('Couch dumped behind the plaza');
  await call('POST', `/api/tickets/${ticket.id}/comments`, { token: staffToken, body: { text: 'Any update on the couch?' } });
  const sms = (await notesFor(caseyId)).filter((n) => n.channel === 'sms');
  assert.equal(sms.length, 1);
  assert.equal(sms[0].recipient, '+15035551234');
  assert.match(sms[0].body, /^CC3: /);
  assert.ok(sms[0].body.length < 160, 'texts should fit in one SMS segment');
});

test('turning email off stops emails but keeps texts', async () => {
  const off = await call('PATCH', '/api/me/notifications', { token: caseyToken, body: { notifyEmail: false } });
  assert.equal(off.body.notifyEmail, false);
  const emailsBefore = (await notesFor(caseyId)).filter((n) => n.channel === 'email').length;
  const smsBefore = (await notesFor(caseyId)).filter((n) => n.channel === 'sms').length;

  const ticket = await findTicket('Couch dumped behind the plaza');
  await call('POST', `/api/tickets/${ticket.id}/comments`, { token: staffToken, body: { text: 'Second update.' } });

  const after = await notesFor(caseyId);
  assert.equal(after.filter((n) => n.channel === 'email').length, emailsBefore);
  assert.equal(after.filter((n) => n.channel === 'sms').length, smsBefore + 1);
});

test('a resident reply notifies the staff member assigned to the request', async () => {
  const ticket = await findTicket('Swing set bolt is loose');
  const before = (await notesFor(staffId)).length;
  const reply = await call('POST', `/api/tickets/${ticket.id}/comments`, {
    token: rileyToken,
    body: { text: 'Yes, the bolt is still loose.' },
  });
  assert.equal(reply.status, 201);
  const all = await notesFor(staffId);
  const latest = all[all.length - 1];
  assert.equal(all.length, before + 1);
  assert.match(latest.subject, /^Resident replied on SR-/);
  assert.ok(!latest.body.includes('bolt is still loose'));
});

test('photos must be JPEG, PNG or WebP, and are stored under random names', async () => {
  const ticket = await findTicket('Couch dumped behind the plaza');

  const created = await call('POST', `/api/tickets/${ticket.id}/attachments`, {
    token: caseyToken,
    body: { filename: '../../secret.png', data: PNG_B64 },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.attachments.length, 1);
  assert.equal(created.body.attachments[0].filename, 'secret.png', 'folder parts are removed from the name');
  const photoId = created.body.attachments[0].id;

  const text = await call('POST', `/api/tickets/${ticket.id}/attachments`, {
    token: caseyToken,
    body: { filename: 'notes.txt', data: Buffer.from('hello world').toString('base64') },
  });
  assert.equal(text.status, 400);
  assert.match(text.body.error, /JPEG, PNG or WebP/);

  const dataUrl = await call('POST', `/api/tickets/${ticket.id}/attachments`, {
    token: caseyToken,
    body: { filename: 'second.png', data: `data:image/png;base64,${PNG_B64}` },
  });
  assert.equal(dataUrl.status, 201);

  const stored = fs.readdirSync(uploadDir);
  assert.ok(stored.length >= 2);
  assert.ok(stored.every((name) => /^[0-9a-f]{32}\.png$/.test(name)), `unexpected stored names: ${stored}`);
  assert.ok(!stored.some((name) => name.includes('secret')));

  const photo = await fetch(`${base}/api/attachments/${photoId}`, { headers: { Authorization: `Bearer ${caseyToken}` } });
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get('content-type'), 'image/png');
  assert.equal(photo.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), Buffer.from(PNG_B64, 'base64'));
});

test('photos are only visible to people who can see the request', async () => {
  const ticket = await findTicket('Couch dumped behind the plaza');
  const detail = await call('GET', `/api/tickets/${ticket.id}`, { token: caseyToken });
  const photoId = detail.body.attachments[0].id;

  const other = await fetch(`${base}/api/attachments/${photoId}`, { headers: { Authorization: `Bearer ${morganToken}` } });
  assert.equal(other.status, 404);

  const anon = await fetch(`${base}/api/attachments/${photoId}`);
  assert.equal(anon.status, 401);

  const staff = await fetch(`${base}/api/attachments/${photoId}`, { headers: { Authorization: `Bearer ${staffToken}` } });
  assert.equal(staff.status, 200);

  const missing = await call('GET', '/api/attachments/999999', { token: caseyToken });
  assert.equal(missing.status, 404);
});

test('photos are size-limited and closed requests cannot take new ones', async () => {
  const ticket = await findTicket('Couch dumped behind the plaza');
  const big = Buffer.alloc(5 * 1024 * 1024 + 1);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(big);
  const tooBig = await call('POST', `/api/tickets/${ticket.id}/attachments`, {
    token: caseyToken,
    body: { filename: 'huge.png', data: big.toString('base64') },
  });
  assert.equal(tooBig.status, 413);

  const closed = await findTicket('Pothole on Ocean Blvd near the school');
  const blocked = await call('POST', `/api/tickets/${closed.id}/attachments`, {
    token: morganToken,
    body: { filename: 'late.png', data: PNG_B64 },
  });
  assert.equal(blocked.status, 409);
});

test('the notification log is for administrators only', async () => {
  const adminToken = await login('admin@demo.city', 'Admin123!');
  const log = await call('GET', '/api/notifications', { token: adminToken });
  assert.equal(log.status, 200);
  assert.ok(log.body.notifications.length > 0);
  const staff = await call('GET', '/api/notifications', { token: staffToken });
  assert.equal(staff.status, 403);
});
