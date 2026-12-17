#!/usr/bin/env node
'use strict';
// Runs the background worker on its own (for example, in its own container).
// Usage: DATABASE_URL=... node worker.js
const { createDb, migrate } = require('./src/db');
const { createWorker } = require('./src/worker');
const { configFromEnv } = require('./src/notify');

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('Set DATABASE_URL to a PostgreSQL connection string.');
  process.exit(1);
}

(async () => {
  const db = createDb(databaseUrl);
  await migrate(db);
  const worker = createWorker({ db, config: configFromEnv() });
  worker.start();
  console.log('CC3 worker is running. Press Ctrl+C to stop.');

  const shutdown = async () => {
    console.log('Stopping after the current job...');
    await worker.stop();
    await db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
