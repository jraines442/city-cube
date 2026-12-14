'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start } = require('../server');
const { enqueue } = require('../src/jobs');
const { createWorker } = require('../src/worker');
const { configFromEnv } = require('../src/notify');

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';

// A fake SMS gateway that speaks the Twilio message API. It runs on loopback, like an internal gateway would.
let gateway;
let gatewayBase;
let gatewayMode = 'ok'; // 'ok' | 'fail'
let gatewayPosts = [];
let stopApp;
let db;
let citizenId;

before(async () => {
  gateway = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      gatewayPosts.push({
        path: req.url,
        auth: req.headers.authorization,
        form: Object.fromEntries(new URLSearchParams(body)),
      });
      if (gatewayMode === 'fail') {
        res.writeHead(503);
        return res.end('gateway unavailable');
      }
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end('{"sid":"SM-test"}');
    });
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  gatewayBase = `http://127.0.0.1:${gateway.address().port}/2010-04-01`;

  const started = await start({
    port: 0,
    databaseUrl: TEST_DB,
    reset: true,
    uploadDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cc3-sms-')),
    runWorker: false,
    notifyConfig: {
      email: { provider: 'outbox', webhookUrl: '', from: 'test' },
      sms: {
        provider: 'twilio',
        apiBaseUrl: gatewayBase,
        twilioSid: 'AC123',
        twilioToken: 'secret-token',
        from: '+15035550100',
      },
    },
  });
  stopApp = started.stop;
  db = started.db;
  citizenId = (await db.get("SELECT id FROM users WHERE email = 'citizen@demo.city'")).id;
  await db.run("UPDATE users SET phone = '+15035551234', notify_sms = TRUE, notify_email = FALSE WHERE id = ?", [citizenId]);
});

after(async () => {
  await stopApp();
  gateway.close();
});

test('text messages go to the configured gateway, with the Twilio-style request', async () => {
  gatewayPosts = [];
  gatewayMode = 'ok';
  await enqueue(db, 'notify', { userId: citizenId, ticketId: null, subject: '', body: 'x', smsText: 'Your request is in progress.' });
  await createWorker({ db, config: (await startConfigFor()) }).drain();

  assert.equal(gatewayPosts.length, 1);
  const post = gatewayPosts[0];
  assert.equal(post.path, '/2010-04-01/Accounts/AC123/Messages.json');
  assert.equal(post.auth, `Basic ${Buffer.from('AC123:secret-token').toString('base64')}`);
  assert.equal(post.form.To, '+15035551234');
  assert.equal(post.form.From, '+15035550100');
  assert.equal(post.form.Body, 'Your request is in progress.');
  const row = await db.get("SELECT status FROM notifications WHERE user_id = ? AND channel = 'sms' ORDER BY id DESC LIMIT 1", [citizenId]);
  assert.equal(row.status, 'sent');
});

test('a gateway failure is recorded and the job is retried, not lost', async () => {
  gatewayPosts = [];
  gatewayMode = 'fail';
  const jobId = await enqueue(db, 'notify', { userId: citizenId, ticketId: null, subject: '', body: 'x', smsText: 'Second message.' });
  await createWorker({ db, config: (await startConfigFor()) }).drain();
  const job = await db.get('SELECT status, last_error AS "lastError" FROM jobs WHERE id = ?', [jobId]);
  assert.notEqual(job.status, 'done');
  assert.match(job.lastError, /Twilio returned 503/);
  gatewayMode = 'ok';
});

test('the default SMS address is Twilio, and a configured base URL replaces it', () => {
  assert.equal(configFromEnv({}).sms.apiBaseUrl, 'https://api.twilio.com/2010-04-01');
  assert.equal(
    configFromEnv({ CC3_SMS_API_BASE_URL: 'https://sms.city.internal/api/' }).sms.apiBaseUrl,
    'https://sms.city.internal/api',
  );
});

// The worker needs the same SMS settings the app was started with.
async function startConfigFor() {
  return {
    email: { provider: 'outbox', webhookUrl: '', from: 'test' },
    sms: { provider: 'twilio', apiBaseUrl: gatewayBase, twilioSid: 'AC123', twilioToken: 'secret-token', from: '+15035550100' },
  };
}
