'use strict';
// Fixed-window limits stored in PostgreSQL, so the limit holds across all instances.
// Good for sign-in protection. For high traffic, put limits at the gateway instead.

function createRateLimiter(db) {
  return {
    // Returns true if the request is within the limit, false if it should be refused.
    async allow(key, limit, windowSeconds) {
      const windowMs = windowSeconds * 1000;
      const start = new Date(Math.floor(Date.now() / windowMs) * windowMs).toISOString();
      const row = await db.get(
        `INSERT INTO rate_limits (key, window_start, hits) VALUES (?, ?, 1)
         ON CONFLICT (key, window_start) DO UPDATE SET hits = rate_limits.hits + 1
         RETURNING hits`,
        [key, start],
      );
      if (Math.random() < 0.01) {
        await db.run("DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'");
      }
      return row.hits <= limit;
    },
  };
}

module.exports = { createRateLimiter };
