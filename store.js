'use strict';
/** Versioned template storage shared by the sync engine and the admin importer. Old versions are never deleted. */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { get, all, run, insert, tx, now } = require('./db');
const imaging = require('./imaging');
const { parseSection, slugify } = require('./sections');

let thumbBacklog = 0;

// /api/vehicles is requested by every visitor (and re-polled during a sync); the serialised library is cached for a few seconds
// and dropped as soon as anything changes.
let libraryCache = null;
function invalidateLibrary() { libraryCache = null; }
function cachedLibrary(build) {
  const t = Date.now();
  if (libraryCache && t - libraryCache.at < 5000) return libraryCache.body;
  const body = build();
  libraryCache = { at: t, body };
  return body;
}

function uniqueVehicleSlug(name) {
  const base = slugify(name) || 'vehicle'; let slug = base; let i = 2;
  while (get('SELECT 1 FROM vehicles WHERE slug = ?', slug)) slug = `${base}-${i++}`;
  return slug;
}

function upsertVehicle({ sourceKey, sourceType, name, category, isDemo = 0 }) {
  let v = sourceKey ? get('SELECT * FROM vehicles WHERE source_key = ?', sourceKey) : null;
  if (v) {
    // The source is authoritative for the name/category unless an admin renamed the vehicle in FleetStudio.
    // A vehicle that vanished from the source comes back automatically if it reappears. A vehicle an admin removed
    // ('disabled') is never brought back by the sync: only an admin can restore it.
    if (v.status === 'removed') run("UPDATE vehicles SET status = 'pending' WHERE id = ?", v.id);
    return { vehicle: get('SELECT * FROM vehicles WHERE id = ?', v.id), created: false };
  }
  const id = insert('INSERT INTO vehicles(slug, name, category, source_key, source_type, status, is_demo) VALUES (?,?,?,?,?,?,?)',
    uniqueVehicleSlug(name), String(name).slice(0, 80), String(category || 'Uncategorised').slice(0, 60), sourceKey || null, sourceType, 'pending', isDemo);
  return { vehicle: get('SELECT * FROM vehicles WHERE id = ?', id), created: true };
}

