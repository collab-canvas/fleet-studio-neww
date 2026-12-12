'use strict';
/**
 * Template source adapters. Each exposes:
 *   type                       'drive' | 'local'
 *   async probe()              -> { ok, detail }   (used by the admin "check source" button)
 *   async listVehicles()       -> { complete: boolean, vehicles: [{ sourceKey, name, category, files: [{ id, name, modifiedTime, size, md5 }] }] }
 *   async download(file)       -> Buffer
 *
 * Google Drive: uses the official Drive API v3 with an API key. That only works when the template folders are
 * shared as "anyone with the link". If Google refuses (403/404) we surface that as a failed sync - we never
 * scrape pages, bypass permissions or pretend a sync succeeded.
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const imaging = require('./imaging');

class SourceError extends Error {
  constructor(message, { code = 'source_error', status = 0 } = {}) { super(message); this.code = code; this.status = status; }
}

// Templates are normally PNG, but libraries also contain JPEG / WebP section images. All are accepted and stored as PNG.
const isPngName = (n) => /\.(png|jpe?g|webp)$/i.test(n);
const isGlbName = (n) => /\.glb$/i.test(n);
const asPngName = (n) => (/\.png$/i.test(n) ? n : /\.(jpe?g|webp)$/i.test(n) ? String(n).replace(/\.(jpe?g|webp)$/i, '.png') : `${n}.png`);
const isImageMime = (m) => /^image\/(png|jpeg|webp)$/.test(String(m || ''));
const { parseSection } = require('./sections');

/** Run fn over items with at most `limit` in flight (fn must handle its own errors). */
async function pool(items, limit, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (i < items.length) { const item = items[i++]; await fn(item); } }));
}

/**
 * Turn a crawled folder tree into vehicles.
 *  - a folder that directly holds images is a vehicle (its parent folder is the category)
 *  - a folder with NO images whose sub-folders are all named like sections (Left / Right / Front / Roof ...) is ONE vehicle,
 *    and each of those sub-folders contributes its images as sections. Without this rule every section folder became its own
 *    bogus "vehicle" and the real vehicle never appeared.
 * folders: Map id -> { id, name, parentId, depth, files: [], models: [] }
 */
function groupFolders(folders) {
  const out = []; const merged = new Set();
  const kids = new Map();
  for (const f of folders.values()) { if (f.parentId && folders.has(f.parentId)) { if (!kids.has(f.parentId)) kids.set(f.parentId, []); kids.get(f.parentId).push(f); } }
  const catOf = (f) => { const par = f.parentId && folders.get(f.parentId); return f.depth <= 1 || !par ? 'Vehicles' : par.name || 'Vehicles'; };
  for (const p of folders.values()) {
    if (p.files.length) continue;
    const cands = (kids.get(p.id) || []).filter((c) => c.files.length);
    if (!cands.length) continue;
    if (!cands.every((c) => parseSection(c.name).role !== 'other')) continue;
    // none of the section folders may themselves contain further vehicle folders
    if (cands.some((c) => (kids.get(c.id) || []).some((k) => k.files.length))) continue;
    const files = []; const models = [...p.models];
    for (const c of cands) {
      merged.add(c.id); models.push(...c.models);
      for (const f of c.files) files.push({ ...f, name: asPngName(c.files.length === 1 ? c.name : `${c.name} - ${f.name.replace(/\.[^.]+$/, '')}`) });
    }
    out.push({ sourceKey: p.id, name: p.name, category: catOf(p), files, models });
    merged.add(p.id);
  }
  for (const f of folders.values()) {
    if (merged.has(f.id) || !f.files.length) continue;
    out.push({ sourceKey: f.id, name: f.name, category: catOf(f), files: f.files.map((x) => ({ ...x, name: asPngName(x.name) })), models: f.models });
  }
  return out;
}

