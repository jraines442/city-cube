'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');
const { startFakeIdp } = require('./fake-idp');

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';
const APP_PORT = 39871;
const IDP_PORT = 39872;
const REDIRECT = `http://127.0.0.1:${APP_PORT}/api/auth/oidc/callback`;

let idp;
let app;
let stopApp;
let base;

const oidcConfig = (idpBase) => ({
  issuer: idpBase,
  clientId: 'cc3-test',
  clientSecret: '',
  redirectUri: REDIRECT,
  scopes: 'openid email profile',
  groupsClaim: 'groups',
  adminGroup: 'cc3-admin',
  staffGroup: 'cc3-staff',
});

// Runs the browser part of sign-in: app -> provider -> app. Returns the callback response.
async function signIn(identity) {
  idp.setUser('*', identity);
  const first = await fetch(`${base}/api/auth/oidc/login`, { redirect: 'manual' });
  assert.equal(first.status, 302, 'login should redirect to the provider');
  const providerUrl = first.headers.get('location');
  assert.ok(providerUrl.startsWith(idp.base), 'redirect should go to the identity provider');
  const toProvider = await fetch(providerUrl, { redirect: 'manual' });
  assert.equal(toProvider.status, 302);
  return fetch(toProvider.headers.get('location'), { redirect: 'manual' });
}

// Returns the session token from a successful callback.
async function tokenFrom(callbackResponse) {
  assert.equal(callbackResponse.status, 302, `callback should redirect, got ${callbackResponse.status}`);
  const match = callbackResponse.headers.get('location').match(/^\/#\/sso\?token=([0-9a-f]{64})$/);
  assert.ok(match, `unexpected redirect: ${callbackResponse.headers.get('location')}`);
  return match[1];
}

async function me(token) {
  const res = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  idp = await startFakeIdp(IDP_PORT);
  app = await start({
    port: APP_PORT,
    databaseUrl: TEST_DB,
    reset: true,
    runWorker: false,
    uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-oidc-')),
    auth: { oidc: oidcConfig(idp.base), localLogin: true },
  });
  stopApp = app.stop;
  base = `http://127.0.0.1:${APP_PORT}`;
});

after(async () => {
  await stopApp();
  await idp.close();
});

test('the sign-in page is told that city sign-in is on', async () => {
  const res = await fetch(`${base}/api/auth/config`);
  assert.deepEqual(await res.json(), { localLogin: true, oidc: true, ldap: false });
});

test('a person in the staff group signs in as staff', async () => {
  const token = await tokenFrom(await signIn({
    sub: 'idp-sam-001', email: 'sam.staff@city.example', name: 'Sam Staff', groups: ['cc3-staff'],
  }));
  const session = await me(token);
  assert.equal(session.status, 200);
  assert.equal(session.body.user.role, 'staff');
  assert.equal(session.body.user.email, 'sam.staff@city.example');
});

test('the role follows the provider: removing the group demotes at the next sign-in', async () => {
  const token = await tokenFrom(await signIn({
    sub: 'idp-sam-001', email: 'sam.staff@city.example', name: 'Sam Staff', groups: [],
  }));
  assert.equal((await me(token)).body.user.role, 'citizen');
});

test('the admin group gives the administrator role', async () => {
  const token = await tokenFrom(await signIn({
    sub: 'idp-ada-002', email: 'ada.admin@city.example', name: 'Ada Admin', groups: ['cc3-admin', 'cc3-staff'],
  }));
  assert.equal((await me(token)).body.user.role, 'admin');
});

test('the same person keeps one account across sign-ins', async () => {
  const a = await me(await tokenFrom(await signIn({ sub: 'idp-ada-002', email: 'ada.admin@city.example', name: 'Ada', groups: [] })));
  const b = await me(await tokenFrom(await signIn({ sub: 'idp-ada-002', email: 'ada.admin@city.example', name: 'Ada', groups: [] })));
  assert.equal(a.body.user.id, b.body.user.id);
});

test('a sign-in response can be used only once', async () => {
  idp.setUser('*', { sub: 'idp-once-003', email: 'once@city.example', name: 'Once', groups: [] });
  const first = await fetch(`${base}/api/auth/oidc/login`, { redirect: 'manual' });
  const toProvider = await fetch(first.headers.get('location'), { redirect: 'manual' });
  const callback = toProvider.headers.get('location');
  assert.equal((await fetch(callback, { redirect: 'manual' })).status, 302);
  const replay = await fetch(callback, { redirect: 'manual' });
  assert.equal(replay.status, 400);
});

test('a forged or unknown state is refused', async () => {
  const res = await fetch(`${base}/api/auth/oidc/callback?code=abc&state=forged`, { redirect: 'manual' });
  assert.equal(res.status, 400);
});

test('an unverified email address cannot sign in', async () => {
  const res = await signIn({ sub: 'idp-unverified-004', email: 'unverified@city.example', emailVerified: false, groups: [] });
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /must be verified/);
});

test('city sign-in never links to an account that has a local password', async () => {
  const res = await signIn({ sub: 'idp-riley-005', email: 'riley@demo.city', name: 'Riley', groups: [] });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /already exists/);
});

test('turning off password sign-in blocks the password form only', async () => {
  const local = await start({
    port: 0,
    databaseUrl: TEST_DB,
    runWorker: false,
    uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-oidc-off-')),
    auth: { oidc: oidcConfig(idp.base), localLogin: false },
  });
  try {
    const url = `http://127.0.0.1:${local.port}`;
    const config = await (await fetch(`${url}/api/auth/config`)).json();
    assert.deepEqual(config, { localLogin: false, oidc: true, ldap: false });

    const password = await fetch(`${url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'staff@demo.city', password: 'Staff123!' }),
    });
    assert.equal(password.status, 403);
  } finally {
    await local.stop();
  }
});
