'use strict';
const crypto = require('node:crypto');
const { hashPassword } = require('./auth');
const { STATUS_LABELS } = require('./constants');
const { makeNumber, logEvent } = require('./db');
const { DEPARTMENTS, CATEGORIES, USERS, SAMPLE_TICKETS } = require('./seed-data');

const DAY = 24 * 60 * 60 * 1000;

// Loads the fictional demo data, but only into an empty database.
async function seedIfEmpty(db) {
  const now = Date.now();
  // The lock makes sure only one instance seeds, even when several start at the same moment.
  return db.tx(async (t) => {
    await t.get('SELECT pg_advisory_xact_lock(428118)');
    const { n } = await t.get('SELECT COUNT(*)::int AS n FROM departments');
    if (n > 0) return false;

    const deptIds = {};
    for (const name of DEPARTMENTS) {
      deptIds[name] = (await t.get('INSERT INTO departments (name) VALUES (?) RETURNING id', [name])).id;
    }

    const catIds = {};
    for (const [name, dept, slaHours] of CATEGORIES) {
      catIds[name] = (await t.get('INSERT INTO categories (name, department_id, sla_hours) VALUES (?, ?, ?) RETURNING id',
        [name, deptIds[dept], slaHours])).id;
    }

    const userIds = {};
    for (const u of USERS) {
      userIds[u.key] = (await t.get(
        'INSERT INTO users (email, name, password_hash, role, department_id, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
        [u.email, u.name, hashPassword(u.password), u.role, u.department ? deptIds[u.department] : null, new Date(now).toISOString()],
      )).id;
    }

    for (const [i, [title, catName, status, priority, daysAgo, submitterKey, assigneeKey, location]] of SAMPLE_TICKETS.entries()) {
      const createdMs = now - daysAgo * DAY - i * 3600000;
      const createdAt = new Date(createdMs).toISOString();
      const closing = status === 'closed' || status === 'rejected';
      const updatedAt = status === 'new' ? createdAt : new Date(Math.min(now, createdMs + 2 * DAY)).toISOString();
      const resolvedAt = closing ? new Date(Math.min(now, createdMs + 3 * DAY)).toISOString() : null;
      const categoryId = catIds[catName];
      const { d: deptId, sla: slaHours } = await t.get(
        'SELECT department_id AS d, sla_hours AS sla FROM categories WHERE id = ?', [categoryId]);
      const dueAt = slaHours ? new Date(createdMs + slaHours * 3600000).toISOString() : null;
      const submittedBy = userIds[submitterKey];
      const assignedTo = assigneeKey ? userIds[assigneeKey] : null;

      const { id } = await t.get(
        `INSERT INTO tickets (title, description, location, category_id, department_id, status, priority,
                              submitted_by, assigned_to, created_at, updated_at, resolved_at, due_at, public_token, short_code)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        [title, `${title}. Reported by a resident; please inspect and advise on next steps.`, location, categoryId,
          deptId, status, priority, submittedBy, assignedTo, createdAt, updatedAt, resolvedAt, dueAt,
          crypto.randomBytes(16).toString('hex'), crypto.randomBytes(6).toString('hex')],
      );
      await t.run('UPDATE tickets SET number = ? WHERE id = ?', [makeNumber(createdAt, id), id]);

      await logEvent(t, id, submittedBy, 'Request submitted', createdAt);
      if (status !== 'new') {
        await logEvent(t, id, assignedTo ?? userIds.staff, `Status changed from New to ${STATUS_LABELS[status]}`,
          new Date(createdMs + DAY).toISOString());
      }
      if (status === 'in_progress' || status === 'waiting_citizen') {
        const text = status === 'waiting_citizen'
          ? 'Could you confirm the exact location and send a photo if you can?'
          : 'A crew has been assigned. We will post an update once work is scheduled.';
        await t.run('INSERT INTO comments (ticket_id, author_id, body, internal, created_at) VALUES (?, ?, ?, FALSE, ?)',
          [id, userIds.staff, text, new Date(createdMs + DAY).toISOString()]);
      }
    }
    return true;
  });
}

module.exports = { seedIfEmpty };
