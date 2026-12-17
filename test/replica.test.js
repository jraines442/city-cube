'use strict';
// Needs a streaming replica of the test database. Set DATABASE_REPLICA_URL to run these tests;
// without it they are skipped. See README "Read replica" for how to create one.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');
const { createDb } = require('../src/db');

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';
const REPLICA = process.env.DATABASE_REPLICA_URL || '';
const skip = REPLICA ? false : 'set DATABASE_REPLICA_URL to run the replica tests';
const servers = [];
const handles = [];
after(async () => {
  for (const s of servers) await s.stop();
  for (const h of handles) await h.close();
});

const tmpUploads = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-replica-'));

async function call(base, method, p, { token, body } = {}) {
  const h = {};
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

async function staffToken(base) {
  return (await call(base, 'POST', '/api/auth/login', { body: { email: 'staff@demo.city', password: 'Staff123!' } })).body.token;
}

// Wait until the replica has every row the primary has, so the comparison is fair.
async function waitForReplica(primary, replica, table) {
  const count = async (h) => (await h.get(`SELECT COUNT(*)::int AS n FROM ${table}`)).n;
  const want = await count(primary);
  for (let i = 0; i < 100; i += 1) {
    if ((await count(replica)) === want) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the replica did not catch up within 10 seconds');
}

test('reports come from the replica, with the same numbers as the primary', { skip }, async () => {
  const primaryOnly = await start({ port: 0, databaseUrl: TEST_DB, reset: true, replicaUrl: null, uploadDir: tmpUploads() });
  servers.push(primaryOnly);
  const pBase = `http://127.0.0.1:${primaryOnly.port}`;
  const pToken = await staffToken(pBase);

  // Write through the primary, then wait for the replica to receive it.
  const citizen = (await call(pBase, 'POST', '/api/auth/register', { body: { name: 'Replica Test', email: `replica-${Date.now()}@demo.city`, password: 'Replica123!' } })).body.token;
  const made = await call(pBase, 'POST', '/api/tickets', { token: citizen, body: { title: 'Replica check pothole', description: 'Written on the primary, read back from the replica.', location: '1 Test St', categoryId: 1 } });
  assert.equal(made.status, 201, JSON.stringify(made.body));

  const replicaHandle = createDb(REPLICA, { readOnly: true });
  handles.push(replicaHandle);
  await waitForReplica(primaryOnly.db, replicaHandle, 'tickets');

  const replicaApp = await start({ port: 0, databaseUrl: TEST_DB, replicaUrl: REPLICA, uploadDir: tmpUploads() });
  servers.push(replicaApp);
  const rBase = `http://127.0.0.1:${replicaApp.port}`;
  const rToken = await staffToken(rBase);

  const fromPrimary = await call(pBase, 'GET', '/api/dashboard', { token: pToken });
  const fromReplica = await call(rBase, 'GET', '/api/dashboard', { token: rToken });
  assert.equal(fromPrimary.headers.get('x-data-source'), 'primary');
  assert.equal(fromReplica.headers.get('x-data-source'), 'replica');
  assert.deepEqual(fromReplica.body, fromPrimary.body, 'replica and primary must report the same numbers');
  assert.ok(fromReplica.body.total >= 1);
});

test('when the replica is down, reports fall back to the primary', { skip }, async () => {
  const app = await start({ port: 0, databaseUrl: TEST_DB, replicaUrl: 'postgres://cc3:cc3pass@127.0.0.1:5999/cc3_test', uploadDir: tmpUploads() });
  servers.push(app);
  const base = `http://127.0.0.1:${app.port}`;
  const token = await staffToken(base);
  const r = await call(base, 'GET', '/api/dashboard', { token });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-data-source'), 'primary-fallback');
  assert.ok(r.body.total >= 1);
});

test('read-only sessions refuse writes', async () => {
  const h = createDb(TEST_DB, { readOnly: true });
  handles.push(h);
  await assert.rejects(h.run("INSERT INTO departments (name) VALUES ('should not be written')"), /read-only/);
});

test('metrics include replica lag when a replica is configured', { skip }, async () => {
  const app = await start({ port: 0, databaseUrl: TEST_DB, replicaUrl: REPLICA, uploadDir: tmpUploads() });
  servers.push(app);
  const text = await (await fetch(`http://127.0.0.1:${app.port}/metrics`)).text();
  assert.match(text, /cc3_replica_lag_seconds \d+\.\d{3}/);
});
