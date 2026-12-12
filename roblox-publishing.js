'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { get, all, run, insert, tx, now } = require('./db');
const { body, HttpError } = require('./router');
const { rateLimit, token } = require('./security');
const { requireAccount } = require('./sessions');
const imaging = require('./imaging');
const imageModeration = require('./image-moderation');

const PUBLISH_BODY = body.json(34 * 1024 * 1024);
const publishLimiter = rateLimit('roblox-publish', { windowMs: 3600000, max: 5 });
const MAX_SECTIONS = 12;
const MAX_ASSET_BYTES = 12 * 1024 * 1024;
const MAX_TOTAL_ASSET_BYTES = 24 * 1024 * 1024;
const MAX_STRIKES = 3;
const workers = new Set();
const { heavyWorkGate } = require('./memguard');
const forbiddenWords = new Set([
  'fuck', 'fucker', 'fucking', 'shit', 'shitty', 'bitch', 'bitches', 'asshole',
  'bastard', 'cunt', 'whore', 'slut', 'dick', 'cock', 'pussy', 'penis', 'vagina',
  'porn', 'porno', 'hentai', 'nude', 'nudes', 'naked', 'sex', 'rape', 'boobs', 'genitals',
  'nigger', 'nigga', 'faggot', 'fag', 'dyke', 'kike', 'chink', 'spic', 'retard',
]);

function keyBytes() {
  if (!/^[a-f0-9]{64}$/i.test(config.robloxTokenEncryptionKey)) return null;
  return Buffer.from(config.robloxTokenEncryptionKey, 'hex');
}

function encrypt(value) {
  const key = keyBytes();
  if (!key) throw new HttpError(503, 'Roblox publishing is not configured. The server operator must set a 32-byte ROBLOX_TOKEN_ENCRYPTION_KEY.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decrypt(value) {
  const key = keyBytes();
  if (!key) throw new HttpError(503, 'Roblox publishing is not configured. The server operator must set a 32-byte ROBLOX_TOKEN_ENCRYPTION_KEY.');
  const [iv, tag, data] = String(value).split('.');
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    throw new HttpError(503, 'Stored Roblox authorization could not be decrypted. Reconnect Roblox publishing access.');
  }
}

function storeOAuthTokens(userId, tokens) {
  if (!tokens || !tokens.access_token || !tokens.refresh_token) {
    throw new HttpError(502, 'Roblox did not return the tokens needed for decal publishing. Please reconnect and try again.');
  }
  const scope = String(tokens.scope || 'openid profile asset:write');
  if (!scope.split(/\s+/).includes('asset:write')) throw new HttpError(403, 'Roblox did not grant asset:write permission.');
  const expiresAt = new Date(Date.now() + Math.max(60, Number(tokens.expires_in) || 3600) * 1000).toISOString();
  run(`INSERT INTO roblox_oauth_tokens(user_id, access_token_enc, refresh_token_enc, access_expires_at, scopes, updated_at)
    VALUES(?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET access_token_enc=excluded.access_token_enc,
    refresh_token_enc=excluded.refresh_token_enc, access_expires_at=excluded.access_expires_at,
    scopes=excluded.scopes, updated_at=excluded.updated_at`,
  userId, encrypt(tokens.access_token), encrypt(tokens.refresh_token), expiresAt, scope, now());
}

async function providerJson(url, options = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const response = await fetch(url, { ...options, signal: ctl.signal });
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* provider response was not JSON */ }
    if (!response.ok) throw new HttpError(502, `Roblox Open Cloud request failed (${response.status}).`);
    return data;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, 'Could not reach Roblox Open Cloud.');
  } finally { clearTimeout(timer); }
}

