'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');
const { createDb, resetSchema } = require('../src/db');

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';

const options = () => ({
  port: 0,
  databaseUrl: TEST_DB,
  uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-instances-')),
  runWorker: false,
});

async function call(base, method, urlPath, { token, body } = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('two instances start at the same time on an empty database and seed it once', async () => {
  const admin = createDb(TEST_DB);
  await resetSchema(admin);
  await admin.close();

  const [a, b] = await Promise.all([start(options()), start(options())]);
  try {
    const departments = await a.db.get('SELECT COUNT(*)::int AS n FROM departments');
    assert.equal(departments.n, 5, 'sample departments must not be duplicated by the race');
    const users = await b.db.get("SELECT COUNT(*)::int AS n FROM users WHERE email = 'staff@demo.city'");
    assert.equal(users.n, 1);

    const baseA = `http://127.0.0.1:${a.port}`;
    const baseB = `http://127.0.0.1:${b.port}`;
    assert.equal((await call(baseA, 'GET', '/healthz')).status, 200);
    assert.equal((await call(baseB, 'GET', '/readyz')).body.status, 'ready');

    // State written through one instance is visible through the other.
    const login = await call(baseA, 'POST', '/api/auth/login', {
      body: { email: 'citizen@demo.city', password: 'Citizen123!' },
    });
    const meta = await call(baseA, 'GET', '/api/meta', { token: login.body.token });
    const created = await call(baseA, 'POST', '/api/tickets', {
      token: login.body.token,
      body: {
        title: 'Shared state across instances',
        description: 'Created through one instance and read through another.',
        categoryId: meta.body.categories[0].id,
      },
    });
    assert.equal(created.status, 201);

    const seenElsewhere = await call(baseB, 'GET', `/api/tickets/${created.body.ticket.id}`, {
      token: login.body.token,
    });
    assert.equal(seenElsewhere.status, 200);
    assert.equal(seenElsewhere.body.ticket.title, 'Shared state across instances');

    // Stopping one instance does not affect the other.
    await a.stop();
    assert.equal((await call(baseB, 'GET', '/api/me', { token: login.body.token })).status, 200);
  } finally {
    await b.stop().catch(() => {});
    await a.stop().catch(() => {});
  }
});
