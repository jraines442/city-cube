'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');

const LOCALE_DIR = path.join(__dirname, '..', 'public', 'locales');
const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';
const CHROME_CANDIDATES = [process.env.CC3_BROWSER, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
const chromePath = CHROME_CANDIDATES.find((p) => fs.existsSync(p));

const load = (code) => JSON.parse(fs.readFileSync(path.join(LOCALE_DIR, `${code}.json`), 'utf8'));
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

let stopServer;
let base;

before(async () => {
  const started = await start({
    port: 0,
    databaseUrl: TEST_DB,
    reset: true,
    uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-i18n-test-')),
  });
  stopServer = started.stop;
  base = `http://127.0.0.1:${started.port}`;
});

after(async () => {
  await stopServer();
});

test('English and Spanish have the same sentences, each with the same placeholders', () => {
  const en = load('en');
  const es = load('es');
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort(), 'same keys in both languages');
  for (const key of Object.keys(en)) {
    assert.ok(en[key].trim(), `${key} is empty in English`);
    assert.ok(es[key].trim(), `${key} is empty in Spanish`);
    assert.deepEqual(placeholders(es[key]), placeholders(en[key]), `${key} placeholders match`);
  }
});

test('translation files are served as JSON', async () => {
  const res = await fetch(`${base}/locales/es.json`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.equal((await res.json())['login.title'], 'Iniciar sesión');
});

test('the sign-in screen switches between English and Spanish', { skip: chromePath ? false : 'no Chrome found' }, async () => {
  const { chromium } = require('playwright-core');
  const browser = await chromium.launch({ executablePath: chromePath, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
    await page.goto(`${base}/#/login`);
    await page.locator('#app h1').first().waitFor({ timeout: 10000 });
    assert.equal(await page.locator('#app h1').first().innerText(), 'Sign in');

    await page.locator('footer select').selectOption('es');
    await page.locator('#app h1', { hasText: 'Iniciar sesión' }).waitFor({ timeout: 10000 });
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'es');

    // The choice is remembered for the next visit.
    await page.goto(`${base}/#/login`);
    await page.locator('#app h1', { hasText: 'Iniciar sesión' }).waitFor({ timeout: 10000 });
  } finally {
    await browser.close();
  }
});
