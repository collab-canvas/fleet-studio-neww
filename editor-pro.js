/* FleetStudio editor pro tools: freehand Draw panel, image adjustments + filters, blend modes, text style + effects.
 * Loaded after editor-tools.js. Everything here is saved inside the normal project JSON (Fabric serialises filters,
 * blend mode, paint order and shadows), so exports, undo/redo and sharing keep working with no server changes. */
(function () {
  const esc = FS.esc; const $ = (s, r = document) => r.querySelector(s);
  const guard = () => { if (ED.readOnly) { FS.toast('This design is read-only', 'err'); return true; } return false; };
  const hex6 = (c) => { try { return c && c !== 'transparent' ? '#' + new fabric.Color(c).toHex().toLowerCase() : '#000000'; } catch { return '#000000'; } };
  const rgba = (hex, a) => { try { const [r, g, b] = new fabric.Color(hex).getSource(); return `rgba(${r},${g},${b},${a})`; } catch { return `rgba(0,0,0,${a})`; } };
  const lum = (c) => { try { const [r, g, b] = new fabric.Color(c).getSource(); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; } catch { return 0; } };
  const raf = (fn) => { let q = false; return (...a) => { if (q) return; q = true; requestAnimationFrame(() => { q = false; fn(...a); }); }; };

  // ================================================================== DRAW PANEL
  const D = { on: false, kind: 'pencil', color: '#14307a', width: 14, opacity: 100 };
  ED.draw = D;

  function brushFor(c) {
    const B = D.kind === 'spray' ? fabric.SprayBrush : D.kind === 'circle' ? fabric.CircleBrush : fabric.PencilBrush;
    const b = new B(c);
    b.color = rgba(D.color, D.opacity / 100); b.width = D.width;
    if (D.kind === 'spray') { b.density = 40; b.dotWidth = Math.max(1, D.width / 6); b.dotWidthVariance = b.dotWidth / 2; }
    if (D.kind === 'pencil') b.decimate = 1.5; // smoother, lighter paths
    return b;
  }
  function hookDraw() {
    const c = ED.canvas; if (!c || c.__fsDraw) return; c.__fsDraw = true;
    c.on('path:created', (e) => {
      const p = e.path; if (!p) return;
      p.set({ name: 'Brush stroke', strokeUniform: true, objectCaching: true });
      p.setCoords(); ED.emit('objects'); ED.commit();
    });
  }
  ED.setDrawing = (on) => {
    const c = ED.canvas; if (!c) return; hookDraw();
    if (on && guard()) on = false;
    D.on = on; c.isDrawingMode = on;
    if (on) { c.discardActiveObject(); c.freeDrawingBrush = brushFor(c); c.freeDrawingCursor = 'crosshair'; }
    c.requestRenderAll();
    const t = $('#dr-toggle'); if (t) { t.classList.toggle('primary', on); t.textContent = on ? 'Drawing… click to stop' : 'Start drawing'; }
  };
  const refreshBrush = () => { if (D.on && ED.canvas) ED.canvas.freeDrawingBrush = brushFor(ED.canvas); };

  ED.registerPanel({
    key: 'draw', label: 'Draw', after: 'shapes',
    svg: '<path d="M18.4 2.6a2 2 0 0 1 2.8 2.8L10 16.6l-4.2.9.9-4.2Z"/><path d="M5 19c-1.2 0-2 .8-2 2 1.6 0 3-.4 3-2"/>',
    html: () => `<h3>Freehand brush</h3><p class="small muted">Draw directly on the template. Each stroke becomes a normal editable layer (move, recolour, resize, blend, delete).</p>
      <div class="stack" style="gap:10px">
        <button class="btn ${D.on ? 'primary' : ''}" id="dr-toggle">${D.on ? 'Drawing… click to stop' : 'Start drawing'}</button>
        <div><label class="f">Brush</label><select id="dr-kind"><option value="pencil" ${D.kind === 'pencil' ? 'selected' : ''}>Smooth pencil</option><option value="spray" ${D.kind === 'spray' ? 'selected' : ''}>Spray paint</option><option value="circle" ${D.kind === 'circle' ? 'selected' : ''}>Dots</option></select></div>
        <div class="row"><div class="grow"><label class="f">Colour</label><input type="color" id="dr-color" value="${D.color}"></div></div>
        <div><label class="f">Size <span class="dim" id="dr-sv">${D.width}</span> px</label><input type="range" id="dr-size" min="1" max="200" value="${D.width}"></div>
        <div><label class="f">Opacity <span class="dim" id="dr-ov">${D.opacity}</span>%</label><input type="range" id="dr-op" min="5" max="100" value="${D.opacity}"></div>
        <div class="swatches">${ED.PALETTE.map((c) => `<button class="sw" data-dc="${c}" style="background:${c}" title="${c}"></button>`).join('')}</div>
        <p class="small dim">Press <b>Esc</b> to stop drawing. Hold <b>Space</b> and drag to pan.</p>
      </div>`,
    bind: (p) => {
      $('#dr-toggle', p).onclick = () => ED.setDrawing(!D.on);
      $('#dr-kind', p).onchange = (e) => { D.kind = e.target.value; refreshBrush(); };
      $('#dr-color', p).oninput = (e) => { D.color = e.target.value; refreshBrush(); };
      $('#dr-size', p).oninput = (e) => { D.width = Number(e.target.value); $('#dr-sv', p).textContent = D.width; refreshBrush(); };
      $('#dr-op', p).oninput = (e) => { D.opacity = Number(e.target.value); $('#dr-ov', p).textContent = D.opacity; refreshBrush(); };
      p.querySelectorAll('[data-dc]').forEach((b) => b.onclick = () => { D.color = b.dataset.dc; $('#dr-color', p).value = D.color; refreshBrush(); });
    },
  });
  // leaving the Draw tab (or pressing Esc) stops drawing so clicks select objects again
  const baseSetTab = ED.setTab;
  ED.setTab = (k) => { if (k !== 'draw' && D.on) ED.setDrawing(false); baseSetTab(k); };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && D.on) ED.setDrawing(false); });

  // ================================================================== IMAGE FILTERS
  const FT = () => fabric.Image.filters;
  const getF = (img, type) => (img.filters || []).find((f) => f && f.type === type);
  const dropF = (img, type) => { img.filters = (img.filters || []).filter((f) => f && f.type !== type); };
  const putF = (img, type, f) => { dropF(img, type); if (f) img.filters.push(f); };
  const PRESETS = {
    none: { label: 'Original', set: {} },
    vivid: { label: 'Vivid', set: { Saturation: 0.45, Contrast: 0.15 } },
    fade: { label: 'Fade', set: { Brightness: 0.08, Contrast: -0.2, Saturation: -0.3 } },
    mono: { label: 'Mono', set: { Grayscale: true } },
    noir: { label: 'Noir', set: { Grayscale: true, Contrast: 0.35, Brightness: -0.05 } },
    sepia: { label: 'Sepia', set: { Sepia: true } },
  };
  const ADJ = [['Brightness', 'brightness', 'Brightness'], ['Contrast', 'contrast', 'Contrast'], ['Saturation', 'saturation', 'Saturation'], ['HueRotation', 'rotation', 'Hue']];
  const mk = {
    Brightness: (v) => (v ? new (FT().Brightness)({ brightness: v }) : null),
    Contrast: (v) => (v ? new (FT().Contrast)({ contrast: v }) : null),
    Saturation: (v) => (v ? new (FT().Saturation)({ saturation: v }) : null),
    HueRotation: (v) => (v ? new (FT().HueRotation)({ rotation: v }) : null),
    Blur: (v) => (v > 0 ? new (FT().Blur)({ blur: v }) : null),
    Grayscale: (v) => (v ? new (FT().Grayscale)() : null),
    Sepia: (v) => (v ? new (FT().Sepia)() : null),
    Invert: (v) => (v ? new (FT().Invert)() : null),
  };
  const applyFilters = (img) => { try { img.applyFilters(); } catch (e) { FS.toast('Could not apply that filter to this image', 'err'); } ED.canvas.requestRenderAll(); };

  function imageGroup(a) {
    const g = document.createElement('div'); g.className = 'prop-group'; g.id = 'adj-group';
    const val = (type, key) => { const f = getF(a, type); return f ? f[key] : 0; };
    const rc = getF(a, 'RemoveColor'); const blur = getF(a, 'Blur');
    g.innerHTML = `<b>Image adjustments</b>
      <div class="row wrap-r gap-s" style="margin:6px 0 10px">${Object.entries(PRESETS).map(([k, p]) => `<button class="btn sm" data-fp="${k}">${p.label}</button>`).join('')}</div>
      ${ADJ.map(([t, k, l]) => `<div style="margin-top:6px"><label class="f">${l} <span class="dim" data-v="${t}">${Math.round(val(t, k) * 100)}</span></label><input type="range" data-adj="${t}" data-k="${k}" min="-100" max="100" value="${Math.round(val(t, k) * 100)}"></div>`).join('')}
      <div style="margin-top:6px"><label class="f">Blur <span class="dim" data-v="Blur">${Math.round((blur ? blur.blur : 0) * 100)}</span></label><input type="range" data-adj="Blur" data-k="blur" min="0" max="30" value="${Math.round((blur ? blur.blur : 0) * 100)}"></div>
      <div class="row wrap-r gap-s" style="margin-top:10px">${['Grayscale', 'Sepia', 'Invert'].map((t) => `<label class="f"><input type="checkbox" data-tog="${t}" ${getF(a, t) ? 'checked' : ''}> ${t === 'Grayscale' ? 'Black &amp; white' : t}</label>`).join('')}</div>
      <div style="margin-top:12px"><label class="f"><input type="checkbox" id="rc-on" ${rc ? 'checked' : ''}> Remove a colour (make transparent)</label>
        <div class="row" style="margin-top:6px"><input type="color" id="rc-col" value="${hex6(rc ? rc.color : '#ffffff')}"><div class="grow"><label class="f">Tolerance <span class="dim" id="rc-tv">${Math.round((rc ? rc.distance : 0.12) * 100)}</span></label><input type="range" id="rc-dist" min="1" max="60" value="${Math.round((rc ? rc.distance : 0.12) * 100)}"></div></div>
        <p class="small dim" style="margin:6px 0 0">Good for logos on a white or flat-colour background.</p></div>
      <div class="row gap-s" style="margin-top:10px"><button class="btn sm ghost" id="adj-reset">Reset adjustments</button></div>`;
    const redraw = raf(() => applyFilters(a));
    g.querySelectorAll('[data-adj]').forEach((el) => {
      const t = el.dataset.adj; const k = el.dataset.k;
      el.oninput = () => {
        if (guard()) return; const raw = Number(el.value) / 100;
        const f = mk[t](raw); if (f) { f[k] = raw; } putF(a, t, f);
        g.querySelector(`[data-v="${t}"]`).textContent = Math.round(raw * 100); redraw();
      };
      el.onchange = () => ED.commit();
    });
    g.querySelectorAll('[data-tog]').forEach((el) => el.onchange = () => { if (guard()) return; putF(a, el.dataset.tog, mk[el.dataset.tog](el.checked)); applyFilters(a); ED.commit(); });
    g.querySelectorAll('[data-fp]').forEach((el) => el.onclick = () => {
      if (guard()) return; const set = PRESETS[el.dataset.fp].set;
      ['Brightness', 'Contrast', 'Saturation', 'HueRotation', 'Blur', 'Grayscale', 'Sepia', 'Invert'].forEach((t) => putF(a, t, null));
      Object.entries(set).forEach(([t, v]) => { const f = mk[t](v); if (f) { if (typeof v === 'number') f[ADJ.find((x) => x[0] === t)[1]] = v; putF(a, t, f); } });
      applyFilters(a); ED.commit(); ED.renderProps();
    });
    const rcApply = () => {
      if (guard()) return; const on = $('#rc-on', g).checked;
      putF(a, 'RemoveColor', on ? new (FT().RemoveColor)({ color: $('#rc-col', g).value, distance: Number($('#rc-dist', g).value) / 100 }) : null);
      $('#rc-tv', g).textContent = $('#rc-dist', g).value; redraw();
    };
    ['#rc-on', '#rc-col', '#rc-dist'].forEach((s) => { const el = $(s, g); el.oninput = rcApply; el.onchange = () => { rcApply(); ED.commit(); }; });
    $('#adj-reset', g).onclick = () => { if (guard()) return; a.filters = []; applyFilters(a); ED.commit(); ED.renderProps(); };
    return g;
  }

  // ================================================================== BLEND MODES (all objects)
  const BLENDS = [['source-over', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'], ['darken', 'Darken'], ['lighten', 'Lighten'], ['color-dodge', 'Colour dodge'], ['color-burn', 'Colour burn'], ['hard-light', 'Hard light'], ['soft-light', 'Soft light'], ['difference', 'Difference'], ['exclusion', 'Exclusion']];
  function blendGroup(a, list) {
    const g = document.createElement('div'); g.className = 'prop-group'; g.id = 'blend-group';
    const cur = a.globalCompositeOperation || 'source-over';
    g.innerHTML = `<b>Blend mode</b><select id="bl-mode">${BLENDS.map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <p class="small dim" style="margin:6px 0 0">Blends this layer with the layers beneath it, like Photoshop or Photopea. Exports keep the result.</p>`;
    $('#bl-mode', g).onchange = (e) => { if (guard()) return; list.forEach((o) => { o.set('globalCompositeOperation', e.target.value); o.dirty = true; }); ED.canvas.requestRenderAll(); ED.commit(); };
    return g;
  }

  // ================================================================== TEXT STYLE + EFFECTS
  const EFFECTS = {
    none: { label: 'None', fn: (o) => { o.set({ shadow: null, strokeWidth: 0, paintFirst: 'fill' }); if (isClear(o.fill)) o.set('fill', o.__fxFill || '#ffffff'); } },
    shadow: { label: 'Shadow', fn: (o) => { restoreFill(o); o.set({ strokeWidth: 0, shadow: new fabric.Shadow({ color: 'rgba(0,0,0,.5)', blur: 6, offsetX: 4, offsetY: 4 }) }); } },
    lift: { label: 'Lift', fn: (o) => { restoreFill(o); o.set({ strokeWidth: 0, shadow: new fabric.Shadow({ color: 'rgba(0,0,0,.35)', blur: 24, offsetX: 0, offsetY: 10 }) }); } },
    outline: { label: 'Outline', fn: (o) => { restoreFill(o); o.set({ shadow: null, stroke: lum(o.fill) > 0.5 ? '#10131a' : '#ffffff', strokeWidth: Math.max(2, Math.round(o.fontSize * 0.07)), paintFirst: 'stroke', strokeLineJoin: 'round' }); } },
    hollow: { label: 'Hollow', fn: (o) => { const c = isClear(o.fill) ? (o.stroke || '#ffffff') : o.fill; o.__fxFill = c; o.set({ shadow: null, fill: 'rgba(0,0,0,0)', stroke: c, strokeWidth: Math.max(2, Math.round(o.fontSize * 0.04)), paintFirst: 'fill' }); } },
    neon: { label: 'Neon', fn: (o, col) => { o.__fxFill = isClear(o.fill) ? '#ffffff' : o.fill; o.set({ fill: '#ffffff', stroke: col, strokeWidth: Math.max(1, Math.round(o.fontSize * 0.02)), paintFirst: 'stroke', shadow: new fabric.Shadow({ color: col, blur: Math.max(10, Math.round(o.fontSize * 0.3)), offsetX: 0, offsetY: 0 }) }); } },
    echo: { label: 'Echo', fn: (o) => { restoreFill(o); o.set({ strokeWidth: 0, shadow: new fabric.Shadow({ color: rgba(hex6(o.fill), 0.35), blur: 0, offsetX: Math.round(o.fontSize * 0.08), offsetY: Math.round(o.fontSize * 0.08) }) }); } },
  };
  function isClear(c) { return !c || c === 'transparent' || /^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)$/.test(String(c).replace(/\s/g, '')) || String(c).replace(/\s/g, '') === 'rgba(0,0,0,0)'; }
  function restoreFill(o) { if (isClear(o.fill)) o.set('fill', o.__fxFill || '#ffffff'); }

  function textGroup(a, list) {
    const g = document.createElement('div'); g.className = 'prop-group'; g.id = 'txt-group';
    g.innerHTML = `<b>Text style &amp; effects</b>
      <div class="row wrap-r gap-s" style="margin:6px 0 10px">${Object.entries(EFFECTS).map(([k, e]) => `<button class="btn sm" data-fx="${k}">${e.label}</button>`).join('')}<input type="color" id="tx-glow" value="#2dd4bf" title="Neon colour" style="width:34px;height:30px;padding:0"></div>
      <div class="fields"><div><label>Line height</label><input type="number" id="tx-lh" step="0.05" min="0.5" max="4" value="${(a.lineHeight || 1.16).toFixed(2)}"></div></div>
      <div class="row gap-s wrap-r" style="margin-top:8px"><button class="btn sm icon ${a.underline ? 'active' : ''}" id="tx-u" title="Underline"><u>U</u></button><button class="btn sm icon ${a.linethrough ? 'active' : ''}" id="tx-s" title="Strikethrough"><s>S</s></button><button class="btn sm" id="tx-up" title="Convert to UPPERCASE">AA</button><button class="btn sm" id="tx-lo" title="Convert to lowercase">aa</button><button class="btn sm" id="tx-ti" title="Title Case">Aa</button></div>`;
    g.querySelectorAll('[data-fx]').forEach((b) => b.onclick = () => {
      if (guard()) return; list.forEach((o) => { if (/text/i.test(o.type)) { EFFECTS[b.dataset.fx].fn(o, $('#tx-glow', g).value); o.dirty = true; } });
      ED.canvas.requestRenderAll(); ED.commit(); ED.renderProps();
    });
    $('#tx-lh', g).onchange = (e) => { if (guard()) return; list.forEach((o) => { if (/text/i.test(o.type)) { o.set('lineHeight', Math.max(0.5, Math.min(4, Number(e.target.value) || 1.16))); o.dirty = true; } }); ED.canvas.requestRenderAll(); ED.commit(); };
    const flag = (id, prop) => { $(id, g).onclick = () => { if (guard()) return; const on = !a[prop]; list.forEach((o) => { if (/text/i.test(o.type)) { o.set(prop, on); o.dirty = true; } }); ED.canvas.requestRenderAll(); ED.commit(); ED.renderProps(); }; };
    flag('#tx-u', 'underline'); flag('#tx-s', 'linethrough');
    const conv = (id, fn) => { $(id, g).onclick = () => { if (guard()) return; list.forEach((o) => { if (/text/i.test(o.type)) { o.set('text', fn(o.text)); o.dirty = true; } }); ED.canvas.requestRenderAll(); ED.commit(); }; };
    conv('#tx-up', (t) => t.toUpperCase()); conv('#tx-lo', (t) => t.toLowerCase()); conv('#tx-ti', (t) => t.toLowerCase().replace(/(^|\s)(\S)/g, (m, s, c) => s + c.toUpperCase()));
    return g;
  }

  // ================================================================== hook into the Properties panel
  const baseProps = ED.renderProps;
  ED.renderProps = function () {
    baseProps.apply(this, arguments);
    const body = $('#right-body'); const a = ED.active(); if (!body || !a || !$('#p-x', body)) return;
    const list = ED.activeList(); const single = list.length === 1;
    try {
      if (single && a.type === 'image') body.appendChild(imageGroup(a));
      if (list.some((o) => /text/i.test(o.type))) body.appendChild(textGroup(a, list));
      body.appendChild(blendGroup(a, list));
    } catch (e) { /* never let an optional group break the Properties panel */ console.error('pro props', e); }
  };
})();
