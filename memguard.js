'use strict';
/**
 * Memory guard. A small hosted instance (Render free/starter = 512 MB) is killed the moment the process goes over its
 * limit, so the heavy jobs (template sync, image decoding, 3D model pulls) have to be polite:
 *   - Semaphore:  limits how many heavy jobs run at once
 *   - relax():    waits (bounded) while the process is close to its memory limit before starting the next heavy job
 *   - watch():    logs memory now and then and, when memory gets tight, drops every cache it can
 * The limit comes from MEMORY_LIMIT_MB, else the container's cgroup limit, else 512 MB.
 */
const fs = require('fs');
const logger = require('./logger');

const MB = 1024 * 1024;

function detectLimitMb() {
  const fromEnv = Number(process.env.MEMORY_LIMIT_MB);
  if (fromEnv > 64) return fromEnv;
  for (const f of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    try {
      const raw = fs.readFileSync(f, 'utf8').trim();
      const n = Number(raw);
      if (Number.isFinite(n) && n > 64 * MB && n < 64 * 1024 * MB) return Math.floor(n / MB);
    } catch { /* not available */ }
  }
  return 512;
}

const limitMb = detectLimitMb();
const softMb = Math.floor(limitMb * (Number(process.env.MEMORY_SOFT_PERCENT) || 65) / 100);   // pause new heavy work above this
const hardMb = Math.floor(limitMb * 0.85);                                                    // drop caches above this

const rssMb = () => Math.round(process.memoryUsage().rss / MB);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Counting semaphore: run(fn) waits for a free slot, always releases it. */
class Semaphore {
  constructor(n) { this.max = Math.max(1, n); this.active = 0; this.queue = []; }
  get waiting() { return this.queue.length; }
  async run(fn) {
    if (this.active >= this.max) await new Promise((resolve) => this.queue.push(resolve));
    this.active++;
    try { return await fn(); } finally { this.active--; const next = this.queue.shift(); if (next) next(); }
  }
}

/**
 * Byte budget: downloads reserve the size of the file before they start (the listing tells us the size), so a library of
 * small templates downloads in parallel while a few huge files are taken one at a time. A single file larger than the whole
 * budget is still allowed, alone.
 */
class ByteBudget {
  constructor(maxBytes) { this.max = maxBytes; this.used = 0; this.queue = []; }
  async run(bytes, fn) {
    bytes = Math.max(1, Math.min(bytes || 2 * MB, this.max));
    while (this.used > 0 && this.used + bytes > this.max) await new Promise((resolve) => this.queue.push(resolve));
    this.used += bytes;
    try { return await fn(); } finally { this.used -= bytes; const q = this.queue; this.queue = []; q.forEach((r) => r()); }
  }
}

class RequestGate {
  constructor(max, message) { this.max = Math.max(1, max); this.message = message; this.active = 0; }
  tryAcquire() {
    if (this.active >= this.max) return null;
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
    };
  }
  middleware(req, res, next) {
    const release = this.tryAcquire();
    if (!release) {
      res.setHeader('Connection', 'close');
      return res.status(503).json({ error: this.message });
    }
    res.once('finish', release);
    res.once('close', release);
    return next();
  }
}

const requestBodyGate = new RequestGate(4, 'The server is busy processing requests. Please retry shortly.');
const heavyWorkGate = new RequestGate(1, 'The server is processing a large image task. Please retry shortly.');

const trimmers = [];
/** Register a function that frees memory (a cache clear). Called when the process is close to its limit. */
function onPressure(fn) { trimmers.push(fn); }

let lastTrim = 0;
function trim(reason) {
  const quiet = Date.now() - lastTrim < 30000; lastTrim = Date.now();
  for (const fn of trimmers) { try { fn(); } catch { /* ignore */ } }
  if (typeof global.gc === 'function') { try { global.gc(); } catch { /* ignore */ } }
  if (!quiet) logger.warn(`Memory is high (${rssMb()} MB of ${limitMb} MB${reason ? ', ' + reason : ''}): caches were cleared`);
}

/**
 * Wait until the process has room for another heavy job. Bounded (default 4 s) so a high baseline (memory the allocator
 * has not handed back yet) can never stall the sync; the byte budget and the semaphores still keep the work small.
 */
async function relax(maxWaitMs = 4000) {
  const t0 = Date.now(); let trimmed = false;
  while (rssMb() > softMb && Date.now() - t0 < maxWaitMs) {
    if (!trimmed) { trimmed = true; trim('waiting for room'); }
    await sleep(400);
  }
  return rssMb() <= softMb;
}

let timer = null;
function watch() {
  if (timer) return;
  logger.info(`Memory guard: limit ${limitMb} MB, pausing heavy work above ${softMb} MB`);
  timer = setInterval(() => {
    const r = rssMb();
    if (r > hardMb) trim('over 85% of the limit');
  }, 15000);
  timer.unref();
}

const stats = () => { const m = process.memoryUsage(); return { rssMb: Math.round(m.rss / MB), heapMb: Math.round(m.heapUsed / MB), externalMb: Math.round((m.external + m.arrayBuffers) / MB), limitMb, softMb }; };

module.exports = { ByteBudget, Semaphore, RequestGate, requestBodyGate, heavyWorkGate, relax, watch, onPressure, trim, stats, rssMb, limitMb, softMb };
