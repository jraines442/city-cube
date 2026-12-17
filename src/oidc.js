'use strict';
const crypto = require('node:crypto');
const { createRemoteJWKSet, jwtVerify } = require('jose');
const { HttpError } = require('./http');

// Sign-in with the city's identity provider (Entra ID, Okta, Keycloak, and others) using
// OpenID Connect with PKCE. CC3 never sees a password in this mode. The provider's groups set
// each person's role, and the role is refreshed at every sign-in.

const STATE_TTL_MS = 10 * 60 * 1000;

function configFromEnv(env = process.env) {
  if (!env.OIDC_ISSUER) return null;
  return {
    issuer: env.OIDC_ISSUER.replace(/\/+$/, ''),
    clientId: env.OIDC_CLIENT_ID || '',
    clientSecret: env.OIDC_CLIENT_SECRET || '', // leave empty for public clients that use PKCE only
    redirectUri: env.OIDC_REDIRECT_URI || '',
    scopes: env.OIDC_SCOPES || 'openid email profile',
    groupsClaim: env.OIDC_GROUPS_CLAIM || 'groups',
    adminGroup: env.OIDC_ADMIN_GROUP || '',
    staffGroup: env.OIDC_STAFF_GROUP || '',
  };
}

const randomUrlSafe = (bytes) => crypto.randomBytes(bytes).toString('base64url');

function createOidc(cfg) {
  let metadata = null;
  let jwks = null;

  async function discover() {
    if (metadata) return metadata;
    const res = await fetch(`${cfg.issuer}/.well-known/openid-configuration`);
    if (!res.ok) throw new Error(`Could not reach the city sign-in service (${res.status})`);
    const meta = await res.json();
    if (meta.issuer !== cfg.issuer) throw new Error('The sign-in service reported an unexpected issuer');
    jwks = createRemoteJWKSet(new URL(meta.jwks_uri));
    metadata = meta;
    return meta;
  }

  function roleFor(groups) {
    if (cfg.adminGroup && groups.includes(cfg.adminGroup)) return 'admin';
    if (cfg.staffGroup && groups.includes(cfg.staffGroup)) return 'staff';
    return 'citizen';
  }

  return {
    // Step one: remember a state, nonce and PKCE verifier, and build the provider's sign-in URL.
    async authorizationUrl(db) {
      const meta = await discover();
      const state = randomUrlSafe(32);
      const nonce = randomUrlSafe(32);
      const verifier = randomUrlSafe(48);
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      await db.run('INSERT INTO oidc_states (state, nonce, code_verifier, created_at) VALUES (?, ?, ?, ?)',
        [state, nonce, verifier, new Date().toISOString()]);

      const url = new URL(meta.authorization_endpoint);
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        scope: cfg.scopes,
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }).toString();
      return url.toString();
    },

    // Step two: exchange the code, verify the ID token, and return the person and their role.
    async complete(db, { code, state }) {
      if (!code || !state) throw new HttpError(400, 'The sign-in response was incomplete. Please try again.');
      const row = await db.get('DELETE FROM oidc_states WHERE state = ? AND created_at > ? RETURNING nonce, code_verifier',
        [state, new Date(Date.now() - STATE_TTL_MS).toISOString()]);
      if (!row) throw new HttpError(400, 'That sign-in link has expired or was already used. Please sign in again.');

      const meta = await discover();
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: cfg.redirectUri,
        client_id: cfg.clientId,
        code_verifier: row.code_verifier,
      });
      if (cfg.clientSecret) body.set('client_secret', cfg.clientSecret);
      const res = await fetch(meta.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      if (!res.ok) throw new HttpError(401, 'The city sign-in service did not accept the sign-in. Please try again.');
      const { id_token: idToken } = await res.json();

      const { payload } = await jwtVerify(idToken, jwks, { issuer: cfg.issuer, audience: cfg.clientId });
      if (payload.nonce !== row.nonce) throw new HttpError(401, 'The sign-in response did not match this request.');
      if (typeof payload.sub !== 'string' || !payload.sub) throw new HttpError(401, 'The sign-in response had no account id.');
      if (!payload.email || payload.email_verified !== true) {
        throw new HttpError(403, 'Your city account email must be verified before you can sign in.');
      }
      const groups = Array.isArray(payload[cfg.groupsClaim]) ? payload[cfg.groupsClaim] : [];
      return {
        sub: payload.sub,
        email: String(payload.email).toLowerCase(),
        name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim() : String(payload.email),
        role: roleFor(groups),
      };
    },
  };
}

module.exports = { createOidc, configFromEnv };
