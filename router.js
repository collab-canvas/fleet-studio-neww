'use strict';
/**
 * Tiny Express-style HTTP layer on top of node:http.
 * Express could not be installed in the build environment (package installs blocked), so this
 * provides the subset FleetStudio needs: routing with :params, middleware chains, JSON/raw body
 * parsing with size limits, cookies, redirects and conditional static file serving.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { URL } = require('url');
const memguard = require('./memguard');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.txt': 'text/plain; charset=utf-8', '.zip': 'application/zip',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.vtt': 'text/vtt; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}


// ---- compression: text assets are compressed once (brotli) and cached in memory; dynamic JSON uses fast gzip
const COMPRESSIBLE = /^(text\/|application\/json|image\/svg\+xml|application\/javascript)/;
const staticCache = new Map(); // key -> compressed Buffer (bounded by total bytes, see below)
let staticCacheBytes = 0;
const STATIC_CACHE_MAX = 16 * 1024 * 1024;
function clearStaticCache() { staticCache.clear(); staticCacheBytes = 0; }
function pickEncoding(req) {
  const ae = String((req && req.headers && req.headers['accept-encoding']) || '');
  if (/\bbr\b/.test(ae)) return 'br';
  if (/\bgzip\b/.test(ae)) return 'gzip';
  return null;
}
function compressSync(buf, enc, { fast = false } = {}) {
  if (enc === 'br') return zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: fast ? 4 : 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } });
  return zlib.gzipSync(buf, { level: fast ? 5 : 9 });
}
/** Send a body, compressed when the client accepts it and it is worth it. */
function sendBody(res, body, { fast = true } = {}) {
  const type = String(res.getHeader('Content-Type') || '');
  const enc = body.length > 1024 && COMPRESSIBLE.test(type) ? pickEncoding(res.req) : null;
  if (enc) { body = compressSync(body, enc, { fast }); res.setHeader('Content-Encoding', enc); }
  if (COMPRESSIBLE.test(type)) res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('Content-Length', body.length);
  res.end(body);
}

function decorateResponse(res) {
  res.status = (n) => { res.statusCode = n; return res; };
  res.json = (obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    sendBody(res, body);
  };
  res.send = (data, type) => {
    const body = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    if (type) res.setHeader('Content-Type', type);
    else if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'text/html; charset=utf-8');
    sendBody(res, body);
  };
  res.redirect = (url, code = 302) => { res.statusCode = code; res.setHeader('Location', url); res.end(); };
  res.cookie = (name, value, o = {}) => {
    let c = `${name}=${encodeURIComponent(value)}; Path=${o.path || '/'}`;
    if (o.maxAge !== undefined) c += `; Max-Age=${Math.floor(o.maxAge)}`;
    if (o.httpOnly !== false) c += '; HttpOnly';
    if (o.secure) c += '; Secure';
    c += `; SameSite=${o.sameSite || 'Lax'}`;
    const prev = res.getHeader('Set-Cookie');
    res.setHeader('Set-Cookie', prev ? [].concat(prev, c) : c);
  };
  res.clearCookie = (name, o = {}) => res.cookie(name, '', { ...o, maxAge: 0 });
  res.sendFile = (abs, opts = {}) => sendFile(res.req, res, abs, opts);
}

function sendFile(req, res, abs, opts = {}) {
  let st;
  try { st = fs.statSync(abs); } catch { return false; }
  if (!st.isFile()) return false;
  const ext = path.extname(abs).toLowerCase();
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Content-Type', opts.type || MIME[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', opts.cacheControl || (ext === '.html' ? 'no-cache' : 'public, max-age=300, stale-while-revalidate=86400'));
  if (opts.download) res.setHeader('Content-Disposition', `attachment; filename="${String(opts.download).replace(/[^\w.\- ]/g, '_')}"`);
  if (req.headers['if-none-match'] === etag) { res.statusCode = 304; res.end(); return true; }
  res.setHeader('Accept-Ranges', 'bytes');
  // byte ranges: iOS Safari will not play a video unless the server answers Range requests
  const rng = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
  if (rng && (rng[1] || rng[2]) && !COMPRESSIBLE.test(String(res.getHeader('Content-Type')))) {
    let start = rng[1] ? Number(rng[1]) : Math.max(0, st.size - Number(rng[2]));
    let end = rng[1] && rng[2] ? Math.min(Number(rng[2]), st.size - 1) : st.size - 1;
    if (start >= st.size || start > end) { res.statusCode = 416; res.setHeader('Content-Range', `bytes */${st.size}`); res.end(); return true; }
    res.statusCode = 206; res.setHeader('Content-Range', `bytes ${start}-${end}/${st.size}`); res.setHeader('Content-Length', end - start + 1);
    if (req.method === 'HEAD') { res.end(); return true; }
    fs.createReadStream(abs, { start, end }).on('error', () => res.destroy()).pipe(res);
    return true;
  }
  const ctype = String(res.getHeader('Content-Type'));
  const enc = st.size > 1024 && COMPRESSIBLE.test(ctype) ? pickEncoding(req) : null;
  if (COMPRESSIBLE.test(ctype)) res.setHeader('Vary', 'Accept-Encoding');
  if (enc) {
    const key = `${abs}|${st.size}|${Math.floor(st.mtimeMs)}|${enc}`;
    let hit = staticCache.get(key);
    if (!hit) {
      try { hit = compressSync(fs.readFileSync(abs), enc); } catch { hit = null; }
      if (hit) { if (staticCacheBytes + hit.length > STATIC_CACHE_MAX) clearStaticCache(); staticCache.set(key, hit); staticCacheBytes += hit.length; }
    }
    if (hit) {
      res.setHeader('Content-Encoding', enc); res.setHeader('Content-Length', hit.length);
      if (req.method === 'HEAD') { res.end(); return true; }
      res.end(hit); return true;
    }
  }
  res.setHeader('Content-Length', st.size);
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(abs).on('error', () => res.destroy()).pipe(res);
  return true;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const hasDeclaredLength = req.headers['content-length'] !== undefined;
    const declared = hasDeclaredLength ? Number(req.headers['content-length']) : null;
    if (hasDeclaredLength && (!Number.isSafeInteger(declared) || declared < 0)) { req.resume(); return reject(new HttpError(400, 'Invalid Content-Length')); }
    if (declared !== null && declared > limit) { req.resume(); return reject(new HttpError(413, 'Request body too large')); }
    const target = declared === null ? null : Buffer.allocUnsafe(declared);
    const chunks = []; let size = 0; let settled = false;
    req.on('data', (c) => {
      if (settled) return;
      size += c.length;
      if (size > limit) { settled = true; reject(new HttpError(413, 'Request body too large')); req.destroy(); return; }
      if (target) {
        if (size > declared) { settled = true; reject(new HttpError(400, 'Request body does not match Content-Length')); req.destroy(); return; }
        c.copy(target, size - c.length);
      } else chunks.push(c);
    });
    req.on('end', () => {
      if (settled) return;
      if (target && size !== declared) { settled = true; return reject(new HttpError(400, 'Request body does not match Content-Length')); }
      resolve(target || Buffer.concat(chunks, size));
    });
    req.on('error', (error) => { if (!settled) reject(error); });
  });
}

