'use strict';
const fs = require('node:fs');
const { Client, InvalidCredentialsError } = require('ldapts');
const { HttpError } = require('./http');

// Sign-in against the city's LDAP directory (for example Active Directory or OpenLDAP).
// CC3 finds the person's entry with a service account, then checks the password by binding as that person.
// The directory's group memberships set the role at each sign-in, as city sign-in does.

function configFromEnv(env = process.env) {
  if (!env.LDAP_URL) return null;
  return {
    url: env.LDAP_URL, // ldap://directory.city.internal:389 or ldaps://...
    bindDn: env.LDAP_BIND_DN || '', // service account used to search; leave empty for anonymous search
    bindPassword: env.LDAP_BIND_PASSWORD || '',
    userBase: env.LDAP_USER_BASE || '', // for example ou=people,dc=city,dc=gov
    userFilter: env.LDAP_USER_FILTER || '(|(mail={0})(uid={0})(sAMAccountName={0}))',
    emailAttr: env.LDAP_EMAIL_ATTR || 'mail',
    nameAttr: env.LDAP_NAME_ATTR || 'cn',
    adminGroupDn: env.LDAP_ADMIN_GROUP_DN || '',
    staffGroupDn: env.LDAP_STAFF_GROUP_DN || '',
    // Where the groups live. Defaults to the parent of the admin or staff group DN.
    groupBase: env.LDAP_GROUP_BASE || parentDn(env.LDAP_ADMIN_GROUP_DN || env.LDAP_STAFF_GROUP_DN || ''),
    caFile: env.LDAP_CA_FILE || '', // the city's internal CA certificate, for ldaps:// or StartTLS
    timeoutMs: Number(env.LDAP_TIMEOUT_MS) || 5000,
  };
}

// RFC 4515: characters that could change the meaning of a search filter must be escaped.
function escapeFilter(value) {
  return String(value).replace(/[\\*()\0]/g, (c) => `\\${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

// DNs compare case-insensitively and ignore spaces after commas.
const normDn = (dn) => String(dn).toLowerCase().replace(/\s*,\s*/g, ',').trim();

// The DN without its first component: 'cn=staff,ou=groups,dc=city' -> 'ou=groups,dc=city'.
function parentDn(dn) {
  const i = String(dn).indexOf(',');
  return i < 0 ? '' : String(dn).slice(i + 1);
}

function createLdap(cfg) {
  const newClient = () => {
    const options = { url: cfg.url, timeout: cfg.timeoutMs, connectTimeout: cfg.timeoutMs };
    if (cfg.caFile) options.tlsOptions = { ca: [fs.readFileSync(cfg.caFile)] };
    return new Client(options);
  };
  const unavailable = () => new HttpError(503, 'The city directory is unavailable right now. Please try again later.');

  // Returns { sub, email, name, role } for a valid sign-in, or null when the name or password is wrong.
  async function authenticate(identifier, password) {
    // An empty password would be an unauthenticated bind, which many servers accept. Refuse it.
    if (!identifier || !password) return null;

    const service = newClient();
    let userDn;
    let entry;
    let groups = [];
    try {
      if (cfg.bindDn) await service.bind(cfg.bindDn, cfg.bindPassword);
      const filter = cfg.userFilter.split('{0}').join(escapeFilter(identifier));
      const { searchEntries } = await service.search(cfg.userBase, {
        scope: 'sub',
        filter,
        attributes: [cfg.emailAttr, cfg.nameAttr],
        sizeLimit: 2,
      });
      // No match, or more than one, means the sign-in cannot be trusted.
      if (searchEntries.length !== 1) return null;
      entry = searchEntries[0];
      userDn = entry.dn;
      // Group membership is read from the group entries, which works on any directory. The memberOf
      // attribute is only maintained on some servers, and some do not return it on a normal search.
      if (cfg.groupBase) {
        const { searchEntries: found } = await service.search(cfg.groupBase, {
          scope: 'sub',
          filter: `(member=${escapeFilter(userDn)})`,
          attributes: ['dn'],
        });
        groups = found.map((g) => normDn(g.dn));
      }
    } catch {
      throw unavailable();
    } finally {
      await service.unbind().catch(() => {});
    }

    const attempt = newClient();
    try {
      await attempt.bind(userDn, password);
    } catch (err) {
      if (err instanceof InvalidCredentialsError) return null;
      throw unavailable();
    } finally {
      await attempt.unbind().catch(() => {});
    }

    const email = String(attrOf(entry, cfg.emailAttr) || '').toLowerCase();
    if (!email) throw new HttpError(403, 'Your city account has no email address. Ask the IT help desk to add one.');
    const name = String(attrOf(entry, cfg.nameAttr) || email).trim();
    return { sub: `ldap:${normDn(userDn)}`, email, name, role: roleFor(groups) };
  }

  function roleFor(groups) {
    if (cfg.adminGroupDn && groups.includes(normDn(cfg.adminGroupDn))) return 'admin';
    if (cfg.staffGroupDn && groups.includes(normDn(cfg.staffGroupDn))) return 'staff';
    return 'citizen';
  }

  return { authenticate };
}

function attrOf(entry, name) {
  const value = entry[name];
  if (Array.isArray(value)) return value[0];
  return value;
}

module.exports = { createLdap, configFromEnv, escapeFilter, normDn };
