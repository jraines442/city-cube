'use strict';

// A small job queue in PostgreSQL. Workers claim jobs with FOR UPDATE SKIP LOCKED, so two workers
// never take the same job. A claimed job holds a lease; if its worker dies, the lease expires and
// another worker takes the job. Failed jobs are retried with growing delays.

const LEASE_SECONDS = 120;
const MAX_BACKOFF_SECONDS = 3600;

async function enqueue(db, kind, payload) {
  const row = await db.get('INSERT INTO jobs (kind, payload) VALUES (?, ?) RETURNING id', [kind, JSON.stringify(payload)]);
  return row.id;
}

async function claim(db) {
  return db.tx(async (t) => {
    const job = await t.get(
      `SELECT id, kind, payload, attempts, max_attempts AS "maxAttempts"
       FROM jobs
       WHERE (status = 'pending' AND run_after <= now())
          OR (status = 'running' AND locked_until < now())
       ORDER BY run_after, id
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
    );
    if (!job) return null;
    await t.run(
      `UPDATE jobs SET status = 'running', attempts = attempts + 1,
                       locked_until = now() + make_interval(secs => ?)
       WHERE id = ?`,
      [LEASE_SECONDS, job.id],
    );
    return { ...job, attempts: job.attempts + 1 };
  });
}

async function complete(db, id) {
  await db.run("UPDATE jobs SET status = 'done', finished_at = now(), locked_until = NULL WHERE id = ?", [id]);
}

async function fail(db, job, err) {
  const finalFailure = job.attempts >= job.maxAttempts;
  const delay = Math.min(MAX_BACKOFF_SECONDS, 5 * 2 ** job.attempts);
  await db.run(
    `UPDATE jobs SET status = ?, last_error = ?, locked_until = NULL,
                     run_after = ?, finished_at = CASE WHEN ? THEN now() ELSE NULL END
     WHERE id = ?`,
    [finalFailure ? 'failed' : 'pending', String(err.message).slice(0, 500),
      new Date(Date.now() + delay * 1000).toISOString(), finalFailure, job.id],
  );
}

// Claims and runs one job. Returns false when there is nothing to do.
async function runOne(db, handlers) {
  const job = await claim(db);
  if (!job) return false;
  const handler = handlers[job.kind];
  try {
    if (!handler) throw new Error(`No handler for job kind "${job.kind}"`);
    await handler(db, job);
    await complete(db, job.id);
  } catch (err) {
    await fail(db, job, err);
  }
  return true;
}

async function drain(db, handlers, limit = 10000) {
  let count = 0;
  while (count < limit && await runOne(db, handlers)) count += 1;
  return count;
}

module.exports = { enqueue, claim, complete, fail, runOne, drain };