async function accessToken(userId) {
  const row = get('SELECT * FROM roblox_oauth_tokens WHERE user_id = ?', userId);
  if (!row || !row.scopes.split(/\s+/).includes('asset:write')) {
    throw new HttpError(403, 'Connect Roblox publishing access from Account before publishing decals.');
  }
  if (Date.parse(row.access_expires_at) > Date.now() + 60000) return decrypt(row.access_token_enc);
  const cfg = config.oauth.roblox;
  const form = new URLSearchParams({
    grant_type: 'refresh_token', refresh_token: decrypt(row.refresh_token_enc),
    client_id: cfg.clientId, client_secret: cfg.clientSecret,
  });
  const refreshed = await providerJson(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form,
  });
  if (!refreshed || !refreshed.access_token) throw new HttpError(502, 'Roblox could not refresh publishing access. Reconnect Roblox from Account.');
  storeOAuthTokens(userId, {
    access_token: refreshed.access_token,
    refresh_token: refreshed.refresh_token || decrypt(row.refresh_token_enc),
    expires_in: refreshed.expires_in,
    scope: refreshed.scope || row.scopes,
  });
  return refreshed.access_token;
}

function containsForbiddenText(value) {
  const normal = String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[013457@$]/g, (c) => ({ '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's' })[c]);
  return [...forbiddenWords].some((word) => {
    const obfuscated = word.split('').join('[^a-z0-9]*');
    return new RegExp(`(?:^|[^a-z0-9])${obfuscated}(?:$|[^a-z0-9])`).test(normal);
  });
}

function inspectProject(projectData, projectName, submittedTitle) {
  const texts = [projectName, submittedTitle];
  let hasImportedImage = false;
  const walk = (value) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (typeof value.text === 'string') texts.push(value.text);
    if (String(value.type || '').toLowerCase() === 'image' || String(value.fsKind || '').toLowerCase() === 'image') hasImportedImage = true;
    for (const [key, child] of Object.entries(value)) {
      if (['src', 'imageUrl', 'image_url', 'fsSrc'].includes(key) && typeof child === 'string' && child) hasImportedImage = true;
      if (child && typeof child === 'object') walk(child);
    }
  };
  walk(projectData);
  if (hasImportedImage) return { violation: 'Imported image layers are not eligible for automatic publishing.' };
  if (texts.some(containsForbiddenText)) return { violation: 'Project text contains language prohibited by the decal publishing rules.' };
  return { violation: null };
}

function addNotification(userId, kind, title, message, data = {}) {
  insert('INSERT INTO notifications(user_id, kind, title, body, data_json) VALUES(?,?,?,?,?)',
    userId, kind, title, message, JSON.stringify(data));
}

function addStrike(userId, reason) {
  run('INSERT INTO feature_strikes(user_id, feature, reason) VALUES(?,?,?)', userId, 'roblox-publishing', reason);
  const count = get("SELECT COUNT(*) c FROM feature_strikes WHERE user_id = ? AND feature = 'roblox-publishing'", userId).c;
  const blocked = count >= MAX_STRIKES;
  addNotification(userId, 'moderation', 'Publishing strike recorded',
    blocked ? 'Your Roblox decal publishing access is blocked after repeated content-policy violations.' : `A publishing attempt was refused and recorded as strike ${count} of ${MAX_STRIKES}.`,
    { strikeCount: count, blocked });
  return { strikeCount: count, blocked };
}

function safeJob(row) {
  return {
    id: row.id, projectId: row.project_id, title: row.title, status: row.status,
    total: row.total, completed: row.completed, results: JSON.parse(row.result_json || '[]'),
    error: row.error, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function formatOperationId(response) {
  if (response && response.response && response.response.assetId) return null;
  const raw = response && (response.operationId || response.name || response.path);
  if (!raw) return null;
  return String(raw).replace(/^.*\/operations\//, '').replace(/^operations\//, '');
}

function assetIdFrom(response) {
  const candidates = [response, response && response.response, response && response.result];
  for (const candidate of candidates) {
    if (candidate && candidate.assetId != null && /^\d+$/.test(String(candidate.assetId))) return String(candidate.assetId);
  }
  return null;
}

async function createRobloxAsset(userId, creatorId, displayName, imagePath) {
  const tokenValue = await accessToken(userId);
  const form = new FormData();
  form.set('request', JSON.stringify({
    assetType: 'Decal',
    displayName: displayName.slice(0, 50),
    description: 'Original vehicle livery artwork created with FleetStudio.',
    creationContext: { creator: { userId: creatorId } },
  }));
  form.set('fileContent', new Blob([fs.readFileSync(imagePath)], { type: 'image/png' }), 'livery.png');
  let operation = await providerJson('https://apis.roblox.com/assets/v1/assets', {
    method: 'POST', headers: { Authorization: `Bearer ${tokenValue}` }, body: form,
  });
  let assetId = assetIdFrom(operation);
  const operationId = formatOperationId(operation);
  if (!assetId && !operationId) throw new HttpError(502, 'Roblox returned no decal asset ID or operation ID.');
  for (let attempt = 0; !assetId && attempt < 45; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const status = await providerJson(`https://apis.roblox.com/assets/v1/operations/${encodeURIComponent(operationId)}`, {
      headers: { Authorization: `Bearer ${await accessToken(userId)}` },
    });
    if (status && status.error) throw new HttpError(502, 'Roblox rejected or failed to process this decal.');
    assetId = assetIdFrom(status);
    operation = status;
    if (status && status.done === true && !assetId) throw new HttpError(502, 'Roblox finished processing but returned no asset ID.');
  }
  if (!assetId) throw new HttpError(504, 'Roblox is still processing this decal. Check your Roblox Creator Dashboard later.');
  const imageId = [operation, operation && operation.response, operation && operation.result]
    .map((x) => x && (x.imageAssetId || x.imageId)).find((x) => x != null);
  return { assetId, imageId: imageId && /^\d+$/.test(String(imageId)) ? String(imageId) : null };
}

async function runJob(jobId, userId, creatorId, sections) {
  if (workers.has(jobId)) return;
  workers.add(jobId);
  const folder = path.join(config.dirs.robloxPublishing, jobId);
  try {
    run("UPDATE roblox_decal_jobs SET status='running', updated_at=? WHERE id=?", now(), jobId);
    for (let i = 0; i < sections.length; i++) {
      const section = sections[i];
      const created = await createRobloxAsset(userId, creatorId, section.displayName, path.join(folder, `${i}.png`));
      const item = { section: section.label, assetId: created.assetId, imageId: created.imageId };
      const row = get('SELECT result_json FROM roblox_decal_jobs WHERE id = ?', jobId);
      const results = JSON.parse(row.result_json || '[]'); results.push(item);
      run('UPDATE roblox_decal_jobs SET completed=?, result_json=?, updated_at=? WHERE id=?', results.length, JSON.stringify(results), now(), jobId);
      addNotification(userId, 'roblox-decal', 'Roblox decal submitted', `${section.label}: asset ID ${created.assetId}. Roblox moderation and availability may change later.`, item);
    }
    run("UPDATE roblox_decal_jobs SET status='completed', updated_at=? WHERE id=?", now(), jobId);
    addNotification(userId, 'roblox-decal', 'Decal publishing complete', `Roblox processed ${sections.length} decal${sections.length === 1 ? '' : 's'}. Roblox moderation may delay, remove, or restrict them later.`, { jobId });
  } catch (error) {
    const message = error instanceof HttpError ? error.message : 'Roblox decal publishing failed unexpectedly.';
    run("UPDATE roblox_decal_jobs SET status='failed', error=?, updated_at=? WHERE id=?", message.slice(0, 300), now(), jobId);
    const results = JSON.parse(get('SELECT result_json FROM roblox_decal_jobs WHERE id = ?', jobId).result_json || '[]');
    addNotification(userId, 'roblox-decal', 'Decal publishing stopped', `${message}${results.length ? ` ${results.length} decal(s) were processed before the failure.` : ''}`, { jobId, results });
  } finally {
    workers.delete(jobId);
    try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* the job remains queryable; cleanup can be retried */ }
  }
}

function recoverJobs() {
  const interrupted = all("SELECT id, user_id FROM roblox_decal_jobs WHERE status IN ('queued','running')");
  for (const job of interrupted) {
    run("UPDATE roblox_decal_jobs SET status='failed', error='Server restarted before publishing completed.', updated_at=? WHERE id=?", now(), job.id);
    addNotification(job.user_id, 'roblox-decal', 'Decal publishing interrupted', 'The server restarted before this publishing job finished. Start it again from your project.', { jobId: job.id });
    const folder = path.join(config.dirs.robloxPublishing, job.id);
    try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* leave data for operator cleanup */ }
  }
}

function register(app) {
  recoverJobs();

  app.post('/api/roblox-publishing/connect', requireAccount, rateLimit('auth', { windowMs: 60000, max: 10 }), (req, res) => {
    if (!keyBytes()) throw new HttpError(503, 'Roblox publishing is not configured on this server.');
    const O = require('./oauth');
    res.json({ url: O.beginAuth('roblox', { mode: 'link', userId: req.user.id, assetAccess: true }) });
  });

  app.get('/api/roblox-publishing/status', requireAccount, (req, res) => {
    const strikes = get("SELECT COUNT(*) c FROM feature_strikes WHERE user_id=? AND feature='roblox-publishing'", req.user.id).c;
    const identity = get("SELECT provider_user_id, username FROM oauth_identities WHERE user_id=? AND provider='roblox'", req.user.id);
    const oauth = config.oauth.roblox;
    res.json({
      configured: !!(keyBytes() && oauth.clientId && oauth.clientSecret),
      scannerAvailable: imageModeration.isAvailable(),
      linked: !!identity,
      authorized: !!get('SELECT 1 FROM roblox_oauth_tokens WHERE user_id=?', req.user.id),
      username: identity && identity.username,
      strikes, blocked: strikes >= MAX_STRIKES,
    });
  });

  app.post('/api/roblox-decal-jobs', requireAccount, publishLimiter, heavyWorkGate.middleware.bind(heavyWorkGate), PUBLISH_BODY, async (req, res) => {
    if (!keyBytes() || !config.oauth.roblox.clientId || !config.oauth.roblox.clientSecret) throw new HttpError(503, 'Roblox decal publishing is not configured on this server.');
    const strikes = get("SELECT COUNT(*) c FROM feature_strikes WHERE user_id=? AND feature='roblox-publishing'", req.user.id).c;
    if (strikes >= MAX_STRIKES) throw new HttpError(403, 'Roblox decal publishing is blocked on this account after repeated content-policy violations.');
    const identity = get("SELECT provider_user_id FROM oauth_identities WHERE user_id=? AND provider='roblox'", req.user.id);
    if (!identity || !/^\d+$/.test(identity.provider_user_id)) throw new HttpError(403, 'Connect a valid Roblox account before publishing decals.');
    if (!get('SELECT 1 FROM roblox_oauth_tokens WHERE user_id=?', req.user.id)) throw new HttpError(403, 'Grant Roblox publishing permission from Account before publishing decals.');
    const project = get('SELECT * FROM projects WHERE public_id=? AND owner_id=?', String(req.body.projectId || ''), req.user.id);
    if (!project) throw new HttpError(404, 'Project not found');
    const data = JSON.parse(project.data);
    const content = inspectProject(data, project.name, req.body.title);
    if (content.violation) {
      const recorded = addStrike(req.user.id, content.violation);
      throw new HttpError(422, content.violation, recorded);
    }
    if (req.body.rightsConfirmed !== true) throw new HttpError(400, 'Confirm that you own or have permission to publish every part of this artwork.');
    if (!Array.isArray(req.body.sections) || !req.body.sections.length || req.body.sections.length > MAX_SECTIONS) {
      throw new HttpError(400, `Choose between 1 and ${MAX_SECTIONS} non-empty decal sections.`);
    }
    if (!imageModeration.isAvailable()) {
      return res.status(503).json({ error: imageModeration.unavailableMessage });
    }
    if (get("SELECT 1 FROM roblox_decal_jobs WHERE status IN ('queued','running')")) {
      throw new HttpError(429, 'Another Roblox decal publishing job is already running. Try again when it finishes.');
    }
    const seen = new Set(); const validated = []; let totalBytes = 0;
    for (const item of req.body.sections) {
      const key = String(item.key || '');
      if (seen.has(key)) throw new HttpError(400, 'A decal section was selected more than once.');
      seen.add(key);
      const section = data.sections && data.sections[key];
      if (!section) throw new HttpError(400, `Unknown decal section "${key}".`);
      const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(item.png || ''));
      if (!match) throw new HttpError(400, `${section.label || 'Section'} was not rendered as a PNG.`);
      const image = Buffer.from(match[1], 'base64');
      if (!image.length || image.length > MAX_ASSET_BYTES) throw new HttpError(400, `${section.label || 'Section'} must be a non-empty PNG no larger than 12 MB.`);
      totalBytes += image.length;
      if (totalBytes > MAX_TOTAL_ASSET_BYTES) throw new HttpError(413, 'The selected decals exceed the 24 MB publishing limit.');
      const normalised = await imaging.normaliseExport(image, section.width, section.height);
      const metadata = await imaging.inspect(normalised.buffer, { allow: ['png'] });
      if (metadata.width > 8000 || metadata.height > 8000) throw new HttpError(400, 'Roblox decal images must be no larger than 8000 × 8000 pixels.');
      let scan;
      try { scan = await imageModeration.scanBuffer(normalised.buffer); } catch (error) {
        if (error instanceof imageModeration.ModerationUnavailableError) return res.status(503).json({ error: error.message });
        throw error;
      }
      if (scan.verdict !== 'safe') {
        const recorded = addStrike(req.user.id, scan.reason);
        throw new HttpError(422, scan.reason, recorded);
      }
      validated.push({ key, label: String(section.label || key).slice(0, 80), buffer: normalised.buffer });
    }

    const id = token(18);
    const folder = path.join(config.dirs.robloxPublishing, id);
    fs.mkdirSync(folder, { recursive: true });
    try {
      for (let i = 0; i < validated.length; i++) fs.writeFileSync(path.join(folder, `${i}.png`), validated[i].buffer, { flag: 'wx', mode: 0o600 });
      const sectionJobs = validated.map((section) => ({
        label: section.label,
        displayName: `${project.name} - ${section.label}`.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50),
      }));
      tx(() => {
        if (get("SELECT 1 FROM roblox_decal_jobs WHERE status IN ('queued','running')")) {
          throw new HttpError(429, 'Another Roblox decal publishing job is already running. Try again when it finishes.');
        }
        insert('INSERT INTO roblox_decal_jobs(id,user_id,project_id,title,status,total) VALUES(?,?,?,?,?,?)',
          id, req.user.id, project.public_id, project.name.slice(0, 80), 'queued', sectionJobs.length);
        addNotification(req.user.id, 'roblox-decal', 'Decal publishing started', `Roblox is processing ${sectionJobs.length} decal${sectionJobs.length === 1 ? '' : 's'}.`, { jobId: id });
      });
      setImmediate(() => runJob(id, req.user.id, identity.provider_user_id, sectionJobs));
    } catch (error) {
      try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* preserve the original error */ }
      throw error;
    }
    res.status(202).json({ jobId: id });
  });

  app.get('/api/roblox-decal-jobs', requireAccount, (req, res) => {
    const jobs = all('SELECT * FROM roblox_decal_jobs WHERE user_id=? ORDER BY created_at DESC LIMIT 20', req.user.id);
    res.json({ jobs: jobs.map(safeJob) });
  });

  app.get('/api/roblox-decal-jobs/:id', requireAccount, (req, res) => {
    const job = get('SELECT * FROM roblox_decal_jobs WHERE id=? AND user_id=?', req.params.id, req.user.id);
    if (!job) throw new HttpError(404, 'Publishing job not found.');
    res.json({ job: safeJob(job) });
  });

  app.get('/api/notifications', requireAccount, (req, res) => {
    const rows = all('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 50', req.user.id);
    res.json({ notifications: rows.map((row) => ({
      id: row.id, kind: row.kind, title: row.title, body: row.body,
      data: JSON.parse(row.data_json || '{}'), readAt: row.read_at, createdAt: row.created_at,
    })) });
  });

  app.post('/api/notifications/:id/read', requireAccount, (req, res) => {
    const result = run('UPDATE notifications SET read_at=? WHERE id=? AND user_id=? AND read_at IS NULL', now(), Number(req.params.id), req.user.id);
    if (!result.changes) throw new HttpError(404, 'Notification not found.');
    res.json({ ok: true });
  });
}

module.exports = { register, storeOAuthTokens, inspectProject, accessToken };