/** Accepts folder ids or full Drive URLs (".../folders/<id>?usp=sharing", "...?id=<id>"), separated by commas/spaces/newlines. */
function parseFolderIds(input) {
  const out = [];
  for (const part of String(input || '').split(/[\s,]+/).filter(Boolean)) {
    const m = part.match(/\/folders\/([A-Za-z0-9_-]{10,})/) || part.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
    const id = m ? m[1] : (/^[A-Za-z0-9_-]+$/.test(part) ? part : '');
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';

// ---------------------------------------------------------------- Google Drive
function driveAdapter(opts = {}) {
  const base = opts.apiBase || config.sync.driveApiBase;
  const key = opts.apiKey || config.sync.googleApiKey;
  const rootIds = parseFolderIds(opts.rootFolderId !== undefined ? opts.rootFolderId : config.sync.driveFolderId);
  const rootId = rootIds[0] || '';
  const MAX_DEPTH = 5;

  async function api(pathAndQuery, { raw = false } = {}) {
    const url = `${base}${pathAndQuery}${pathAndQuery.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 60000);
    let r;
    try { r = await fetch(url, { signal: ctl.signal }); } catch (e) { throw new SourceError(`Could not reach the Google Drive API (${e.name === 'AbortError' ? 'timeout' : 'network error'})`, { code: 'network' }); } finally { clearTimeout(timer); }
    if (!r.ok) {
      let reason = '';
      try { const j = await r.json(); reason = j && j.error && (j.error.message || (j.error.errors && j.error.errors[0] && j.error.errors[0].reason)) || ''; } catch { /* ignore */ }
      if (r.status === 403 || r.status === 404) throw new SourceError(`Google Drive refused access (HTTP ${r.status}${reason ? ': ' + reason : ''}). The folder is probably not shared as "anyone with the link", the folder id is wrong, or the API key lacks the Drive API. Use the admin import fallback instead.`, { code: 'access_denied', status: r.status });
      if (r.status === 400) throw new SourceError(`Google Drive rejected the request (HTTP 400${reason ? ': ' + reason : ''}). Check GOOGLE_API_KEY and TEMPLATE_DRIVE_FOLDER_ID.`, { code: 'bad_request', status: 400 });
      throw new SourceError(`Google Drive error HTTP ${r.status}`, { code: 'http', status: r.status });
    }
    return raw ? r : r.json();
  }

  async function listChildren(folderId) {
    const out = []; let pageToken = '';
    do {
      const q = encodeURIComponent(`'${folderId.replace(/'/g, '')}' in parents and trashed = false`);
      const fields = encodeURIComponent('nextPageToken, files(id,name,mimeType,modifiedTime,size,md5Checksum,shortcutDetails(targetId,targetMimeType))');
      const j = await api(`/files?q=${q}&fields=${fields}&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''}`);
      // Official libraries often use shortcuts: treat a shortcut as the thing it points to.
      for (const f of j.files || []) {
        if (f.mimeType === SHORTCUT && f.shortcutDetails && f.shortcutDetails.targetId) out.push({ ...f, id: f.shortcutDetails.targetId, mimeType: f.shortcutDetails.targetMimeType || '' });
        else if (f.mimeType !== SHORTCUT) out.push(f);
      }
      pageToken = j.nextPageToken || '';
    } while (pageToken);
    return out;
  }

  const adapter = {
    type: 'drive',
    configured: !!(key && rootId),
    async probe() {
      if (!key || !rootId) return { ok: false, detail: 'GOOGLE_API_KEY and TEMPLATE_DRIVE_FOLDER_ID are not both set.' };
      try {
        const parts = [];
        for (const id of rootIds) {
          const meta = await api(`/files/${encodeURIComponent(id)}?fields=id,name,mimeType&supportsAllDrives=true`);
          const kids = await listChildren(id);
          parts.push(`"${meta.name}" (${kids.length} entries at top level)`);
        }
        return { ok: true, detail: `Readable via the Drive API: ${parts.join(', ')}.` };
      } catch (e) { return { ok: false, detail: e.message }; }
    },
    async listVehicles({ onProgress } = {}) {
      if (!key || !rootId) throw new SourceError('Drive source is not configured (GOOGLE_API_KEY / TEMPLATE_DRIVE_FOLDER_ID missing).', { code: 'not_configured' });
      const folders = new Map(); const errors = []; let scanned = 0; const seen = new Set();
      // Retry transient failures (network, 429, 5xx) so one hiccup does not hide a whole folder of vehicles.
      const listRetry = async (id) => {
        for (let attempt = 0; ; attempt++) {
          try { return await listChildren(id); } catch (e) {
            const transient = e.code === 'network' || e.status === 429 || e.status >= 500;
            if (!transient || attempt >= 3) throw e;
            await new Promise((r) => setTimeout(r, 600 * (attempt + 1) ** 2));
          }
        }
      };
      let level = [];
      for (const id of rootIds) {
        const rootMeta = await api(`/files/${encodeURIComponent(id)}?fields=id,name&supportsAllDrives=true`);
        level.push({ id, name: rootMeta.name, parentId: null, depth: 0 });
      }
      // Breadth-first, several folders at a time: the library has hundreds of folders and listing them one by one took minutes.
      while (level.length) {
        const next = [];
        await pool(level, 6, async (f) => {
          if (seen.has(f.id)) return; seen.add(f.id);
          let kids;
          try { kids = await listRetry(f.id); } catch (e) { errors.push({ id: f.id, name: f.name, message: e.message, code: e.code }); return; }
          scanned++; if (onProgress && scanned % 10 === 0) onProgress(`scanned ${scanned} Drive folders...`);
          const imgs = kids.filter((k) => k.mimeType !== FOLDER && (isPngName(k.name) || isImageMime(k.mimeType)));
          const glbs = kids.filter((k) => k.mimeType !== FOLDER && isGlbName(k.name));
          const meta = (k) => ({ id: k.id, name: k.name, modifiedTime: k.modifiedTime || null, size: k.size ? Number(k.size) : null, md5: k.md5Checksum || null });
          folders.set(f.id, { id: f.id, name: f.name, parentId: f.parentId, depth: f.depth, files: imgs.map(meta), models: glbs.map(meta) });
          if (f.depth < MAX_DEPTH) for (const sub of kids.filter((k) => k.mimeType === FOLDER)) next.push({ id: sub.id, name: sub.name, parentId: f.id, depth: f.depth + 1 });
        });
        level = next;
      }
      const vehicles = groupFolders(folders);
      // Folders that could not be read are reported; if nothing at all could be read, the sync fails honestly.
      if (errors.length && !folders.size) throw new SourceError(errors[0].message, { code: errors[0].code || 'access_denied' });
      return { complete: errors.length === 0, vehicles, errors };
    },
    /** Stream a (large) file straight to disk: a 80 MB .glb never has to fit in memory. */
    async downloadToFile(file, destPath) {
      const r = await api(`/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`, { raw: true });
      const ct = String(r.headers.get('content-type') || '');
      if (ct.includes('text/html')) throw new SourceError('Drive returned a web page instead of the file (permission or virus-scan interstitial).', { code: 'access_denied' });
      const limit = isGlbName(file.name || '') ? config.sync.maxModelBytes : config.sync.maxFileBytes;
      const declared = Number(r.headers.get('content-length')) || file.size || 0;
      if (declared > limit) { try { await r.body.cancel(); } catch { /* ignore */ } throw new SourceError(`File exceeds the ${Math.round(limit / 1048576)}MB limit`, { code: 'too_large' }); }
      let bytes = 0;
      const { Readable, Transform } = require('stream');
      const { pipeline: pipe } = require('stream/promises');
      const cap = new Transform({ transform(chunk, enc, cb) { bytes += chunk.length; if (bytes > limit) return cb(new SourceError('File exceeds the size limit', { code: 'too_large' })); cb(null, chunk); } });
      try { await pipe(Readable.fromWeb(r.body), cap, fs.createWriteStream(destPath)); } catch (e) { try { fs.unlinkSync(destPath); } catch { /* ignore */ } throw e; }
      return bytes;
    },
    async download(file) {
      const r = await api(`/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`, { raw: true });
      const ct = String(r.headers.get('content-type') || '');
      if (ct.includes('text/html')) throw new SourceError('Drive returned a web page instead of the file (permission or virus-scan interstitial).', { code: 'access_denied' });
      const declared = Number(r.headers.get('content-length')) || file.size || 0;
      if (declared > (isGlbName(file.name || '') ? config.sync.maxModelBytes : config.sync.maxFileBytes)) throw new SourceError(`File exceeds the ${Math.round(config.sync.maxFileBytes / 1048576)}MB limit`, { code: 'too_large' });
      const limit = isGlbName(file.name || '') ? config.sync.maxModelBytes : config.sync.maxFileBytes;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > limit) throw new SourceError('File exceeds the size limit', { code: 'too_large' });
      return buf;
    },
  };
  return adapter;
}

