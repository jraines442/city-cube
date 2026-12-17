'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S3rver = require('s3rver');
const { createStorage } = require('../src/storage');
const { start } = require('../server');

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const S3_PORT = 9877;
const BUCKET = 'cc3-photos';
const KEY = '0123456789abcdef0123456789abcdef.png';

let s3;
let s3Dir;
let s3Config;
let stopApp;
let base;

before(async () => {
  s3Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-s3-'));
  s3 = new S3rver({
    port: S3_PORT,
    address: '127.0.0.1',
    silent: true,
    directory: s3Dir,
    resetOnClose: true,
    configureBuckets: [{ name: BUCKET, configs: [] }],
  });
  await s3.run();
  s3Config = {
    kind: 's3',
    bucket: BUCKET,
    region: 'us-east-1',
    endpoint: `http://127.0.0.1:${S3_PORT}`,
    accessKeyId: 'S3RVER',
    secretAccessKey: 'S3RVER',
  };
});

after(async () => {
  if (stopApp) await stopApp();
  await s3.close();
  fs.rmSync(s3Dir, { recursive: true, force: true });
});

test('the S3 adapter stores, reads and deletes photos', async () => {
  const storage = createStorage(s3Config);
  assert.equal(storage.kind, 's3');
  const bytes = Buffer.from(PNG_B64, 'base64');

  await storage.put(KEY, bytes, 'image/png');
  assert.deepEqual(await storage.get(KEY), bytes);

  await storage.remove(KEY);
  await assert.rejects(storage.get(KEY));
});

test('the local adapter round-trips photos and refuses unsafe keys', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-local-'));
  try {
    const storage = createStorage({ kind: 'local', dir });
    await storage.put(KEY, Buffer.from('x'), 'image/png');
    assert.equal((await storage.get(KEY)).toString(), 'x');
    await assert.rejects(storage.get('../../etc/passwd'), /Invalid storage key/);
    await assert.rejects(storage.put('notes.txt', Buffer.from('x'), 'text/plain'), /Invalid storage key/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an unknown backend is rejected at startup', () => {
  assert.throws(() => createStorage({ kind: 'floppy' }), /Unknown STORAGE_BACKEND/);
  assert.throws(() => createStorage({ kind: 's3', bucket: '' }), /S3_BUCKET is not set/);
});

test('the application stores photos in S3 and serves them back', async () => {
  const started = await start({
    port: 0,
    databaseUrl: TEST_DB,
    reset: true,
    storage: createStorage(s3Config),
    notifyConfig: {
      email: { provider: 'outbox', webhookUrl: '', from: 'test' },
      sms: { provider: 'outbox', twilioSid: '', twilioToken: '', from: '' },
    },
  });
  stopApp = started.stop;
  base = `http://127.0.0.1:${started.port}`;

  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'citizen@demo.city', password: 'Citizen123!' }),
  });
  const { token } = await login.json();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  const tickets = await (await fetch(`${base}/api/tickets`, { headers })).json();
  const ticket = tickets.tickets[0];
  const upload = await fetch(`${base}/api/tickets/${ticket.id}/attachments`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ filename: 'pothole.png', data: PNG_B64 }),
  });
  assert.equal(upload.status, 201);
  const photo = (await upload.json()).attachments.at(-1);

  const served = await fetch(`${base}/api/attachments/${photo.id}`, { headers });
  assert.equal(served.status, 200);
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), Buffer.from(PNG_B64, 'base64'));

  // s3rver keeps each object as "<key>._S3rver_object" next to its metadata files.
  const keys = fs.readdirSync(path.join(s3Dir, BUCKET))
    .filter((name) => name.endsWith('._S3rver_object'))
    .map((name) => name.replace(/\._S3rver_object$/, ''));
  assert.ok(keys.length >= 1, 'the photo should be in the bucket');
  assert.ok(keys.every((name) => /^[0-9a-f]{32}\.png$/.test(name)), `unexpected keys: ${keys}`);
});