function templateDir(vehicleId, templateId) {
  const d = path.join(config.dirs.templates, String(vehicleId), String(templateId));
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/**
 * Register a downloaded/imported template file.
 * Returns { action: 'created' | 'updated' | 'unchanged', templateId, versionId }.
 * Throws ImageError when the file is not a valid PNG - nothing is written in that case.
 */
async function upsertTemplateFile({ vehicleId, sourceFileId, filename, buffer, sourceModified = null, sourceMd5 = null }) {
  // Decoding is the memory-hungry part: one template at a time, and only when the process has room (see memguard.js).
  // JPEG / WebP templates are stored as PNG (and keep a .png filename so exports stay consistent)
  filename = String(filename).replace(/\.(jpe?g|webp)$/i, '.png');
  const { info, sha, bbox } = await imaging.ingest(async () => {
    buffer = await imaging.toPngBuffer(buffer);
    const info = await imaging.inspect(buffer, { allow: ['png'] });
    return { info, sha: imaging.sha256(buffer), bbox: await imaging.detectContentBox(buffer) };
  });
  let tpl = get('SELECT * FROM vehicle_templates WHERE vehicle_id = ? AND source_file_id = ?', vehicleId, sourceFileId);
  let action = 'created';

  if (tpl) {
    const cur = tpl.current_version_id ? get('SELECT * FROM template_versions WHERE id = ?', tpl.current_version_id) : null;
    if (cur && cur.sha256 === sha) {
      run('UPDATE template_versions SET source_modified = COALESCE(?, source_modified), source_md5 = COALESCE(?, source_md5) WHERE id = ?', sourceModified, sourceMd5, cur.id);
      if (tpl.status === 'removed') run("UPDATE vehicle_templates SET status = 'active' WHERE id = ?", tpl.id);
      return { action: 'unchanged', templateId: tpl.id, versionId: cur.id };
    }
    action = 'updated';
  } else {
    const parsed = parseSection(filename);
    let key = parsed.key; let n = 2;
    while (get('SELECT 1 FROM vehicle_templates WHERE vehicle_id = ? AND section_key = ?', vehicleId, key)) key = `${parsed.key}-${n++}`;
    const tid = insert('INSERT INTO vehicle_templates(vehicle_id, source_file_id, section_key, section_label, role, original_filename, status) VALUES (?,?,?,?,?,?,?)',
      vehicleId, sourceFileId, key, parsed.label, parsed.role, filename, 'pending');
    tpl = get('SELECT * FROM vehicle_templates WHERE id = ?', tid);
  }

  const next = (get('SELECT MAX(version) m FROM template_versions WHERE template_id = ?', tpl.id).m || 0) + 1;
  const dir = templateDir(vehicleId, tpl.id);
  const rel = path.relative(config.dataDir, path.join(dir, `v${next}.png`));
  fs.writeFileSync(path.join(config.dataDir, rel), buffer);

  const versionId = tx(() => {
    run('UPDATE template_versions SET is_current = 0 WHERE template_id = ?', tpl.id);
    const vid = insert(
      `INSERT INTO template_versions(template_id, version, file_path, sha256, size_bytes, width, height, source_modified, source_md5, bbox_x, bbox_y, bbox_w, bbox_h, is_current)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1)`,
      tpl.id, next, rel, sha, buffer.length, info.width, info.height, sourceModified, sourceMd5, bbox.x, bbox.y, bbox.w, bbox.h);
    run("UPDATE vehicle_templates SET current_version_id = ?, status = 'active', original_filename = ? WHERE id = ?", vid, filename, tpl.id);
    run('UPDATE vehicles SET template_version = template_version + 1, last_updated_at = ? WHERE id = ?', now(), vehicleId);
    return vid;
  });
  // Warm the editor's section thumbnail in the background so the first visitor does not wait for it. It reads the saved
  // file when its turn comes (the downloaded buffer is not kept alive in a queue) and is skipped when many are waiting:
  // the thumbnail route builds a missing one on demand.
  invalidateLibrary();
  buffer = null;
  if (thumbBacklog < 4) {
    thumbBacklog++;
    imaging.makeThumbnail(path.join(config.dataDir, rel), path.join(config.dirs.thumbs, `tv-${versionId}.webp`), 360).catch(() => { /* generated on demand instead */ }).finally(() => { thumbBacklog--; });
  }
  return { action, templateId: tpl.id, versionId };
}

/** After validation, make a pending vehicle available and (re)generate its preview image. */
async function finalizeVehicle(vehicleId) {
  const v = get('SELECT * FROM vehicles WHERE id = ?', vehicleId);
  if (!v) return null;
  const first = all(
    `SELECT t.*, tv.file_path FROM vehicle_templates t JOIN template_versions tv ON tv.id = t.current_version_id
     WHERE t.vehicle_id = ? AND t.status = 'active' ORDER BY CASE t.role WHEN 'left' THEN 0 WHEN 'front' THEN 1 WHEN 'right' THEN 2 ELSE 3 END, t.id`, vehicleId)[0];
  if (!first) return v;
  const previewRel = path.join('thumbs', `vehicle-${vehicleId}.webp`);
  try {
    await imaging.makeThumbnail(path.join(config.dataDir, first.file_path), path.join(config.dataDir, previewRel));
    run('UPDATE vehicles SET preview_path = ? WHERE id = ?', previewRel, vehicleId);
  } catch { /* preview is optional */ }
  // Found and has at least one template: it goes live on its own. (Admin-removed vehicles are 'disabled' and stay that way.)
  if (v.status === 'pending') run("UPDATE vehicles SET status = 'active' WHERE id = ?", vehicleId);
  invalidateLibrary();
  return get('SELECT * FROM vehicles WHERE id = ?', vehicleId);
}

function markTemplateRemoved(templateId) {
  invalidateLibrary();
  run("UPDATE vehicle_templates SET status = 'removed' WHERE id = ? AND status != 'removed'", templateId);
}

function serializeSection(t, v) {
  return {
    templateId: t.id, key: t.section_key, label: t.section_label, role: t.role, filename: t.original_filename, status: t.status,
    versionId: v.id, version: v.version, width: v.width, height: v.height, sha256: v.sha256,
    bbox: v.bbox_w ? { x: v.bbox_x, y: v.bbox_y, w: v.bbox_w, h: v.bbox_h } : { x: 0, y: 0, w: v.width, h: v.height },
    imageUrl: `/api/template-versions/${v.id}/image`, updatedAt: v.created_at,
  };
}

const SECTION_SQL = `SELECT t.vehicle_id vehicle_id, t.id tid, t.section_key, t.section_label, t.role, t.original_filename, t.status, t.sort_order,
            tv.id vid, tv.version, tv.width, tv.height, tv.sha256, tv.bbox_x, tv.bbox_y, tv.bbox_w, tv.bbox_h, tv.created_at
     FROM vehicle_templates t JOIN template_versions tv ON tv.id = t.current_version_id`;

function rowToSection(r) {
  return serializeSection(
    { id: r.tid, section_key: r.section_key, section_label: r.section_label, role: r.role, original_filename: r.original_filename, status: r.status },
    { id: r.vid, version: r.version, width: r.width, height: r.height, sha256: r.sha256, bbox_x: r.bbox_x, bbox_y: r.bbox_y, bbox_w: r.bbox_w, bbox_h: r.bbox_h, created_at: r.created_at },
  );
}
function sortRows(rows) {
  const { sortSections } = require('./sections');
  return sortSections(rows.map((r) => ({ role: r.role, number: (r.section_label.match(/(\d+)\s*$/) || [0, 0])[1] * 1, label: r.section_label, _row: r }))).map(({ _row }) => _row);
}

function vehicleSections(vehicleId, { includeInactive = false } = {}) {
  const rows = all(`${SECTION_SQL} WHERE t.vehicle_id = ? ${includeInactive ? '' : "AND t.status = 'active'"}`, vehicleId);
  return sortRows(rows).map(rowToSection);
}

/** Sections of many vehicles in a handful of queries (the gallery used to run two queries per vehicle). */
function sectionsForVehicles(ids) {
  const out = new Map(ids.map((id) => [id, []]));
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    const rows = all(`${SECTION_SQL} WHERE t.status = 'active' AND t.vehicle_id IN (${chunk.map(() => '?').join(',')})`, ...chunk);
    const byV = new Map();
    for (const r of rows) { if (!byV.has(r.vehicle_id)) byV.set(r.vehicle_id, []); byV.get(r.vehicle_id).push(r); }
    for (const [vid, list] of byV) out.set(vid, sortRows(list).map(rowToSection));
  }
  return out;
}