// ---------------------------------------------------------------- Local inbox (admin fallback)
/** DATA_DIR/import-inbox/<Category>/<Vehicle>/<Section>.png  (or <Vehicle>/<Section>.png for no category) */
function localAdapter(dir = config.dirs.inbox) {
  function crawl() {
    const folders = new Map();
    (function walk(abs, rel, depth, parentId) {
      let entries = [];
      try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
      const id = `local:${rel}`; const parts = rel.split('/').filter(Boolean);
      const meta = (e) => { const st = fs.statSync(path.join(abs, e.name)); return { id: `local:${rel}/${e.name}`, name: e.name, modifiedTime: st.mtime.toISOString(), size: st.size, md5: null, _abs: path.join(abs, e.name) }; };
      folders.set(id, {
        id, name: parts[parts.length - 1] || 'Vehicle', parentId: parentId, depth,
        files: entries.filter((e) => e.isFile() && isPngName(e.name)).map(meta),
        models: entries.filter((e) => e.isFile() && isGlbName(e.name)).map(meta),
      });
      if (depth < 5) for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.')) walk(path.join(abs, e.name), rel ? `${rel}/${e.name}` : e.name, depth + 1, id);
    })(dir, '', 0, null);
    return groupFolders(folders).map((v) => ({ ...v, category: v.category === 'Vehicles' ? 'Uncategorised' : v.category }));
  }
  return {
    type: 'local', configured: true,
    async probe() {
      const v = crawl();
      return { ok: true, detail: v.length ? `Inbox ${path.relative(config.root, dir) || dir} contains ${v.length} vehicle folder(s).` : `Inbox is empty. Place PNGs in ${path.relative(config.root, dir) || dir}/<Category>/<Vehicle>/<Section>.png` };
    },
    async listVehicles() { return { complete: true, vehicles: crawl() }; },
    async downloadToFile(file, destPath) {
      if (!file._abs || !path.resolve(file._abs).startsWith(path.resolve(dir))) throw new SourceError('Invalid local path');
      const st = fs.statSync(file._abs);
      if (st.size > (isGlbName(file.name || '') ? config.sync.maxModelBytes : config.sync.maxFileBytes)) throw new SourceError('File exceeds the size limit', { code: 'too_large' });
      fs.copyFileSync(file._abs, destPath);
      return st.size;
    },
    async download(file) {
      if (!file._abs || !path.resolve(file._abs).startsWith(path.resolve(dir))) throw new SourceError('Invalid local path');
      const st = fs.statSync(file._abs);
      if (st.size > (isGlbName(file.name || '') ? config.sync.maxModelBytes : config.sync.maxFileBytes)) throw new SourceError('File exceeds the size limit', { code: 'too_large' });
      return fs.readFileSync(file._abs);
    },
  };
}

function pickSource() {
  const mode = config.sync.source;
  const driveReady = !!(config.sync.googleApiKey && parseFolderIds(config.sync.driveFolderId).length);
  if (mode === 'drive' || (mode === 'auto' && driveReady)) return driveAdapter();
  return localAdapter();
}

module.exports = { groupFolders, parseFolderIds, driveAdapter, localAdapter, pickSource, SourceError };
