'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ldapjs = require('ldapjs');
const { start } = require('../server');

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';
const BASE = 'dc=city,dc=gov';
const PEOPLE = `ou=people,${BASE}`;
const GROUPS = `ou=groups,${BASE}`;
const STAFF_GROUP = `cn=cc3-staff,${GROUPS}`;
const ADMIN_GROUP = `cn=cc3-admins,${GROUPS}`;
const SERVICE_DN = `cn=cc3-service,ou=services,${BASE}`;
const SERVICE_PW = 'service-secret';

// A small city directory. Tests change `groups` to simulate a role change.
const directory = [
  { uid: 'jdoe', mail: 'jdoe@city.gov', cn: 'Jordan Doe', password: 'Jordan-pass-1', groups: [STAFF_GROUP] },
  { uid: 'boss', mail: 'boss@city.gov', cn: 'Pat Boss', password: 'Boss-pass-1', groups: [ADMIN_GROUP] },
  { uid: 'nomail', cn: 'No Email', password: 'Nomail-pass-1', groups: [] },
  { uid: 'dup1', mail: 'dup@city.gov', cn: 'Dup One', password: 'Dup-pass-1', groups: [] },
  { uid: 'dup2', mail: 'dup@city.gov', cn: 'Dup Two', password: 'Dup-pass-2', groups: [] },
  { uid: 'citizen', mail: 'resident@city.gov', cn: 'Riley Resident', password: 'Resident-pass-1', groups: [] },
  // Same email as the local demo resident account, which has its own password.
  { uid: 'clash', mail: 'citizen@demo.city', cn: 'Clash Account', password: 'Clash-pass-1', groups: [] },
];
const dnOf = (u) => `uid=${u.uid},${PEOPLE}`;
const attrsOf = (u) => {
  const a = { uid: [u.uid], cn: [u.cn], memberOf: u.groups };
  if (u.mail) a.mail = [u.mail];
  return a;
};

let server;
let directoryUrl;
const apps = [];
let base;

