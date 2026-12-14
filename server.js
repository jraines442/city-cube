#!/usr/bin/env node
'use strict';
const http = require('node:http');
const { createDb, migrate, resetSchema } = require('./src/db');
const { seedIfEmpty } = require('./src/seed');
const { createHandler } = require('./src/app');
const { createNotifier, configFromEnv } = require('./src/notify');
const { createWorker } = require('./src/worker');
const { createStorage } = require('./src/storage');
const { configFromEnv: oidcConfigFromEnv } = require('./src/oidc');
const { configFromEnv: ldapConfigFromEnv } = require('./src/ldap');

const NEED_DB = 'Set DATABASE_URL to a PostgreSQL connection string, for example postgres://cc3:password@localhost:5432/cc3';

async function start({
  port = Number(process.env.PORT) || 3000,
  host = process.env.HOST || '127.0.0.1',
  databaseUrl = process.env.DATABASE_URL,
  storage: storageOption, // an object from createStorage(); defaults to the STORAGE_BACKEND setting
  uploadDir, // tests: shorthand for a local folder
  notifyConfig = configFromEnv(),
  auth = { oidc: oidcConfigFromEnv(), ldap: ldapConfigFromEnv(), localLogin: process.env.LOCAL_LOGIN !== 'false' },
  replicaUrl = process.env.DATABASE_REPLICA_URL, // optional read-only replica for reports
  runWorker = false, // run the background worker in this process (the default for `npm start`)
  reset = false, // tests only: wipe the schema first
} = {}) {
  if (!databaseUrl) throw new Error(NEED_DB);
  const db = createDb(databaseUrl);
  try {
    if (reset) await resetSchema(db);
    await migrate(db);
    await seedIfEmpty(db);
  } catch (err) {
    await db.close();
    throw err;
  }

  const storage = storageOption || (uploadDir ? createStorage({ kind: 'local', dir: uploadDir }) : createStorage());
  const reportDb = replicaUrl ? createDb(replicaUrl, { readOnly: true }) : null;
  const notifier = createNotifier(db);
  const worker = createWorker({ db, config: notifyConfig });
  const server = http.createServer(createHandler(db, { notifier, storage, auth, reportDb }));
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
  } catch (err) {
    await db.close();
    if (reportDb) await reportDb.close();
    throw err;
  }

  if (runWorker) worker.start();

  const stop = async () => {
    await worker.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await db.close();
    if (reportDb) await reportDb.close();
  };
  return { server, db, port: server.address().port, storage, worker, stop };
}

if (require.main === module) {
  start({ runWorker: process.env.RUN_WORKER !== 'false' })
    .then(({ port, stop }) => {
      console.log(`CC3 is running at http://localhost:${port}`);
      console.log('Press Ctrl+C to stop.');
      // Finish the request in progress, then close the database, on Ctrl+C or a container stop.
      const shutdown = async () => {
        await stop();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`Port ${process.env.PORT || 3000} is already in use. Close the other program or set PORT to a different number.`);
      } else if (err.code === 'ECONNREFUSED' || err.code === '28P01' || err.code === '3D000') {
        console.error(`Could not connect to PostgreSQL. Check DATABASE_URL and that the database is running. (${err.message})`);
      } else {
        console.error(err.message);
      }
      process.exit(1);
    });
}

module.exports = { start };
