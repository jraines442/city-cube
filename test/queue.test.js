'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { start } = require('../server');
const { enqueue } = require('../src/jobs');
const { createWorker } = require('../src/worker');

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://cc3:cc3pass@127.0.0.1:5432/cc3_test';

// A fake email relay. Tests control whether it accepts or fails each request.
let relay;
let relayUrl;
let relayMode = 'ok'; // 'ok' | 'fail'
let relayPosts = [];
let stopApp;
let db;
let citizenId;

before(async () => {
  relay = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      relayPosts.push(JSON.parse(body));
      if (relayMode === 'fail') {
        res.writeHead(500);
        return res.end('relay unavailable');
      }
      res.writeHead(200);
      res.end('ok');
    });
  });
  await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
  relayUrl = `http://127.0.0.1:${relay.address().port}/send`;

  const started = await start({
    port: 0,
    databaseUrl: TEST_DB,
    reset: true,
    uploadDir: require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'cc3-queue-')),
    runWorker: false,
    notifyConfig: {
      email: { provider: 'webhook', webhookUrl: relayUrl, from: 'test' },
      sms: { provider: 'outbox', twilioSid: '', twilioToken: '', from: '' },
    },
  });
  stopApp = started.stop;
  db = started.db;
  citizenId = (await db.get("SELECT id FROM users WHERE email = 'citizen@demo.city'")).id;
});

after(async () => {
  await stopApp();
  relay.close();
});

const message = (text) => ({ userId: citizenId, ticketId: null, subject: `Test ${text}`, body: text, smsText: 'x' });
const jobRow = (id) => db.get('SELECT status, attempts, run_after AS "runAfter", last_error AS "lastError" FROM jobs WHERE id = ?', [id]);
const sentEmails = () => db.get(
  "SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = ? AND channel = 'email' AND status = 'sent'",
  [citizenId],
);

test('a queued job does not send anything until a worker runs it', async () => {
  relayPosts = [];
  const jobId = await enqueue(db, 'notify', message('deferred'));
  assert.equal((await jobRow(jobId)).status, 'pending');
  assert.equal(relayPosts.length, 0);

  const worker = createWorker({ db, config: { email: { provider: 'webhook', webhookUrl: relayUrl }, sms: { provider: 'outbox' } } });
  await worker.drain();
  assert.equal((await jobRow(jobId)).status, 'done');
  assert.equal(relayPosts.length, 1);
  assert.equal(relayPosts[0].subject, 'Test deferred');
});

test('a failed send is retried, and the message is not duplicated', async () => {
  relayPosts = [];
  relayMode = 'fail';
  const jobId = await enqueue(db, 'notify', message('retry me'));
  const config = { email: { provider: 'webhook', webhookUrl: relayUrl }, sms: { provider: 'outbox' } };
  const worker = createWorker({ db, config });

  await worker.drain();
  const failed = await jobRow(jobId);
  assert.equal(failed.status, 'pending', 'a failed attempt goes back to pending with a delay');
  assert.equal(failed.attempts, 1);
  assert.match(failed.lastError, /returned 500/);

  // Skip the retry delay for the test.
  await db.run('UPDATE jobs SET run_after = now() WHERE id = ?', [jobId]);
  relayMode = 'ok';
  await worker.drain();
  assert.equal((await jobRow(jobId)).status, 'done');

  const rows = await db.all("SELECT status FROM notifications WHERE job_id = ? AND channel = 'email'", [jobId]);
  assert.equal(rows.length, 1, 'one notification row per job and channel');
  assert.equal(rows[0].status, 'sent');
  assert.equal(relayPosts.filter((p) => p.subject === 'Test retry me').length, 2, 'the relay saw the failed try and the successful one');
});

test('a job gives up after its maximum number of attempts', async () => {
  relayMode = 'fail';
  const jobId = await enqueue(db, 'notify', message('give up'));
  await db.run('UPDATE jobs SET max_attempts = 2 WHERE id = ?', [jobId]);
  const worker = createWorker({ db, config: { email: { provider: 'webhook', webhookUrl: relayUrl }, sms: { provider: 'outbox' } } });

  await worker.drain();
  await db.run('UPDATE jobs SET run_after = now() WHERE id = ?', [jobId]);
  await worker.drain();
  const row = await jobRow(jobId);
  assert.equal(row.status, 'failed');
  assert.equal(row.attempts, 2);
  relayMode = 'ok';
});

test('a job whose worker died is picked up again after its lease expires', async () => {
  relayPosts = [];
  const jobId = await enqueue(db, 'notify', message('abandoned'));
  // Simulate a worker that claimed the job and then crashed: running, with an expired lease.
  await db.run("UPDATE jobs SET status = 'running', attempts = 1, locked_until = now() - interval '1 minute' WHERE id = ?", [jobId]);

  const worker = createWorker({ db, config: { email: { provider: 'webhook', webhookUrl: relayUrl }, sms: { provider: 'outbox' } } });
  await worker.drain();
  assert.equal((await jobRow(jobId)).status, 'done');
  assert.equal(relayPosts.filter((p) => p.subject === 'Test abandoned').length, 1);
});

test('two workers running at once never send the same message twice', async () => {
  relayPosts = [];
  const before = await sentEmails();
  const count = 30;
  for (let i = 0; i < count; i += 1) {
    await enqueue(db, 'notify', message(`parallel ${i}`));
  }
  const config = { email: { provider: 'webhook', webhookUrl: relayUrl }, sms: { provider: 'outbox' } };
  const workers = [createWorker({ db, config }), createWorker({ db, config })];
  await Promise.all(workers.map((w) => w.drain()));

  const parallelPosts = relayPosts.filter((p) => p.subject.startsWith('Test parallel'));
  assert.equal(parallelPosts.length, count, 'each message is sent exactly once');
  assert.equal(new Set(parallelPosts.map((p) => p.subject)).size, count, 'no message was sent twice');
  assert.equal((await sentEmails()).n - before.n, count);
  assert.equal((await db.get("SELECT COUNT(*)::int AS n FROM jobs WHERE status IN ('pending', 'running') AND kind = 'notify'")).n, 0);
});
