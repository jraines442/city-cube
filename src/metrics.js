'use strict';
// Counters for Prometheus. Each instance reports its own requests; queue depth comes from the database.
const counts = new Map();
let durationSum = 0;
let durationCount = 0;

function observe(method, status, ms) {
  const key = `${method}\u0000${status}`;
  counts.set(key, (counts.get(key) || 0) + 1);
  durationSum += ms / 1000;
  durationCount += 1;
}

async function render(db, replicaDb = null) {
  const lines = [];
  lines.push('# TYPE cc3_http_requests_total counter');
  for (const [key, n] of counts) {
    const [method, status] = key.split('\u0000');
    lines.push(`cc3_http_requests_total{method="${method}",status="${status}"} ${n}`);
  }
  lines.push('# TYPE cc3_http_request_duration_seconds summary');
  lines.push(`cc3_http_request_duration_seconds_sum ${durationSum.toFixed(6)}`);
  lines.push(`cc3_http_request_duration_seconds_count ${durationCount}`);

  lines.push('# TYPE cc3_jobs gauge');
  for (const row of await db.all('SELECT status, COUNT(*)::int AS n FROM jobs GROUP BY status ORDER BY status')) {
    lines.push(`cc3_jobs{status="${row.status}"} ${row.n}`);
  }
  if (replicaDb) {
    try {
      const { lag } = await replicaDb.get("SELECT COALESCE(EXTRACT(EPOCH FROM now() - pg_last_xact_replay_timestamp()), 0)::float8 AS lag");
      lines.push('# TYPE cc3_replica_lag_seconds gauge');
      lines.push(`cc3_replica_lag_seconds ${lag.toFixed(3)}`);
    } catch {
      lines.push('# replica unreachable: lag not measured');
    }
  }
  return `${lines.join('\n')}\n`;
}

module.exports = { observe, render };