function serializeVehicle(v, { sections = false, includeInactive = false, preloaded = null } = {}) {
  const secs = preloaded || (sections ? vehicleSections(v.id, { includeInactive }) : null);
  const count = secs && !includeInactive ? secs.length : get("SELECT COUNT(*) c FROM vehicle_templates WHERE vehicle_id = ? AND status = 'active'", v.id).c;
  const firstSec = secs && secs[0];
  const out = {
    id: v.id, slug: v.slug, name: v.name, category: v.category, status: v.status, isDemo: !!v.is_demo,
    // Always give the gallery an image URL when there are templates: the preview route builds a missing thumbnail on demand.
    previewUrl: v.preview_path || count ? `/api/vehicles/${v.slug}/preview?v=${v.template_version}` : null,
    thumbUrl: firstSec ? `/api/template-versions/${firstSec.versionId}/thumb` : null,
    templateVersion: v.template_version, lastUpdatedAt: v.last_updated_at, modelKey: v.model_key || null,
    sectionCount: count,
  };
  if (v.mapping_json) { try { out.mapping = JSON.parse(v.mapping_json); } catch { /* ignore */ } }
  if (sections) out.sections = secs;
  return out;
}

function serializeVehicles(rows, { sections = true } = {}) {
  const map = sectionsForVehicles(rows.map((r) => r.id));
  return rows.map((v) => serializeVehicle(v, { sections, preloaded: map.get(v.id) || [] }));
}

module.exports = { invalidateLibrary, cachedLibrary, serializeVehicles, sectionsForVehicles, upsertVehicle, upsertTemplateFile, finalizeVehicle, markTemplateRemoved, vehicleSections, serializeVehicle, serializeSection, uniqueVehicleSlug };
