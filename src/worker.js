'use strict';
const { runOne, drain } = require('./jobs');
const { notifyHandler, configFromEnv } = require('./notify');

// A worker takes jobs from the queue until it is stopped. Run as many as you need; they coordinate
// through the database. Use RUN_WORKER=false to keep the web process from running one.
function createWorker({ db, config = configFromEnv(), pollMs = Number(process.env.WORKER_POLL_MS) || 1000 } = {}) {
  const handlers = { notify: notifyHandler(config) };
  let running = false;
  let loop = null;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function runLoop() {
    while (running) {
      let didWork = false;
      try {
        didWork = await runOne(db, handlers);
      } catch (err) {
        console.error('Worker error:', err.message);
      }
      if (!didWork) await sleep(pollMs);
    }
  }

  return {
    // Process everything that is ready now. Used by tests and one-off runs.
    drain: () => drain(db, handlers),
    start() {
      if (running) return;
      running = true;
      loop = runLoop();
    },
    // Finishes the job in progress, then stops.
    async stop() {
      running = false;
      if (loop) await loop;
      loop = null;
    },
  };
}

module.exports = { createWorker };
