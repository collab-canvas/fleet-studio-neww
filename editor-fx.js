/* FleetStudio Blending Options (layer styles), modelled on Photoshop / Photopea:
 *   Blend mode, Opacity, Fill opacity, Drop shadow or Outer glow, Stroke, Colour overlay, Gradient overlay.
 * Every setting is stored on the object (fsFx) and drawn with normal Fabric properties, so it saves, exports, undoes and shares like the
 * rest of the project. Open it from Properties > Blending options, from the Layers list (fx button) or with Ctrl+Alt+B. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = FS.esc;
  const guard = () => { if (ED.readOnly) { FS.toast('This design is read-only', 'err'); return true; } return false; };
  ED.PROPS.push('fsFx');

  const BLENDS = [['source-over', 'Normal'], ['darken', 'Darken'], ['multiply', 'Multiply'], ['color-burn', 'Colour burn'], ['lighten', 'Lighten'], ['screen', 'Screen'], ['color-dodge', 'Colour dodge'], ['overlay', 'Overlay'], ['soft-light', 'Soft light'], ['hard-light', 'Hard light'], ['difference', 'Difference'], ['exclusion', 'Exclusion'], ['hue', 'Hue'], ['saturation', 'Saturation'], ['color', 'Colour'], ['luminosity', 'Luminosity']];
  const DEF = () => ({
    blend: 'source-over', opacity: 100, fill: 100,
    shadow: { mode: 'none', color: '#000000', opacity: 50, blur: 12, x: 6, y: 6 },
    stroke: { on: false, color: '#ffffff', width: 6, pos: 'outside' },
    colour: { on: false, color: '#ff0000', opacity: 100 },
    gradient: { on: false, c1: '#14307a', c2: '#56a8e8', angle: 90, opacity: 100 },
  });
  const merge = (a, b) => { const o = DEF(); if (!a) return o; for (const k of Object.keys(o)) { if (a[k] === undefined) continue; o[k] = typeof o[k] === 'object' ? { ...o[k], ...a[k] } : a[k]; } return o; };
  const rgba = (hex, a) => { try { const [r, g, b] = new fabric.Color(hex).getSource(); return `rgba(${r},${g},${b},${a})`; } catch { return `rgba(0,0,0,${a})`; } };
  const clear = (c) => !c || c === 'transparent' || String(c).replace(/\s/g, '') === 'rgba(0,0,0,0)';

  const kids = (o) => (o.type === 'group' && !o.fsKind ? o.getObjects().flatMap(kids) : [o]);

  /** Draw the object from its fsFx settings. Idempotent: the original fill / stroke are remembered the first time. */
  function applyFx(o, fx) {
    o.fsFx = fx;
    o.set({ globalCompositeOperation: fx.blend, opacity: fx.opacity / 100 });
    // shadow or glow (one slot: they use the same Fabric property)
    const s = fx.shadow;
    if (s.mode === 'none') { if (o.__fxShadow) { o.set('shadow', null); o.__fxShadow = false; } }
    else { o.set('shadow', new fabric.Shadow({ color: rgba(s.color, s.opacity / 100), blur: s.blur, offsetX: s.mode === 'glow' ? 0 : s.x, offsetY: s.mode === 'glow' ? 0 : s.y })); o.__fxShadow = true; }
    kids(o).forEach((k) => applyToShape(k, fx, o));
    o.dirty = true;
  }
  function applyToShape(k, fx, root) {
    const orig = k.__fxOrig || (k.__fxOrig = { fill: k.fill, stroke: k.stroke, strokeWidth: k.strokeWidth, paintFirst: k.paintFirst });
    const isImg = k.type === 'image';
    // stroke
    if (fx.stroke.on) k.set({ stroke: fx.stroke.color, strokeWidth: fx.stroke.pos === 'outside' ? fx.stroke.width * 2 : fx.stroke.width, paintFirst: fx.stroke.pos === 'outside' ? 'stroke' : 'fill', strokeUniform: true, strokeLineJoin: 'round' });
    else if (k.__fxStroked) k.set({ stroke: orig.stroke, strokeWidth: orig.strokeWidth, paintFirst: orig.paintFirst || 'fill' });
    k.__fxStroked = fx.stroke.on;
    // fill: gradient overlay > colour overlay > original (with fill opacity)
    if (isImg) {
      const list = (k.filters || []).filter((f) => !(f && f.__fx));
      if (fx.colour.on) { const f = new fabric.Image.filters.BlendColor({ color: fx.colour.color, mode: 'tint', alpha: fx.colour.opacity / 100 }); f.__fx = true; list.push(f); }
      k.filters = list; try { k.applyFilters(); } catch (e) { /* tainted or unsupported */ }
      return;
    }
    if (fx.gradient.on) {
      const w = k.width || 100; const h = k.height || 100; const a = (fx.gradient.angle - 90) * Math.PI / 180; const dx = Math.cos(a); const dy = Math.sin(a); const half = (Math.abs(dx) * w + Math.abs(dy) * h) / 2; const al = fx.gradient.opacity / 100 * fx.fill / 100;
      k.set('fill', new fabric.Gradient({ type: 'linear', gradientUnits: 'pixels', coords: { x1: w / 2 - dx * half, y1: h / 2 - dy * half, x2: w / 2 + dx * half, y2: h / 2 + dy * half }, colorStops: [{ offset: 0, color: rgba(fx.gradient.c1, al) }, { offset: 1, color: rgba(fx.gradient.c2, al) }] }));
    } else if (fx.colour.on) k.set('fill', rgba(fx.colour.color, fx.colour.opacity / 100 * fx.fill / 100));
    else if (typeof orig.fill === 'string' && !clear(orig.fill)) { k.set('fill', fx.fill < 100 ? rgba(new fabric.Color(orig.fill).toHex().replace(/^/, '#'), (new fabric.Color(orig.fill).getAlpha()) * fx.fill / 100) : orig.fill); }
    else k.set('fill', orig.fill);
    // text with outline effects keeps its paint order
    if (/text/i.test(k.type) && !fx.stroke.on && k.__fxStroked === false) { /* nothing */ }
  }
  /** Back to the plain object: no styles, original fill / stroke. */
  function clearFx(o) {
    const fx = DEF(); applyFx(o, fx); delete o.fsFx;
    kids(o).forEach((k) => { delete k.__fxOrig; });
  }
  ED.applyFx = applyFx; ED.clearFx = clearFx;

  // fabric blend modes beyond the old list need their own names to render: they are plain canvas composite operations.
  const fxSummary = (o) => { const f = o.fsFx; if (!f) return ''; const bits = []; if (f.blend !== 'source-over') bits.push((BLENDS.find((b) => b[0] === f.blend) || [0, f.blend])[1]); if (f.opacity < 100) bits.push(`${f.opacity}%`); if (f.shadow.mode !== 'none') bits.push(f.shadow.mode === 'glow' ? 'Glow' : 'Shadow'); if (f.stroke.on) bits.push('Stroke'); if (f.colour.on) bits.push('Colour'); if (f.gradient.on) bits.push('Gradient'); return bits.join(' · '); };
  ED.fxSummary = fxSummary;

  // ------------------------------------------------------------------ dialog
  ED.openBlending = () => {
    if (guard()) return; const list = ED.activeList().filter((o) => !o.locked);
    if (!list.length) return FS.toast('Select a layer first, then open Blending options');
    const lead = list[0]; const fx = merge(lead.fsFx);
    const before = list.map((o) => ({ o, fx: o.fsFx ? JSON.parse(JSON.stringify(o.fsFx)) : null }));
    const hasImg = list.some((o) => kids(o).some((k) => k.type === 'image'));
    const row = (label, inner) => `<div class="fx-row"><label class="f">${label}</label>${inner}</div>`;
    const rng = (id, min, max, v, unit = '') => `<div class="fx-rng"><input type="range" id="${id}" min="${min}" max="${max}" value="${v}"><output id="${id}-o">${v}${unit}</output></div>`;
    const sec = (id, title, on, body, canToggle = true) => `<details class="fx-sec" ${on ? 'open' : ''}><summary>${canToggle ? `<input type="checkbox" id="${id}-on" ${on ? 'checked' : ''} aria-label="Enable ${title}">` : ''}<span>${title}</span></summary><div class="fx-body" id="${id}-b">${body}</div></details>`;
    const m = FS.modal(`<h2 style="margin-bottom:4px">Blending options</h2><p class="small muted" style="margin:0 0 12px">${list.length > 1 ? `Applies to all ${list.length} selected layers.` : esc(lead.name || "Layer")}. Changes show live on the canvas.</p>
      <div class="fx-wrap">
      ${sec('fx-gen', 'General blending', true, `${row('Blend mode', `<select id="fx-bm">${BLENDS.map(([v, l]) => `<option value="${v}" ${fx.blend === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`)}
          ${row('Opacity', rng('fx-op', 0, 100, fx.opacity, '%'))}${row('Fill opacity', rng('fx-fo', 0, 100, fx.fill, '%') + (hasImg ? '<div class="small dim">Pictures use Opacity only.</div>' : ''))}`, false)}
      ${sec('fx-sh', 'Drop shadow / Outer glow', fx.shadow.mode !== 'none', `${row('Type', `<select id="fx-sm"><option value="drop" ${fx.shadow.mode !== 'glow' ? 'selected' : ''}>Drop shadow</option><option value="glow" ${fx.shadow.mode === 'glow' ? 'selected' : ''}>Outer glow</option></select>`)}
          ${row('Colour', `<input type="color" id="fx-sc" value="${fx.shadow.color}">`)}${row('Opacity', rng('fx-so', 0, 100, fx.shadow.opacity, '%'))}${row('Blur / size', rng('fx-sb', 0, 120, fx.shadow.blur, ' px'))}
          <div id="fx-offs">${row('Distance X', rng('fx-sx', -80, 80, fx.shadow.x, ' px'))}${row('Distance Y', rng('fx-sy', -80, 80, fx.shadow.y, ' px'))}</div>`)}
      ${sec('fx-st', 'Stroke', fx.stroke.on, `${row('Colour', `<input type="color" id="fx-stc" value="${fx.stroke.color}">`)}${row('Size', rng('fx-stw', 1, 80, fx.stroke.width, ' px'))}${row('Position', `<select id="fx-stp"><option value="outside" ${fx.stroke.pos === 'outside' ? 'selected' : ''}>Outside</option><option value="center" ${fx.stroke.pos === 'center' ? 'selected' : ''}>Centre</option></select>`)}`)}
      ${sec('fx-co', 'Colour overlay', fx.colour.on, `${row('Colour', `<input type="color" id="fx-cc" value="${fx.colour.color}">`)}${row('Opacity', rng('fx-co-o', 0, 100, fx.colour.opacity, '%'))}`)}
      ${hasImg && list.every((o) => kids(o).every((k) => k.type === 'image')) ? '' : sec('fx-gr', 'Gradient overlay', fx.gradient.on, `${row('From', `<input type="color" id="fx-g1" value="${fx.gradient.c1}">`)}${row('To', `<input type="color" id="fx-g2" value="${fx.gradient.c2}">`)}${row('Angle', rng('fx-ga', 0, 360, fx.gradient.angle, '°'))}${row('Opacity', rng('fx-go', 0, 100, fx.gradient.opacity, '%'))}`)}
      </div>
      <div class="row" style="justify-content:space-between;margin-top:14px"><button class="btn sm ghost" id="fx-reset">Reset all styles</button><div class="row"><button class="btn" id="fx-cancel">Cancel</button><button class="btn primary" id="fx-ok">OK</button></div></div>`);
    const root = m.el; root.classList.add('fx-modal'); const q = (s) => $(s, root);
    const on = (id) => { const e = q(`#${id}-on`); return e ? e.checked : false; };
    const read = () => {
      const f = DEF();
      f.blend = q('#fx-bm').value; f.opacity = Number(q('#fx-op').value); f.fill = Number(q('#fx-fo').value);
      f.shadow = { mode: on('fx-sh') ? q('#fx-sm').value : 'none', color: q('#fx-sc').value, opacity: Number(q('#fx-so').value), blur: Number(q('#fx-sb').value), x: Number(q('#fx-sx').value), y: Number(q('#fx-sy').value) };
      f.stroke = { on: on('fx-st'), color: q('#fx-stc').value, width: Number(q('#fx-stw').value), pos: q('#fx-stp').value };
      f.colour = { on: on('fx-co'), color: q('#fx-cc').value, opacity: Number(q('#fx-co-o').value) };
      if (q('#fx-g1')) f.gradient = { on: on('fx-gr'), c1: q('#fx-g1').value, c2: q('#fx-g2').value, angle: Number(q('#fx-ga').value), opacity: Number(q('#fx-go').value) };
      return f;
    };
    const live = () => {
      const f = read(); list.forEach((o) => applyFx(o, JSON.parse(JSON.stringify(f))));
      q('#fx-offs').classList.toggle('off', f.shadow.mode === 'glow'); ED.canvas.requestRenderAll();
    };
    root.querySelectorAll('input[type=range]').forEach((r) => r.addEventListener('input', () => { const out = q(`#${r.id}-o`); if (out) out.textContent = r.value + (out.textContent.replace(/^-?\d+/, '')); }));
    root.addEventListener('input', live); root.addEventListener('change', live);
    root.querySelectorAll('.fx-sec summary input').forEach((c) => c.addEventListener('click', (e) => { e.stopPropagation(); const d = c.closest('details'); if (c.checked) d.open = true; }));
    q('#fx-ok').onclick = () => { live(); m.close(); ED.canvas.requestRenderAll(); ED.commit(); ED.emit('objects'); ED.emit('selection'); ED.renderProps(); };
    const revert = () => { before.forEach(({ o, fx: f }) => { if (f) applyFx(o, f); else clearFx(o); }); ED.canvas.requestRenderAll(); };
    q('#fx-cancel').onclick = () => { revert(); m.close(); };
    q('#fx-reset').onclick = () => { list.forEach((o) => clearFx(o)); ED.canvas.requestRenderAll(); ED.commit(); m.close(); ED.emit('selection'); ED.renderProps(); FS.toast('Layer styles cleared', 'ok'); };
    q('#fx-offs').classList.toggle('off', fx.shadow.mode === 'glow');
  };

  document.addEventListener('keydown', (e) => {
    const t = e.target; if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'b') { e.preventDefault(); ED.openBlending(); }
  });

  // ------------------------------------------------------------------ Properties: replace the old "Blend mode" box with a launcher
  const baseProps = ED.renderProps;
  ED.renderProps = function () {
    baseProps.apply(this, arguments);
    const body = $('#right-body'); const a = ED.active(); if (!body || !a || !$('#p-x', body)) return;
    const old = $('#blend-group', body); const g = document.createElement('div'); g.className = 'prop-group'; g.id = 'blend-group';
    const sum = fxSummary(a);
    g.innerHTML = `<b>Blending &amp; layer styles</b><button class="btn sm" id="bl-open" style="width:100%">Blending options…</button><p class="small dim" style="margin:6px 0 0">${sum ? esc(sum) : 'Blend mode, opacity, shadow, glow, stroke and overlays.'}</p>`;
    if (old) old.replaceWith(g); else body.appendChild(g);
    $('#bl-open', g).onclick = () => ED.openBlending();
  };
})();
