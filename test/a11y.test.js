'use strict';
// Automated accessibility checks (WCAG 2.1 A and AA) with axe-core, run in headless Chrome against every screen.
// Automated checks find only part of what WCAG asks for; keyboard and screen-reader testing is still needed.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';
const CHROME_CANDIDATES = [
  process.env.CC3_BROWSER,
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);
const chromePath = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

let stopServer;
let base;
let browser;
let chromium;

async function tokenFor(email, password) {
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return (await r.json()).token;
}

// Serious and critical violations fail the test; minor ones are reported for follow-up.
async function audit(page, label) {
  // Let the screen finish rendering before checking it.
  await page.waitForSelector('#app h1', { timeout: 10000 });
  await page.waitForLoadState('networkidle');
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const result = await page.evaluate(async (tags) => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: tags } });
    return r.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
    }));
  }, WCAG_TAGS);
  const blocking = result.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  assert.deepEqual(blocking, [], `${label}: serious or critical accessibility violations`);
  return result;
}

async function openAs(context, hash, token) {
  const page = await context.newPage();
  await page.goto(`${base}/`);
  if (token) {
    // The app reads its token when it loads, so store it and reload before moving to the screen.
    await page.evaluate((t) => localStorage.setItem('cc3.token', t), token);
    await page.reload();
  }
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForSelector('#app h1', { timeout: 10000 });
  await page.waitForLoadState('networkidle');
  return page;
}

before(async () => {
  if (!chromePath) return;
  ({ chromium } = require('playwright-core'));
  const started = await start({
    port: 0,
    databaseUrl: TEST_DB,
    reset: true,
    uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-a11y-test-')),
  });
  stopServer = started.stop;
  base = `http://127.0.0.1:${started.port}`;
  browser = await chromium.launch({ executablePath: chromePath, args: ['--no-sandbox'] });
});

after(async () => {
  if (browser) await browser.close();
  if (stopServer) await stopServer();
});

const skip = chromePath ? false : 'no Chrome found (set CC3_BROWSER to run accessibility checks)';

test('sign-in and registration screens have no serious accessibility violations', { skip }, async () => {
  const context = await browser.newContext();
  try {
    const page = await openAs(context, '#/login');
    await audit(page, 'sign-in');
    const reg = await openAs(context, '#/register');
    await audit(reg, 'registration');
  } finally {
    await context.close();
  }
});

test('resident screens have no serious accessibility violations', { skip }, async () => {
  const token = await tokenFor('citizen@demo.city', 'Citizen123!');
  const context = await browser.newContext();
  try {
    await audit(await openAs(context, '#/tickets', token), 'resident request list');
    await audit(await openAs(context, '#/new', token), 'new request form');
    await audit(await openAs(context, '#/settings', token), 'notification settings');
  } finally {
    await context.close();
  }
});

test('a request page and the public status page have no serious accessibility violations', { skip }, async () => {
  const token = await tokenFor('citizen@demo.city', 'Citizen123!');
  const context = await browser.newContext();
  try {
    const list = await (await fetch(`${base}/api/tickets`, { headers: { Authorization: `Bearer ${token}` } })).json();
    const detail = await (await fetch(`${base}/api/tickets/${list.tickets[0].id}`, { headers: { Authorization: `Bearer ${token}` } })).json();
    await audit(await openAs(context, `#/tickets/${list.tickets[0].id}`, token), 'request page');
    await audit(await openAs(context, `#/status/${detail.ticket.publicToken}`), 'public status page');
  } finally {
    await context.close();
  }
});

test('staff and administrator screens have no serious accessibility violations', { skip }, async () => {
  const staff = await tokenFor('staff@demo.city', 'Staff123!');
  const admin = await tokenFor('admin@demo.city', 'Admin123!');
  const context = await browser.newContext();
  try {
    await audit(await openAs(context, '#/tickets', staff), 'work queue');
    await audit(await openAs(context, '#/dashboard', staff), 'dashboard');
    await audit(await openAs(context, '#/users', admin), 'users');
    await audit(await openAs(context, '#/categories', admin), 'categories');
    await audit(await openAs(context, '#/audit', admin), 'audit log');
  } finally {
    await context.close();
  }
});
