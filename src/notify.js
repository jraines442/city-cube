'use strict';

// Email and text notifications.
//
// The app never sends messages itself. It queues a "notify" job in the same transaction as the
// change (see jobs.js). A worker (worker.js) runs the job:
//   - The person's current preferences are read at send time.
//   - Each channel is recorded in `notifications` with a unique (job, channel) key, so a retried
//     job never sends the same message twice.
//   - Provider "outbox" (default): the message is recorded only. Nothing leaves the computer.
//   - Provider "webhook" (email) or "twilio" (text): the message is sent, then marked "sent".
// Messages never include the text of internal notes. They point the person back to CC3.

const { enqueue } = require('./jobs');
const { nowIso } = require('./db');

function configFromEnv(env = process.env) {
  return {
    email: {
      provider: env.CC3_EMAIL_PROVIDER || 'outbox', // 'outbox' or 'webhook'
      webhookUrl: env.CC3_EMAIL_WEBHOOK_URL || '',
      from: env.CC3_EMAIL_FROM || 'CC3 City Services <no-reply@example.test>',
    },
    sms: {
      provider: env.CC3_SMS_PROVIDER || 'outbox', // 'outbox' or 'twilio'
      // Where the SMS API lives. Leave empty for Twilio's public API; set it to an internal gateway for air-gapped sites.
      apiBaseUrl: (env.CC3_SMS_API_BASE_URL || 'https://api.twilio.com/2010-04-01').replace(/\/+$/, ''),
      twilioSid: env.CC3_TWILIO_SID || '',
      twilioToken: env.CC3_TWILIO_TOKEN || '',
      from: env.CC3_TWILIO_FROM || '',
    },
  };
}

async function sendEmail(cfg, msg) {
  if (!cfg.webhookUrl) throw new Error('CC3_EMAIL_WEBHOOK_URL is not set');
  const res = await fetch(cfg.webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: cfg.from, to: msg.recipient, subject: msg.subject, text: msg.body }),
  });
  if (!res.ok) throw new Error(`Email webhook returned ${res.status}`);
}

async function sendSms(cfg, msg) {
  if (!cfg.twilioSid || !cfg.twilioToken || !cfg.from) throw new Error('Twilio settings are incomplete');
  const base = cfg.apiBaseUrl || 'https://api.twilio.com/2010-04-01';
  const res = await fetch(
    `${base}/Accounts/${encodeURIComponent(cfg.twilioSid)}/Messages.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${cfg.twilioSid}:${cfg.twilioToken}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: msg.recipient, From: cfg.from, Body: msg.body }),
    },
  );
  if (!res.ok) throw new Error(`Twilio returned ${res.status}`);
}

// Records one channel of one job, then sends it unless it was already sent.
async function deliverChannel(db, config, jobId, payload, msg) {
  const provider = msg.channel === 'email' ? config.email.provider : config.sms.provider;
  const row = await db.get(
    `INSERT INTO notifications (user_id, ticket_id, channel, recipient, subject, body, status, created_at, job_id)
     VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)
     ON CONFLICT (job_id, channel) DO UPDATE SET job_id = EXCLUDED.job_id
     RETURNING id, status`,
    [payload.userId, payload.ticketId, msg.channel, msg.recipient, msg.subject, msg.body, nowIso(), jobId],
  );
  if (row.status === 'sent' || row.status === 'logged') return;

  if (provider === 'outbox') {
    await db.run("UPDATE notifications SET status = 'logged', sent_at = ? WHERE id = ?", [nowIso(), row.id]);
    return;
  }
  try {
    if (msg.channel === 'email') await sendEmail(config.email, msg);
    else await sendSms(config.sms, msg);
    await db.run("UPDATE notifications SET status = 'sent', sent_at = ?, error = NULL WHERE id = ?", [nowIso(), row.id]);
  } catch (err) {
    await db.run("UPDATE notifications SET status = 'failed', error = ? WHERE id = ?",
      [String(err.message).slice(0, 300), row.id]);
    throw err; // the job is retried; channels that already succeeded are skipped
  }
}

// The handler the worker runs for "notify" jobs.
function notifyHandler(config) {
  return async (db, job) => {
    const p = job.payload;
    const user = await db.get(
      'SELECT email, phone, notify_email AS "notifyEmail", notify_sms AS "notifySms" FROM users WHERE id = ?',
      [p.userId],
    );
    if (!user) return;
    const messages = [];
    if (user.notifyEmail) {
      messages.push({ channel: 'email', recipient: user.email, subject: p.subject, body: p.body });
    }
    if (user.notifySms && user.phone) {
      messages.push({ channel: 'sms', recipient: user.phone, subject: '', body: p.smsText });
    }
    let firstError = null;
    for (const msg of messages) {
      try {
        await deliverChannel(db, config, job.id, p, msg);
      } catch (err) {
        firstError = firstError || err;
      }
    }
    if (firstError) throw firstError;
  };
}

// Used by the API. Pass a transaction handle as `tx` so the job commits with the change it reports.
function createNotifier(db) {
  return {
    async notify(payload, tx = db) {
      return enqueue(tx, 'notify', payload);
    },
  };
}

module.exports = { createNotifier, notifyHandler, configFromEnv };
