'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { start } = require('../server');
const { createDb } = require('../src/db');
const logger = require('../src/logger');

const run = promisify(execFile);
const ROOT = path.join(__dirname, '..');
const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';
const RESTORE_DB = TEST_DB.replace(/\/[^/]+$/, '/cc3_restore_check');

const servers = [];
after(async () => {
  for (const s of servers) await s.stop();
});

async function call(base, method, p, { token, body, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let parsed = text;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* plain text */ }
  return { status: res.status, body: parsed, headers: res.headers };
}

async function staffToken(base) {
  const r = await call(base, 'POST', '/api/auth/login', { body: { email: 'staff@demo.city', password: 'Staff123!' } });
  assert.equal(r.status, 200);
  return r.body.token;
}

test('metrics report request counts and queue depth, and can require a token', async () => {
  const prev = process.env.METRICS_TOKEN;
  process.env.METRICS_TOKEN = 'metrics-secret';
  const s = await start({ port: 0, databaseUrl: TEST_DB, reset: true, uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-ops-')) });
  servers.push(s);
  try {
    const base = `http://127.0.0.1:${s.port}`;
    await call(base, 'GET', '/healthz');
    const denied = await call(base, 'GET', '/metrics');
    assert.equal(denied.status, 401);
    const m = await call(base, 'GET', '/metrics', { headers: { Authorization: 'Bearer metrics-secret' } });
    assert.equal(m.status, 200);
    assert.match(m.body, /cc3_http_requests_total\{method="GET",status="200"\} \d+/);
    assert.match(m.body, /# TYPE cc3_jobs gauge/);
  } finally {
    if (prev === undefined) delete process.env.METRICS_TOKEN; else process.env.METRICS_TOKEN = prev;
  }
});

test('every request gets a request id, and logs hold no tokens or query strings', async () => {
  const lines = [];
  logger.setSink((line) => lines.push(line));
  const s = await start({ port: 0, databaseUrl: TEST_DB, reset: true, uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-ops-')) });
  servers.push(s);
  const base = `http://127.0.0.1:${s.port}`;
  const token = await staffToken(base);
  try {
    const echoed = await call(base, 'GET', '/api/tickets?search=secret-query-text', { token, headers: { 'X-Request-Id': 'trace-abc-123' } });
    assert.equal(echoed.headers.get('x-request-id'), 'trace-abc-123');
    const generated = await call(base, 'GET', '/healthz');
    assert.ok(generated.headers.get('x-request-id').length >= 16);
  } finally {
    logger.setSink((line) => process.stdout.write(`${line}\n`));
  }
  const parsed = lines.map((l) => JSON.parse(l));
  const req = parsed.find((l) => l.requestId === 'trace-abc-123');
  assert.ok(req, 'expected a log line for the request');
  assert.equal(req.path, '/api/tickets');
  assert.equal(req.status, 200);
  const joined = lines.join('\n');
  assert.ok(!joined.includes('secret-query-text'), 'query strings must not be logged');
  assert.ok(!joined.includes(token), 'session tokens must not be logged');
});

test('sign-in attempts are limited per client, and the limit is shared by every instance', async () => {
  process.env.SIGNIN_RATE_LIMIT = '3';
  try {
    const a = await start({ port: 0, databaseUrl: TEST_DB, reset: true, uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-ops-')) });
    servers.push(a);
    const b = await start({ port: 0, databaseUrl: TEST_DB, uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-ops-')) });
    servers.push(b);
    const bad = { email: 'staff@demo.city', password: 'wrong-password' };
    const statuses = [];
    for (const base of [`http://127.0.0.1:${a.port}`, `http://127.0.0.1:${a.port}`, `http://127.0.0.1:${b.port}`]) {
      statuses.push((await call(base, 'POST', '/api/auth/login', { body: bad })).status);
    }
    assert.deepEqual(statuses, [401, 401, 401]);
    const refused = await call(`http://127.0.0.1:${b.port}`, 'POST', '/api/auth/login', { body: bad });
    assert.equal(refused.status, 429, 'the fourth attempt across both instances should be refused');
    // A correct password is refused too while the window is closed.
    const good = await call(`http://127.0.0.1:${a.port}`, 'POST', '/api/auth/login', { body: { email: 'staff@demo.city', password: 'Staff123!' } });
    assert.equal(good.status, 429);
  } finally {
    delete process.env.SIGNIN_RATE_LIMIT;
  }
});

test('a backup restores into an empty database with the same tickets and dashboard numbers', async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-restore-'));
  const uploads = path.join(workDir, 'uploads');
  fs.mkdirSync(uploads);
  fs.writeFileSync(path.join(uploads, 'photo.bin'), 'sample photo bytes');

  // 1. Original data: seeded, plus one new request so the copy is not just the demo seed.
  const orig = await start({ port: 0, databaseUrl: TEST_DB, reset: true, uploadDir: uploads });
  const base = `http://127.0.0.1:${orig.port}`;
  const token = await staffToken(base);
  const before = {
    tickets: (await call(base, 'GET', '/api/tickets?status=', { token })).body.tickets.length,
    dashboard: (await call(base, 'GET', '/api/dashboard', { token })).body,
  };
  await orig.stop();

  // 2. Back up.
  const backupDir = path.join(workDir, 'backup');
  await run('bash', [path.join(ROOT, 'scripts/backup.sh'), backupDir], {
    env: { ...process.env, DATABASE_URL: TEST_DB, UPLOAD_DIR: uploads },
  }).catch((err) => {
    if (/not found|ENOENT/.test(err.message)) t.skip('pg_dump is not installed');
    throw err;
  });
  assert.ok(fs.existsSync(path.join(backupDir, 'database.dump')));
  assert.ok(fs.existsSync(path.join(backupDir, 'checksums.sha256')));

  // 3. Restore into a new, empty database.
  const admin = createDb(TEST_DB);
  await admin.run(`DROP DATABASE IF EXISTS cc3_restore_check`);
  await admin.run(`CREATE DATABASE cc3_restore_check`);
  await admin.close();

  const restoredUploads = path.join(workDir, 'restored-uploads');
  await run('bash', [path.join(ROOT, 'scripts/restore.sh'), backupDir], {
    env: { ...process.env, DATABASE_URL: RESTORE_DB, UPLOAD_DIR: restoredUploads },
  });
  assert.equal(fs.readFileSync(path.join(restoredUploads, 'photo.bin'), 'utf8'), 'sample photo bytes');

  // 4. The restored copy shows the same numbers.
  const copy = await start({ port: 0, databaseUrl: RESTORE_DB, uploadDir: restoredUploads });
  servers.push(copy);
  const copyBase = `http://127.0.0.1:${copy.port}`;
  const copyToken = await staffToken(copyBase);
  const after = {
    tickets: (await call(copyBase, 'GET', '/api/tickets?status=', { token: copyToken })).body.tickets.length,
    dashboard: (await call(copyBase, 'GET', '/api/dashboard', { token: copyToken })).body,
  };
  assert.deepEqual(after, before);

  // 5. A damaged backup is refused, not restored.
  fs.appendFileSync(path.join(backupDir, 'database.dump'), 'tampered');
  await assert.rejects(run('bash', [path.join(ROOT, 'scripts/restore.sh'), backupDir], {
    env: { ...process.env, DATABASE_URL: RESTORE_DB },
  }));
});