before(async () => {
  server = ldapjs.createServer();
  server.bind('', (req, res, next) => {
    const dn = req.dn.toString().toLowerCase();
    if (dn === SERVICE_DN.toLowerCase() && req.credentials === SERVICE_PW) { res.end(); return next(); }
    const u = directory.find((x) => dnOf(x).toLowerCase() === dn);
    if (u && req.credentials && req.credentials === u.password) { res.end(); return next(); }
    return next(new ldapjs.InvalidCredentialsError());
  });
  server.search(PEOPLE, (req, res, next) => {
    for (const u of directory) {
      if (req.filter.matches(attrsOf(u))) res.send({ dn: dnOf(u), attributes: attrsOf(u) });
    }
    res.end();
    return next();
  });
  // Group lookups: a group matches when its members include the filter value.
  server.search(GROUPS, (req, res, next) => {
    for (const group of [STAFF_GROUP, ADMIN_GROUP]) {
      const members = directory.filter((u) => u.groups.includes(group)).map(dnOf);
      if (req.filter.matches({ member: members })) res.send({ dn: group, attributes: { cn: [group.split(',')[0].slice(3)] } });
    }
    res.end();
    return next();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  directoryUrl = `ldap://127.0.0.1:${server.address().port}`;
});

after(async () => {
  for (const app of apps) await app.stop();
  await new Promise((resolve) => server.close(resolve));
});

async function launch({ localLogin = true, url = directoryUrl } = {}) {
  const app = await start({
    port: 0,
    databaseUrl: TEST_DB,
    reset: true,
    uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-ldap-')),
    auth: {
      oidc: null,
      localLogin,
      ldap: {
        url,
        bindDn: SERVICE_DN,
        bindPassword: SERVICE_PW,
        userBase: PEOPLE,
        userFilter: '(|(mail={0})(uid={0}))',
        emailAttr: 'mail',
        nameAttr: 'cn',
        adminGroupDn: ADMIN_GROUP,
        staffGroupDn: STAFF_GROUP,
        groupBase: GROUPS,
        caFile: '',
        timeoutMs: 3000,
      },
    },
  });
  apps.push(app);
  base = `http://127.0.0.1:${app.port}`;
  return app;
}

async function post(p, body) {
  const res = await fetch(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const me = async (token) => (await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${token}` } })).json();

test('the config endpoint reports directory sign-in', async () => {
  await launch();
  const cfg = await (await fetch(`${base}/api/auth/config`)).json();
  assert.equal(cfg.ldap, true);
});

test('a staff member signs in with a username and gets the staff role from the group', async () => {
  const r = await post('/api/auth/login', { email: 'jdoe', password: 'Jordan-pass-1' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.role, 'staff');
  assert.equal(r.body.user.email, 'jdoe@city.gov');
  assert.equal((await me(r.body.token)).user.role, 'staff');
});

test('the same person can sign in with their email address', async () => {
  const r = await post('/api/auth/login', { email: 'jdoe@city.gov', password: 'Jordan-pass-1' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.role, 'staff');
});

test('an administrator group gives the admin role', async () => {
  const r = await post('/api/auth/login', { email: 'boss', password: 'Boss-pass-1' });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, 'admin');
});

test('a wrong password is refused with the same message as an unknown name', async () => {
  const wrong = await post('/api/auth/login', { email: 'jdoe', password: 'not-the-password' });
  const unknown = await post('/api/auth/login', { email: 'nobody', password: 'not-the-password' });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrong.body.error, unknown.body.error);
});

test('an empty password is refused, so an unauthenticated bind cannot sign anyone in', async () => {
  const r = await post('/api/auth/login', { email: 'jdoe', password: '' });
  assert.equal(r.status, 401);
});

test('a name that matches more than one entry is refused', async () => {
  const r = await post('/api/auth/login', { email: 'dup@city.gov', password: 'Dup-pass-1' });
  assert.equal(r.status, 401);
});

test('a filter injection attempt does not match other entries', async () => {
  const r = await post('/api/auth/login', { email: 'jdoe)(uid=*', password: 'Jordan-pass-1' });
  assert.equal(r.status, 401);
});

test('an account with no email address cannot sign in and gets a clear message', async () => {
  const r = await post('/api/auth/login', { email: 'nomail', password: 'Nomail-pass-1' });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /no email address/);
});

test('local break-glass accounts still work while directory sign-in is on', async () => {
  const r = await post('/api/auth/login', { email: 'admin@demo.city', password: 'Admin123!' });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, 'admin');
});

test('with local sign-in turned off, a directory failure is reported as a wrong name or password', async () => {
  await launch({ localLogin: false });
  const r = await post('/api/auth/login', { email: 'admin@demo.city', password: 'Admin123!' });
  assert.equal(r.status, 401);
  assert.equal(r.body.error, 'Name or password is incorrect');
  const ok = await post('/api/auth/login', { email: 'jdoe', password: 'Jordan-pass-1' });
  assert.equal(ok.status, 200);
});

test('the role follows the directory group at each sign-in', async () => {
  await launch();
  const jdoe = directory.find((u) => u.uid === 'jdoe');
  const before = jdoe.groups;
  jdoe.groups = [];
  try {
    const r = await post('/api/auth/login', { email: 'jdoe', password: 'Jordan-pass-1' });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.role, 'citizen');
  } finally {
    jdoe.groups = before;
  }
});

test('a directory outage returns a clear message, not a crash', async () => {
  await launch({ url: 'ldap://127.0.0.1:1' });
  const r = await post('/api/auth/login', { email: 'jdoe', password: 'Jordan-pass-1' });
  assert.equal(r.status, 503);
  assert.match(r.body.error, /unavailable/);
});

test('a directory account cannot take over a local account with the same email', async () => {
  await launch();
  const clash = await post('/api/auth/login', { email: 'clash', password: 'Clash-pass-1' });
  assert.equal(clash.status, 409, 'the directory must not link to a local password account');
  const local = await post('/api/auth/login', { email: 'citizen@demo.city', password: 'Citizen123!' });
  assert.equal(local.status, 200, 'the local account keeps working with its own password');
});

test('a new directory account is created on first sign-in and its email is stored in lower case', async () => {
  await launch();
  const r = await post('/api/auth/login', { email: 'resident@city.gov', password: 'Resident-pass-1' });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.email, 'resident@city.gov');
  assert.equal(r.body.user.role, 'citizen');
});
