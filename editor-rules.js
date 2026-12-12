/* FleetStudio Lines: a vector line-spacing ("ruled paper") tool for the car, plus a Battenburg band builder.
 * Generates evenly spaced white (or any colour) lines across the car body, a band, or the selected object: choose the spacing, thickness,
 * direction or angle, lines per set, dashes and an optional bow so the lines follow the shoulder line. Lines are ONE vector path, stay
 * sharp at the template's full export size, and are clipped to the detected car outline.
 * The Battenburg builder makes the British police check band (two rows of alternating colour cells) with white rule lines between
 * the cells and along the top and bottom edges, like the white lines on a UK police livery. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const guard = () => { if (ED.readOnly) { FS.toast('This design is read-only', 'err'); return true; } return false; };
  ED.PROPS.push('fsRules');

  const R = { dir: 'h', angle: 20, area: 'body', bandTop: 40, bandH: 30, spacing: 60, thickness: 8, count: 0, perSet: 1, setGap: 6, offset: 0, color: '#ffffff', opacity: 100, cap: 'butt', dash: 'solid', bow: 0, clip: true, snap: false, obj: null };
  const B = { cells: 14, rows: 2, c1: '#1b4faf', c2: '#9be000', top: 42, height: 24, edge: true, edgeW: 7, sep: true, sepW: 5, line: '#ffffff', clip: true };
  ED.rules = R; ED.batt = B;

  // ------------------------------------------------------------------ geometry
  function clipSeg(a, b, box) {
    let t0 = 0; let t1 = 1; const dx = b.x - a.x; const dy = b.y - a.y;
    const test = (p, q) => { if (p === 0) return q >= 0; const r = q / p; if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; } return true; };
    if (test(-dx, a.x - box.x) && test(dx, box.x + box.w - a.x) && test(-dy, a.y - box.y) && test(dy, box.y + box.h - a.y)) return [{ x: a.x + t0 * dx, y: a.y + t0 * dy }, { x: a.x + t1 * dx, y: a.y + t1 * dy }];
    return null;
  }
  /** Path data for the lines described by p inside box. */
  function lineData(box, p) {
    const ang = (p.dir === 'h' ? 0 : p.dir === 'v' ? 90 : p.angle) * Math.PI / 180; const d = { x: Math.cos(ang), y: Math.sin(ang) }; const n = { x: -d.y, y: d.x };
    const cx = box.x + box.w / 2; const cy = box.y + box.h / 2; const L = Math.hypot(box.w, box.h) + 4; const ext = (Math.abs(n.x) * box.w + Math.abs(n.y) * box.h) / 2;
    const step = Math.max(1, p.spacing); const inner = p.thickness + p.setGap; const setSpan = (p.perSet - 1) * inner;
    const bases = [];
    if (p.count > 0) for (let i = 0; i < p.count; i++) bases.push((i - (p.count - 1) / 2) * step + p.offset);
    else { const start = -ext + p.thickness / 2 + (((p.offset % step) + step) % step); for (let v = start; v <= ext - p.thickness / 2 + 0.01; v += step) bases.push(v); }
    const bowH = (p.bow / 100) * ext; const segs = p.bow ? 56 : 1; const out = []; const f = (v) => +v.toFixed(2);
    for (const base of bases) for (let j = 0; j < p.perSet; j++) {
      const pos = base + j * inner - setSpan / 2; let cur = null;
      const pt = (t) => { const u = t / (L / 2); const off = pos + (bowH ? bowH * (1 - u * u) : 0); return { x: cx + d.x * t + n.x * off, y: cy + d.y * t + n.y * off }; };
      let prev = pt(-L / 2);
      for (let s = 1; s <= segs; s++) {
        const next = pt(-L / 2 + L * s / segs); const c = clipSeg(prev, next, box); prev = next;
        if (!c) { if (cur) { out.push(cur); cur = null; } continue; }
        if (cur && Math.hypot(cur[cur.length - 1].x - c[0].x, cur[cur.length - 1].y - c[0].y) < 1e-3) cur.push(c[1]); else { if (cur) out.push(cur); cur = [c[0], c[1]]; }
      }
      if (cur) out.push(cur);
    }
    return out.map((pl) => `M ${pl.map((q) => `${f(q.x)} ${f(q.y)}`).join(' L ')}`).join(' ');
  }
  const dashFor = (p) => (p.dash === 'dashed' ? [p.thickness * 4, p.thickness * 2.5] : p.dash === 'dotted' ? [0.01, p.thickness * 2] : null);

  async function areaBox(p, key) {
    const s = ED.data.sections[key]; const sil = await ED.silhouette(s.versionId); const b = sil.body;
    if (p.area === 'selection') { const a = ED.active(); if (a && !a.fsRules) { const r = a.getBoundingRect(true, true); return { box: { x: r.left, y: r.top, w: r.width, h: r.height }, sil }; } }
    if (p.area === 'band') return { box: { x: b.x, y: b.y + b.h * p.bandTop / 100, w: b.w, h: Math.max(2, b.h * p.bandH / 100) }, sil };
    return { box: { ...b }, sil };
  }
  async function makeRules(p, key) {
    const { box, sil } = await areaBox(p, key); const s = ED.data.sections[key];
    const d = lineData(box, p); if (!d) return null;
    const o = new fabric.Path(d, { fill: 'rgba(0,0,0,0)', stroke: p.color, strokeWidth: p.thickness, strokeLineCap: p.cap, strokeLineJoin: 'round', strokeDashArray: dashFor(p), strokeUniform: true, opacity: p.opacity / 100, objectCaching: false, name: 'Rule lines', fsKind: 'rules' });
    o.set('fsRules', { dir: p.dir, angle: p.angle, area: p.area, bandTop: p.bandTop, bandH: p.bandH, spacing: p.spacing, thickness: p.thickness, count: p.count, perSet: p.perSet, setGap: p.setGap, offset: p.offset, color: p.color, opacity: p.opacity, cap: p.cap, dash: p.dash, bow: p.bow, clip: p.clip });
    if (p.clip) o.clipPath = ED.silhouetteClip(sil, s.width, s.height);
    return o;
  }

  // ------------------------------------------------------------------ live preview
  let token = 0; let timer = null;
  async function regen({ commit = false } = {}) {
    if (guard()) return; const my = ++token; const c = ED.canvas;
    const o = await makeRules(R, ED.activeKey); if (my !== token || !o) return;
    const old = R.obj && c.getObjects().includes(R.obj) ? R.obj : null;
    ED.loading = true;
    if (old) { const i = c.getObjects().indexOf(old); const wasActive = ED.active() === old; c.remove(old); c.insertAt(o, i, false); if (wasActive) c.setActiveObject(o); } else { c.add(o); }
    ED.loading = false; R.obj = o; c.requestRenderAll();
    if (commit) { ED.commit(); ED.emit('objects'); }
  }
  const soon = (commit) => { clearTimeout(timer); timer = setTimeout(() => regen({ commit }), commit ? 0 : 60); };

  // adopt the settings of a selected rule-line object so it can be re-spaced
  ED.on('selection', () => {
    const a = ED.active();
    if (a && a.fsRules && ED.activeList().length === 1) { Object.assign(R, a.fsRules, { obj: a }); if (ED.panelState && ED.panelState.tab === 'rules' && !$('#panel').contains(document.activeElement)) ED.renderPanel(); }
  });
  ED.on('section', () => { R.obj = null; });

  /** put the same rule lines on every section (each fitted to its own car body) */
  ED.rulesAll = async ({ sides = false } = {}) => {
    if (guard()) return; const cur = ED.activeKey; ED.storeActive(); let n = 0;
    const keep = R.obj; R.obj = null;
    try {
      for (const k of ED.data.sectionOrder) {
        if (sides && !['left', 'right'].includes(ED.data.sections[k].role)) continue;
        await ED.loadSection(k); const o = await makeRules(R, k); if (!o) continue; ED.canvas.add(o); ED.commit(); n++;
      }
    } finally { await ED.loadSection(cur); R.obj = null; }
    ED.markDirty(); FS.toast(`Added rule lines to ${n} section${n === 1 ? '' : 's'}`, 'ok'); void keep;
  };
  ED.removeRules = async () => {
    if (guard()) return; const cur = ED.activeKey; ED.storeActive(); let n = 0;
    for (const k of ED.data.sectionOrder) { const objs = ED.data.sections[k].canvas.objects; const keep = objs.filter((o) => !(o.fsKind === 'rules')); n += objs.length - keep.length; ED.data.sections[k].canvas.objects = keep; }
    ED.activeKey = null; R.obj = null; await ED.loadSection(cur); ED.histories = {}; ED.markDirty(); FS.toast(n ? `Removed ${n} line layer${n === 1 ? '' : 's'}` : 'Nothing to remove', n ? 'ok' : '');
  };

  // ------------------------------------------------------------------ Battenburg
  ED.addBattenburg = async (opts = {}, key = ED.activeKey) => {
    const b = { ...B, ...opts }; const s = ED.data.sections[key]; const sil = await ED.silhouette(s.versionId); const body = sil.body;
    const band = { x: body.x, y: body.y + body.h * b.top / 100, w: body.w, h: Math.max(8, body.h * b.height / 100) };
    const cw = band.w / b.cells; const ch = band.h / b.rows; const parts = [];
    for (let r = 0; r < b.rows; r++) for (let c = 0; c < b.cells; c++) {
      parts.push(new fabric.Rect({ left: band.x + c * cw, top: band.y + r * ch, width: cw, height: ch, fill: (r + c) % 2 ? b.c2 : b.c1, stroke: b.sep ? b.line : null, strokeWidth: b.sep ? b.sepW : 0, strokeUniform: true, paintFirst: 'fill', name: 'Check' }));
    }
    if (b.edge) { parts.push(new fabric.Rect({ left: band.x, top: band.y - b.edgeW - b.sepW / 2, width: band.w, height: b.edgeW, fill: b.line, name: 'Top rule' })); parts.push(new fabric.Rect({ left: band.x, top: band.y + band.h + b.sepW / 2, width: band.w, height: b.edgeW, fill: b.line, name: 'Bottom rule' })); }
    const g = new fabric.Group(parts, { name: 'Battenburg band', fsKind: 'rules', subTargetCheck: false });
    if (b.clip) g.clipPath = ED.silhouetteClip(sil, s.width, s.height);
    return g;
  };
  ED.battenburg = async ({ all = false } = {}) => {
    if (guard()) return;
    if (!all) { const g = await ED.addBattenburg(); ED.canvas.add(g); ED.canvas.setActiveObject(g); ED.canvas.requestRenderAll(); return; }
    const cur = ED.activeKey; ED.storeActive(); let n = 0;
    try { for (const k of ED.data.sectionOrder) { if (!['left', 'right'].includes(ED.data.sections[k].role)) continue; await ED.loadSection(k); const g = await ED.addBattenburg({}, k); ED.canvas.add(g); ED.commit(); n++; } } finally { await ED.loadSection(cur); }
    ED.markDirty(); FS.toast(`Battenburg band added to ${n} side section${n === 1 ? '' : 's'}`, 'ok');
  };

  // ------------------------------------------------------------------ panel
  const num = (id, label, min, max, v, unit = '', step = 1) => `<div class="rl-f"><label class="f">${label} <span class="dim" id="${id}-v">${v}${unit}</span></label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${v}"></div>`;
  ED.registerPanel({
    key: 'rules', label: 'Lines', after: 'stripes',
    svg: '<path d="M3 6h18M3 10h18M3 14h18M3 18h18"/><path d="M5 3v18" opacity=".45"/>',
    html: () => `<h3>Rule lines</h3><p class="small muted">Evenly spaced vector lines across the car, like ruled paper: the white lines on a police livery. They stay sharp at any size and stay inside the car outline. Change anything and the lines update live.</p>
      <div class="prop-group"><b>Direction</b>
        <div class="seg" id="rl-dir">${[['h', 'Horizontal'], ['v', 'Vertical'], ['a', 'Angled']].map(([k, l]) => `<button class="btn sm ${((R.dir === 'a' || R.dir === 'angle') ? 'a' : R.dir) === k ? 'active' : ''}" data-d="${k}">${l}</button>`).join('')}</div>
        <div id="rl-angw" class="${R.dir === 'a' || R.dir === 'angle' ? '' : 'hidden'}" style="margin-top:8px">${num('rl-ang', 'Angle', -90, 90, R.angle, '°')}</div>
        <div style="margin-top:8px"><label class="f">Where</label><select id="rl-area"><option value="body" ${R.area === 'body' ? 'selected' : ''}>Whole car body</option><option value="band" ${R.area === 'band' ? 'selected' : ''}>A band across the car</option><option value="selection" ${R.area === 'selection' ? 'selected' : ''}>The selected object's area</option></select></div>
        <div id="rl-bandw" class="${R.area === 'band' ? '' : 'hidden'}" style="margin-top:8px">${num('rl-bt', 'Band starts', 0, 95, R.bandTop, '%')}${num('rl-bh', 'Band height', 3, 100, R.bandH, '%')}</div></div>
      <div class="prop-group"><b>Spacing</b>
        ${num('rl-sp', 'Space between lines', 4, 400, R.spacing, ' px')}${num('rl-th', 'Line thickness', 1, 80, R.thickness, ' px')}${num('rl-ct', 'Number of lines (0 = fill the area)', 0, 60, R.count)}${num('rl-of', 'Shift', -200, 200, R.offset, ' px')}
        <div class="row" style="margin-top:6px"><label class="f opt grow"><input type="checkbox" id="rl-gs"> Match the grid size</label></div></div>
      <div class="prop-group"><b>Sets of lines</b>${num('rl-ps', 'Lines in each set', 1, 5, R.perSet)}${num('rl-sg', 'Gap inside a set', 0, 60, R.setGap, ' px')}</div>
      <div class="prop-group"><b>Style</b>
        <div class="row" style="align-items:end"><div class="grow"><label class="f">Colour</label><input type="color" id="rl-c" value="${R.color}"></div><div class="grow"><label class="f">Ends</label><select id="rl-cap"><option value="butt" ${R.cap === 'butt' ? 'selected' : ''}>Flat</option><option value="round" ${R.cap === 'round' ? 'selected' : ''}>Round</option></select></div><div class="grow"><label class="f">Pattern</label><select id="rl-dash"><option value="solid" ${R.dash === 'solid' ? 'selected' : ''}>Solid</option><option value="dashed" ${R.dash === 'dashed' ? 'selected' : ''}>Dashed</option><option value="dotted" ${R.dash === 'dotted' ? 'selected' : ''}>Dotted</option></select></div></div>
        ${num('rl-op', 'Opacity', 5, 100, R.opacity, '%')}${num('rl-bow', 'Bend (follow the shoulder line)', -100, 100, R.bow, '%')}
        <label class="f opt"><input type="checkbox" id="rl-clip" ${R.clip ? 'checked' : ''}> Keep inside the car outline</label></div>
      <div class="stack" style="gap:8px"><button class="btn primary" id="rl-add">${R.obj && ED.canvas.getObjects().includes(R.obj) ? 'Lines are on the canvas (change anything above)' : 'Add the lines'}</button>
        <div class="row gap-s wrap-r"><button class="btn sm" id="rl-new" title="Keep these lines and start another set">Keep and start another set</button><button class="btn sm" id="rl-all">Add to every section</button><button class="btn sm" id="rl-sides">Add to both sides</button></div></div>

      <h3 style="margin-top:26px">Battenburg band</h3><p class="small muted">The UK police check pattern: two rows of alternating colours with white rule lines between the cells and along the top and bottom.</p>
      <div class="prop-group"><div class="row"><div class="grow"><label class="f">Colour 1</label><input type="color" id="bt-c1" value="${B.c1}"></div><div class="grow"><label class="f">Colour 2</label><input type="color" id="bt-c2" value="${B.c2}"></div><div class="grow"><label class="f">Lines</label><input type="color" id="bt-ln" value="${B.line}"></div></div>
        ${num('bt-n', 'Cells along the car', 4, 40, B.cells)}${num('bt-r', 'Rows', 1, 4, B.rows)}${num('bt-t', 'Band starts', 0, 90, B.top, '%')}${num('bt-h', 'Band height', 5, 60, B.height, '%')}
        <label class="f opt"><input type="checkbox" id="bt-sep" ${B.sep ? 'checked' : ''}> White lines between cells</label>${num('bt-sw', 'Line width', 1, 30, B.sepW, ' px')}
        <label class="f opt"><input type="checkbox" id="bt-edge" ${B.edge ? 'checked' : ''}> White rule along the top and bottom edge</label>${num('bt-ew', 'Edge rule width', 1, 40, B.edgeW, ' px')}
        <label class="f opt"><input type="checkbox" id="bt-clip" ${B.clip ? 'checked' : ''}> Keep inside the car outline</label></div>
      <div class="stack" style="gap:8px"><button class="btn primary" id="bt-add">Add Battenburg band</button><button class="btn sm" id="bt-all">Add to both sides</button></div>
      <div class="row gap-s" style="margin-top:14px"><button class="btn sm ghost" id="rl-rm">Remove all line layers</button></div>`,
    bind: (p) => {
      const slider = (id, key, after) => { const el = $(id, p); if (!el) return; const unit = $(`${id}-v`, p).textContent.replace(/^-?[\d.]+/, ''); el.oninput = () => { R[key] = Number(el.value); $(`${id}-v`, p).textContent = el.value + unit; if (after) after(); soon(false); }; el.onchange = () => soon(true); };
      const live = () => { if (!R.obj || !ED.canvas.getObjects().includes(R.obj)) { R.obj = null; } };
      slider('#rl-ang', 'angle'); slider('#rl-bt', 'bandTop'); slider('#rl-bh', 'bandH'); slider('#rl-sp', 'spacing'); slider('#rl-th', 'thickness'); slider('#rl-ct', 'count'); slider('#rl-of', 'offset'); slider('#rl-ps', 'perSet'); slider('#rl-sg', 'setGap'); slider('#rl-op', 'opacity'); slider('#rl-bow', 'bow');
      p.querySelectorAll('#rl-dir [data-d]').forEach((b) => b.onclick = () => { R.dir = b.dataset.d === 'a' ? 'angle' : b.dataset.d; ED.renderPanel(); if (R.obj) soon(true); });
      $('#rl-area', p).onchange = (e) => { R.area = e.target.value; ED.renderPanel(); if (R.obj) soon(true); };
      $('#rl-c', p).oninput = (e) => { R.color = e.target.value; soon(false); }; $('#rl-c', p).onchange = () => soon(true);
      $('#rl-cap', p).onchange = (e) => { R.cap = e.target.value; soon(true); }; $('#rl-dash', p).onchange = (e) => { R.dash = e.target.value; soon(true); };
      $('#rl-clip', p).onchange = (e) => { R.clip = e.target.checked; soon(true); };
      $('#rl-gs', p).onchange = (e) => { if (e.target.checked) { R.spacing = ED.grid.size; ED.renderPanel(); soon(true); } };
      $('#rl-add', p).onclick = () => { live(); if (R.obj) { FS.toast('The lines are already on the canvas: change any setting to update them'); return; } regen({ commit: true }).then(() => ED.renderPanel()); };
      $('#rl-new', p).onclick = () => { if (!R.obj) return FS.toast('Add the lines first'); ED.commit(); R.obj = null; ED.canvas.discardActiveObject(); ED.renderPanel(); FS.toast('Kept. Change the settings and add another set.', 'ok'); };
      $('#rl-all', p).onclick = () => ED.rulesAll(); $('#rl-sides', p).onclick = () => ED.rulesAll({ sides: true });
      $('#rl-rm', p).onclick = () => ED.removeRules();
      const bt = (id, key, kind) => { const el = $(id, p); const f = () => { B[key] = kind === 'n' ? Number(el.value) : kind === 'b' ? el.checked : el.value; const v = $(`${id}-v`, p); if (v) v.textContent = el.value + v.textContent.replace(/^-?[\d.]+/, ''); }; el.oninput = f; el.onchange = f; };
      bt('#bt-c1', 'c1'); bt('#bt-c2', 'c2'); bt('#bt-ln', 'line'); bt('#bt-n', 'cells', 'n'); bt('#bt-r', 'rows', 'n'); bt('#bt-t', 'top', 'n'); bt('#bt-h', 'height', 'n'); bt('#bt-sw', 'sepW', 'n'); bt('#bt-ew', 'edgeW', 'n');
      bt('#bt-sep', 'sep', 'b'); bt('#bt-edge', 'edge', 'b'); bt('#bt-clip', 'clip', 'b');
      $('#bt-add', p).onclick = () => ED.battenburg(); $('#bt-all', p).onclick = () => ED.battenburg({ all: true });
    },
  });
})();
