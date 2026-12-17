'use strict';
// A minimal OpenID Connect provider for tests. It signs real RS256 ID tokens and checks PKCE,
// so the CC3 sign-in code is exercised the same way it is with Entra ID, Okta or Keycloak.
const http = require('node:http');
const crypto = require('node:crypto');
const { generateKeyPair, exportJWK, SignJWT } = require('jose');

async function startFakeIdp(port) {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const base = `http://127.0.0.1:${port}`;
  const users = new Map(); // login_hint -> identity
  const codes = new Map(); // one-time authorization codes

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, base);
    if (url.pathname === '/.well-known/openid-configuration') {
      return send(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        jwks_uri: `${base}/jwks`,
      });
    }
    if (url.pathname === '/jwks') return send(res, 200, { keys: [jwk] });

    if (url.pathname === '/authorize') {
      // The test chooses who is signing in: a login_hint match, or the default identity set with setUser('*', ...).
      const identity = users.get(url.searchParams.get('login_hint')) || users.get('*');
      if (!identity) return send(res, 400, { error: 'unknown test user' });
      const code = crypto.randomBytes(16).toString('hex');
      codes.set(code, {
        identity,
        nonce: url.searchParams.get('nonce'),
        challenge: url.searchParams.get('code_challenge'),
        redirectUri: url.searchParams.get('redirect_uri'),
        clientId: url.searchParams.get('client_id'),
      });
      const back = new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state'));
      res.writeHead(302, { Location: back.toString() });
      return res.end();
    }

    if (url.pathname === '/token' && req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const form = new URLSearchParams(raw);
      const entry = codes.get(form.get('code'));
      codes.delete(form.get('code')); // codes are single use
      if (!entry) return send(res, 400, { error: 'invalid_grant' });
      const verifierChallenge = crypto.createHash('sha256').update(form.get('code_verifier') || '').digest('base64url');
      if (verifierChallenge !== entry.challenge) return send(res, 400, { error: 'invalid_grant', detail: 'PKCE' });
      if (form.get('redirect_uri') !== entry.redirectUri) return send(res, 400, { error: 'invalid_grant', detail: 'redirect_uri' });

      const idToken = await new SignJWT({
        nonce: entry.nonce,
        email: entry.identity.email,
        email_verified: entry.identity.emailVerified !== false,
        name: entry.identity.name,
        groups: entry.identity.groups || [],
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setIssuer(base)
        .setAudience(entry.clientId)
        .setSubject(entry.identity.sub)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
      return send(res, 200, { id_token: idToken, access_token: 'unused', token_type: 'Bearer' });
    }
    return send(res, 404, { error: 'not found' });
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    base,
    setUser(loginHint, identity) {
      users.set(loginHint, identity);
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

module.exports = { startFakeIdp };
