'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { log } = require('./logger');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');
const MIGRATION_LOCK_ID = 428117; // any constant; all instances use the same lock

const nowIso = () => new Date().toISOString();

// Human-friendly reference such as SR-2026-00042, built from the year and row id.
const makeNumber = (createdAt, id) => `SR-${createdAt.slice(0, 4)}-${String(id).padStart(5, '0')}`;

// Queries are written with ? placeholders; convert them to PostgreSQL's $1, $2, ...
function toPg(sql) {
  let n = 0;
  return sql.replace(/\?/g, () => `$${++n}`);
}

// Wraps a pool or a single client with the same small interface.
function wrap(runner) {
  return {
    async all(sql, args = []) {
      return (await runner.query(toPg(sql), args)).rows;
    },
    async get(sql, args = []) {
      return (await runner.query(toPg(sql), args)).rows[0];
    },
    async run(sql, args = []) {
      return runner.query(toPg(sql), args);
    },
  };
}

// readOnly sessions refuse writes, so a reporting connection cannot change data by mistake.
function createDb(connectionString, { max = Number(process.env.DB_POOL_MAX) || 10, readOnly = false } = {}) {
  const options = readOnly ? { options: '-c default_transaction_read_only=on' } : {};
  const pool = new Pool({ connectionString, max, ...options });
  pool.on('error', (err) => log('error', 'PostgreSQL connection error', { message: err.message }));
  const handle = {
    pool,
    ...wrap(pool),
    // Runs fn inside a transaction. fn receives a handle bound to that transaction.
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
  return handle;
}

// Applies every migration file that has not run yet, in name order.
// An advisory lock makes sure two instances starting together do not run the same migration.
async function migrate(db) {
  const client = await db.pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    const applied = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    const ran = [];
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        ran.push(file);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${err.message}`);
      }
    }
    return ran;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => {});
    client.release();
  }
}

// Used by tests: wipes the schema so each run starts from empty tables.
async function resetSchema(db) {
  await db.run('DROP SCHEMA IF EXISTS public CASCADE');
  await db.run('CREATE SCHEMA public');
}

async function logEvent(db, ticketId, actorId, message, at = nowIso()) {
  await db.run('INSERT INTO events (ticket_id, actor_id, message, created_at) VALUES (?, ?, ?, ?)',
    [ticketId, actorId, message, at]);
}

module.exports = { createDb, migrate, resetSchema, logEvent, nowIso, makeNumber, toPg };
