'use strict';
// One JSON object per line on stdout, so log collectors (Loki, CloudWatch, Azure Monitor) can parse it.
// Never log passwords, tokens, emails or message bodies.
const RANK = { debug: 10, info: 20, warn: 30, error: 40 };
const LEVEL = RANK[process.env.LOG_LEVEL] ? process.env.LOG_LEVEL : 'info';
let sink = (line) => process.stdout.write(`${line}\n`);

function log(level, msg, fields = {}) {
  if (RANK[level] < RANK[LEVEL]) return;
  sink(JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields }));
}

module.exports = {
  log,
  setSink: (fn) => { sink = fn; }, // tests capture output this way
};
