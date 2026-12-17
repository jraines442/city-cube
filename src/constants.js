'use strict';

const STATUSES = ['new', 'open', 'in_progress', 'waiting_citizen', 'closed', 'rejected'];

const STATUS_LABELS = {
  new: 'New',
  open: 'Open',
  in_progress: 'In progress',
  waiting_citizen: 'Waiting on citizen',
  closed: 'Closed',
  rejected: 'Rejected',
};

const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const ROLES = ['citizen', 'staff', 'admin'];

// SQL fragment for "still being worked" requests (used by the queue filter).
const ACTIVE_SQL = "t.status NOT IN ('closed','rejected')";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

module.exports = { STATUSES, STATUS_LABELS, PRIORITIES, ROLES, ACTIVE_SQL, EMAIL_RE };