/** Middleware factories */
const body = {
  json(limit = 1024 * 1024) {
    return (req, res, next) => memguard.requestBodyGate.middleware(req, res, () => (async () => {
      try {
        const buf = await readBody(req, limit);
        if (!buf.length) { req.body = {}; return next(); }
        const ct = String(req.headers['content-type'] || '');
        if (!ct.includes('json')) throw new HttpError(415, 'Expected application/json');
        try { req.body = JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'Invalid JSON'); }
        next();
      } catch (e) { next(e); }
    })());
  },
  raw(limit = 10 * 1024 * 1024) {
    return (req, res, next) => memguard.requestBodyGate.middleware(req, res, () => (async () => {
      try { req.rawBody = await readBody(req, limit); next(); } catch (e) { next(e); }
    })());
  },
};

class App {
  constructor() { this.stack = []; this.errorHandlers = []; }
  use(a, b) {
    if (typeof a === 'function') this.stack.push({ kind: 'use', fns: [a] });
    else this.stack.push({ kind: 'use', prefix: a, fns: [b] });
    return this;
  }
  onError(fn) { this.errorHandlers.push(fn); }
  route(method, p, fns) {
    const keys = [];
    const re = new RegExp('^' + p.replace(/[.+*?^${}()|[\]\\]/g, '\\$&').replace(/\/:([A-Za-z0-9_]+)/g, (m, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    this.stack.push({ kind: 'route', method, re, keys, fns });
    return this;
  }
  get(p, ...f) { return this.route('GET', p, f); }
  post(p, ...f) { return this.route('POST', p, f); }
  put(p, ...f) { return this.route('PUT', p, f); }
  patch(p, ...f) { return this.route('PATCH', p, f); }
  delete(p, ...f) { return this.route('DELETE', p, f); }

  async handle(req, res) {
    decorateResponse(res); res.req = req;
    const u = new URL(req.url, 'http://x');
    req.path = u.pathname; req.query = Object.fromEntries(u.searchParams);
    req.cookies = parseCookies(req.headers.cookie);
    req.ip = (this.trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '';
    req.params = {}; req.body = req.body || {};
    let i = 0;
    const entries = this.stack;
    const dispatch = async (err) => {
      if (err) return this.fail(err, req, res);
      while (i < entries.length) {
        const e = entries[i++];
        if (e.kind === 'use') {
          if (e.prefix && !(req.path === e.prefix || req.path.startsWith(e.prefix.endsWith('/') ? e.prefix : e.prefix + '/'))) continue;
          return runChain(e.fns, req, res, dispatch);
        }
        if (e.method !== req.method && !(e.method === 'GET' && req.method === 'HEAD')) continue;
        const m = e.re.exec(req.path);
        if (!m) continue;
        req.params = {};
        e.keys.forEach((k, idx) => { try { req.params[k] = decodeURIComponent(m[idx + 1]); } catch { req.params[k] = m[idx + 1]; } });
        return runChain(e.fns, req, res, dispatch);
      }
      res.status(404).json({ error: 'Not found' });
    };
    await dispatch();
  }
  fail(err, req, res) {
    for (const h of this.errorHandlers) { try { if (h(err, req, res) !== false) return; } catch { /* fall through */ } }
    if (res.headersSent) return res.destroy();
    const status = err.status || 500;
    res.status(status).json({ error: status >= 500 ? 'Internal server error' : err.message });
  }
  listen(port, cb) {
    const server = http.createServer((req, res) => { this.handle(req, res).catch((e) => this.fail(e, req, res)); });
    server.requestTimeout = 120000;
    server.headersTimeout = 30000;
    return server.listen(port, cb);
  }
}

function runChain(fns, req, res, done) {
  let idx = 0;
  const next = (err) => {
    if (err) return done(err);
    if (idx >= fns.length) return done();
    const fn = fns[idx++];
    try {
      const r = fn(req, res, next);
      if (r && typeof r.then === 'function') r.catch((e) => done(e));
    } catch (e) { done(e); }
  };
  next();
}

memguard.onPressure(clearStaticCache);
module.exports = { App, HttpError, body, sendFile, MIME, parseCookies };
