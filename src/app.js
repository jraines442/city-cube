'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { HttpError, sendJson } = require('./http');
const { createApi } = require('./api');
const { log } = require('./logger');
const metrics = require('./metrics');
const crypto = require('node:crypto');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

function sendFile(res, file) {
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Could not read the file');
    }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

function serveStatic(pathname, res) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad request');
  }
  if (rel === '/') rel = '/index.html';

  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }

  fs.stat(file, (err, stats) => {
    if (!err && stats.isFile()) return sendFile(res, file);
    if (path.extname(file)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    // Client-side routes (for example /#/tickets) are served by the single page.
    return sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
  });
}

function createHandler(db, options = {}) {
  const api = createApi(db, options);
  const metricsToken = process.env.METRICS_TOKEN || '';
  return async (req, res) => {
    const started = process.hrtime.bigint();
    const requestId = String(req.headers['x-request-id'] || '').slice(0, 64) || crypto.randomUUID();
    res.setHeader('X-Request-Id', requestId);
    res.once('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const path = new URL(req.url, 'http://localhost').pathname;
      // Paths only, never query strings, which can carry tokens. Static pages are logged as 'page'.
      metrics.observe(req.method, res.statusCode, ms);
      log(res.statusCode >= 500 ? 'error' : 'info', 'request', {
        requestId, method: req.method, path: path.startsWith('/api/') ? path : 'page',
        status: res.statusCode, ms: Math.round(ms * 10) / 10,
      });
    });
    try {
      if (req.url.split('?')[0] === '/metrics') {
        // Metrics show traffic and queue depth. Set METRICS_TOKEN to require a bearer token to read them.
        if (metricsToken && req.headers.authorization !== `Bearer ${metricsToken}`) {
          res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
          return res.end('Unauthorized');
        }
        res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
        return res.end(await metrics.render(db, options.reportDb));
      }
      const url = new URL(req.url, 'http://localhost');
      // Liveness: the process is running. Readiness: it can reach the database.
      if (url.pathname === '/healthz') return sendJson(res, 200, { status: 'ok' });
      if (url.pathname === '/readyz') {
        try {
          await db.get('SELECT 1 AS ok');
          return sendJson(res, 200, { status: 'ready' });
        } catch {
          return sendJson(res, 503, { status: 'unavailable' });
        }
      }
      if (url.pathname === '/api' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/s/')) {
        return await api(req, res, url);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Method not allowed');
      }
      return serveStatic(url.pathname, res);
    } catch (err) {
      if (res.headersSent) return res.end();
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
      log('error', 'unhandled error', { requestId, message: err.message, stack: err.stack });
      return sendJson(res, 500, { error: 'Something went wrong on the server. Please try again.' });
    }
  };
}

module.exports = { createHandler };
