/* FleetStudio Pen tool: draw precise vector shapes with anchor points and curve handles (like Illustrator / Photoshop).
 *   click            = corner point            click + drag = smooth curve point (symmetric handles)
 *   click first dot  = close the shape         Enter / double-click = finish an open line
 *   Backspace        = remove last point       Esc = cancel          Shift = snap to 45 degrees
 * Finished shapes are normal editable layers (fill, stroke, blend, move, scale). Select one and press "Edit points" to move anchors and
 * handles afterwards: drag a point or handle, Alt+click a point to switch corner / smooth, Ctrl+click a line to add a point, Delete removes a point. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const guard = () => { if (ED.readOnly) { FS.toast('This design is read-only', 'err'); return true; } return false; };
  ED.PROPS.push('fsPen');

  const P = { on: false, edit: null, nodes: [], closed: false, drag: null, hover: null, mouse: null, sel: -1, fill: '#14307a', fillOn: true, stroke: '#ffffff', strokeOn: true, width: 6, join: 'round', cap: 'round', snapOn: true };
  ED.pen = P;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mk = (x, y) => ({ x, y, ix: 0, iy: 0, ox: 0, oy: 0 });                      // anchor + in/out handle offsets (relative to the anchor)
  const hasH = (n) => n.ix || n.iy || n.ox || n.oy;

  function pathData(nodes, closed) {
    if (!nodes.length) return '';
    const f = (v) => +v.toFixed(2); let d = `M ${f(nodes[0].x)} ${f(nodes[0].y)}`;
    const seg = (a, b) => ` C ${f(a.x + a.ox)} ${f(a.y + a.oy)} ${f(b.x + b.ix)} ${f(b.y + b.iy)} ${f(b.x)} ${f(b.y)}`;
    for (let i = 0; i < nodes.length - 1; i++) d += seg(nodes[i], nodes[i + 1]);
    if (closed && nodes.length > 2) d += seg(nodes[nodes.length - 1], nodes[0]) + ' Z';
    return d;
  }
  const bez = (a, b, t) => { const p0 = [a.x, a.y]; const p1 = [a.x + a.ox, a.y + a.oy]; const p2 = [b.x + b.ix, b.y + b.iy]; const p3 = [b.x, b.y]; const u = 1 - t; return { x: u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], y: u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1] }; };

  // ------------------------------------------------------------------ overlay drawing
  function drawOverlay() {
    if (!P.on) return; const c = ED.canvas; const ctx = c.getContext(); const z = c.getZoom(); const N = P.nodes;
    ctx.save(); ctx.lineJoin = 'round';
    // curve so far (+ rubber band to the mouse while placing)
    if (N.length) {
      const tmp = N.slice(); let live = null;
      if (P.mouse && !P.edit && !P.closed && !P.drag) { live = mk(P.mouse.x, P.mouse.y); }
      ctx.beginPath(); ctx.moveTo(N[0].x * z, N[0].y * z);
      const seg = (a, b) => ctx.bezierCurveTo((a.x + a.ox) * z, (a.y + a.oy) * z, (b.x + b.ix) * z, (b.y + b.iy) * z, b.x * z, b.y * z);
      for (let i = 0; i < N.length - 1; i++) seg(N[i], N[i + 1]);
      if (P.closed && N.length > 2) seg(N[N.length - 1], N[0]);
      if (live) seg(tmp[tmp.length - 1], live);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3.5; ctx.stroke(); ctx.strokeStyle = '#ec4899'; ctx.lineWidth = 1.6; ctx.stroke();
    }
    // handles + anchors
    N.forEach((n, i) => {
      const show = P.edit || i === N.length - 1 || i === P.sel || P.drag;
      if (show && hasH(n)) {
        ctx.strokeStyle = '#ec4899'; ctx.lineWidth = 1;
        [[n.ix, n.iy], [n.ox, n.oy]].forEach(([hx, hy]) => { if (!hx && !hy) return; ctx.beginPath(); ctx.moveTo(n.x * z, n.y * z); ctx.lineTo((n.x + hx) * z, (n.y + hy) * z); ctx.stroke(); ctx.beginPath(); ctx.arc((n.x + hx) * z, (n.y + hy) * z, 4, 0, 7); ctx.fillStyle = '#fff'; ctx.fill(); ctx.stroke(); });
      }
      const first = i === 0 && !P.edit && !P.closed && N.length > 2 && P.hover === 'first';
      const r = first ? 8 : 5.5; ctx.beginPath(); if (hasH(n) || P.edit) ctx.arc(n.x * z, n.y * z, r, 0, 7); else ctx.rect(n.x * z - r, n.y * z - r, r * 2, r * 2);
      ctx.fillStyle = i === P.sel ? '#ec4899' : (first ? '#2dd4bf' : '#ffffff'); ctx.fill(); ctx.strokeStyle = '#ec4899'; ctx.lineWidth = 1.6; ctx.stroke();
    });
    ctx.restore();
  }

  // ------------------------------------------------------------------ pointer handling
  const ptr = (e) => ED.canvas.getPointer(e.e);
  const near = (p, q, px = 9) => dist(p, q) * ED.canvas.getZoom() <= px;
  function snap45(p, from) { const dx = p.x - from.x; const dy = p.y - from.y; const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4; const d = Math.hypot(dx, dy); return { x: from.x + Math.cos(a) * d, y: from.y + Math.sin(a) * d }; }

  function onDown(e) {
    if (!P.on || e.e.button > 0) return; const p = ptr(e); const N = P.nodes;
    if (P.edit) {
      // edit mode: pick a handle, an anchor or a line
      for (let i = 0; i < N.length; i++) {
        const n = N[i];
        if (near(p, { x: n.x + n.ix, y: n.y + n.iy }) && (n.ix || n.iy)) { P.sel = i; P.drag = { i, kind: 'in' }; return; }
        if (near(p, { x: n.x + n.ox, y: n.y + n.oy }) && (n.ox || n.oy)) { P.sel = i; P.drag = { i, kind: 'out' }; return; }
      }
      for (let i = 0; i < N.length; i++) if (near(p, N[i])) {
        P.sel = i;
        if (e.e.altKey) { const n = N[i]; if (hasH(n)) { n.ix = n.iy = n.ox = n.oy = 0; } else autoSmooth(i); ED.canvas.requestRenderAll(); return; }
        P.drag = { i, kind: 'move', ox: p.x - N[i].x, oy: p.y - N[i].y }; ED.canvas.requestRenderAll(); return;
      }
      if (e.e.ctrlKey || e.e.metaKey) { insertAt(p); return; }
      P.sel = -1; ED.canvas.requestRenderAll(); return;
    }
    if (P.closed) return;
    if (N.length > 2 && near(p, N[0], 11)) { P.closed = true; finish(); return; }
    let q = p; if (P.snapOn && e.e.shiftKey && N.length) q = snap45(p, N[N.length - 1]);
    N.push(mk(q.x, q.y)); P.sel = N.length - 1; P.drag = { i: N.length - 1, kind: 'pull' }; ED.canvas.requestRenderAll(); refreshInfo();
  }
  function onMove(e) {
    if (!P.on) return; let p = ptr(e); P.mouse = p; const N = P.nodes;
    if (P.drag) {
      const d = P.drag; const n = N[d.i];
      if (d.kind === 'pull') { n.ox = p.x - n.x; n.oy = p.y - n.y; if (!e.e.altKey) { n.ix = -n.ox; n.iy = -n.oy; } }
      else if (d.kind === 'move') { n.x = p.x - d.ox; n.y = p.y - d.oy; }
      else if (d.kind === 'out') { n.ox = p.x - n.x; n.oy = p.y - n.y; if (!e.e.altKey) { n.ix = -n.ox; n.iy = -n.oy; } }
      else if (d.kind === 'in') { n.ix = p.x - n.x; n.iy = p.y - n.y; if (!e.e.altKey) { n.ox = -n.ix; n.oy = -n.iy; } }
    } else if (!P.edit) P.hover = N.length > 2 && near(p, N[0], 11) ? 'first' : null;
    ED.canvas.requestRenderAll();
  }
  function onUp() { if (P.drag && P.edit) { P.drag = null; return; } P.drag = null; ED.canvas.requestRenderAll(); }
  function onDbl(e) { if (!P.on || P.edit) return; if (P.nodes.length >= 2) { /* the double click already placed an extra point: drop it */ const N = P.nodes; if (N.length > 2 && dist(N[N.length - 1], N[N.length - 2]) < 4) N.pop(); finish(); } }

  function autoSmooth(i) {
    const N = P.nodes; const n = N[i]; const a = N[(i - 1 + N.length) % N.length]; const b = N[(i + 1) % N.length]; if (!a || !b || a === n || b === n) return;
    const dx = b.x - a.x; const dy = b.y - a.y; const L = Math.hypot(dx, dy) || 1; const k = Math.min(dist(a, n), dist(b, n)) * 0.35;
    n.ox = dx / L * k; n.oy = dy / L * k; n.ix = -n.ox; n.iy = -n.oy;
  }
  function insertAt(p) {
    const N = P.nodes; const segs = N.length - 1 + (P.closed ? 1 : 0); let best = null;
    for (let i = 0; i < segs; i++) { const a = N[i]; const b = N[(i + 1) % N.length]; for (let t = 0.02; t < 1; t += 0.02) { const q = bez(a, b, t); const d = dist(p, q); if (!best || d < best.d) best = { d, i, t }; } }
    if (!best || best.d * ED.canvas.getZoom() > 12) return;
    const a = N[best.i]; const b = N[(best.i + 1) % N.length]; const t = best.t;
    // de Casteljau split keeps the curve shape exactly
    const P0 = [a.x, a.y]; const P1 = [a.x + a.ox, a.y + a.oy]; const P2 = [b.x + b.ix, b.y + b.iy]; const P3 = [b.x, b.y];
    const L = (u, v) => [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
    const A = L(P0, P1); const B = L(P1, P2); const C = L(P2, P3); const D = L(A, B); const E = L(B, C); const F = L(D, E);
    const nn = mk(F[0], F[1]); nn.ix = D[0] - F[0]; nn.iy = D[1] - F[1]; nn.ox = E[0] - F[0]; nn.oy = E[1] - F[1];
    a.ox = A[0] - a.x; a.oy = A[1] - a.y; b.ix = C[0] - b.x; b.iy = C[1] - b.y;
    N.splice(best.i + 1, 0, nn); P.sel = best.i + 1; ED.canvas.requestRenderAll();
  }
  function removeSel() {
    if (P.edit) { if (P.sel < 0 || P.nodes.length <= 2) return; P.nodes.splice(P.sel, 1); P.sel = -1; } else P.nodes.pop();
    P.closed = false; ED.canvas.requestRenderAll(); refreshInfo();
  }

  // ------------------------------------------------------------------ create / finish
  function style(extra = {}) {
    return { fill: P.fillOn && P.closed ? P.fill : 'rgba(0,0,0,0)', stroke: P.strokeOn ? P.stroke : null, strokeWidth: P.strokeOn ? P.width : 0, strokeLineJoin: P.join, strokeLineCap: P.cap, strokeUniform: true, objectCaching: true, ...extra };
  }
  function build(nodes, closed, st) {
    const o = new fabric.Path(pathData(nodes, closed), st);
    o.set('fsPen', { nodes: nodes.map((n) => ({ ...n })), closed });
    return o;
  }
  function finish() {
    const N = P.nodes;
    if (P.edit) return commitEdit();
    if (N.length < 2) { cancel(); return; }
    // a filled shape needs to be closed to fill; an open path is just a line
    const o = build(N, P.closed, style({ name: P.closed ? 'Pen shape' : 'Pen line' }));
    P.nodes = []; P.closed = false; P.drag = null; P.sel = -1;
    ED.canvas.add(o); ED.canvas.requestRenderAll(); ED.emit('objects'); refreshInfo();
    FS.toast(o.name === 'Pen shape' ? 'Shape added. Select it and use Edit points to adjust it.' : 'Line added', 'ok');
  }
  function cancel() { if (P.edit) { P.edit.visible = true; P.edit.dirty = true; } P.edit = null; P.nodes = []; P.closed = false; P.drag = null; P.sel = -1; ED.canvas.requestRenderAll(); refreshInfo(); }

  // ------------------------------------------------------------------ edit existing pen path
  ED.penEdit = (o) => {
    o = o || ED.active(); if (!o || !o.fsPen) return FS.toast('Select a shape made with the Pen tool first');
    if (guard()) return; ED.setPen(true, { keepNodes: true });
    const m = o.calcTransformMatrix(); const po = o.pathOffset || { x: 0, y: 0 };
    const T = (x, y) => fabric.util.transformPoint(new fabric.Point(x - po.x, y - po.y), m);
    P.nodes = o.fsPen.nodes.map((n) => { const a = T(n.x, n.y); const hi = T(n.x + n.ix, n.y + n.iy); const ho = T(n.x + n.ox, n.y + n.oy); return { x: a.x, y: a.y, ix: hi.x - a.x, iy: hi.y - a.y, ox: ho.x - a.x, oy: ho.y - a.y }; });
    P.closed = !!o.fsPen.closed; P.edit = o; P.sel = -1; ED.canvas.discardActiveObject(); o.visible = false; ED.canvas.requestRenderAll(); refreshInfo();
  };
  function commitEdit() {
    const old = P.edit; const nodes = P.nodes.map((n) => ({ ...n }));
    const keep = {}; ['fill', 'stroke', 'strokeWidth', 'strokeLineJoin', 'strokeLineCap', 'strokeDashArray', 'opacity', 'shadow', 'globalCompositeOperation', 'name', 'fsFx', 'strokeUniform', 'paintFirst'].forEach((k) => { if (old[k] !== undefined) keep[k] = old[k]; });
    const o = build(nodes, P.closed, { ...keep, objectCaching: true });
    const idx = ED.canvas.getObjects().indexOf(old); ED.loading = true; ED.canvas.remove(old); ED.canvas.insertAt(o, idx, false); ED.loading = false;
    P.edit = null; P.nodes = []; P.sel = -1; P.drag = null; ED.canvas.setActiveObject(o); ED.canvas.requestRenderAll(); ED.commit(); ED.emit('objects'); ED.emit('selection'); refreshInfo();
    ED.setPen(false);
  }

  // ------------------------------------------------------------------ on / off
  const saved = {};
  let hooked = false;
  function hook() {
    const c = ED.canvas; if (!c || hooked) return; hooked = true;
    c.on('mouse:down', onDown); c.on('mouse:move', onMove); c.on('mouse:up', onUp); c.on('mouse:dblclick', onDbl); c.on('after:render', drawOverlay);
    // double click on a pen shape (with the pen off) jumps straight into point editing
    c.on('mouse:dblclick', (e) => { if (!P.on && e.target && e.target.fsPen && !ED.readOnly) ED.penEdit(e.target); });
  }
  ED.setPen = (on, { keepNodes = false } = {}) => {
    const c = ED.canvas; if (!c) return; hook();
    if (on && guard()) on = false;
    if (on === P.on) { syncUi(); return; }
    if (on) {
      if (ED.draw && ED.draw.on) ED.setDrawing(false);
      Object.assign(saved, { selection: c.selection, skip: c.skipTargetFind, def: c.defaultCursor, hov: c.hoverCursor });
      c.discardActiveObject(); c.selection = false; c.skipTargetFind = true; c.defaultCursor = 'crosshair'; c.hoverCursor = 'crosshair';
      if (!keepNodes) { P.nodes = []; P.closed = false; }
    } else {
      if (P.edit) cancel();
      else if (P.nodes.length >= 2) finish();      // pressing the toggle with a line in progress keeps it
      P.nodes = []; P.closed = false; P.drag = null;
      c.selection = saved.selection !== undefined ? saved.selection : true; c.skipTargetFind = !!saved.skip; c.defaultCursor = saved.def || 'default'; c.hoverCursor = saved.hov || 'move';
    }
    P.on = on; c.requestRenderAll(); syncUi();
  };

  document.addEventListener('keydown', (e) => {
    const t = e.target; const typing = t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
    if (typing || e.ctrlKey || e.metaKey) return;
    if (!P.on) { if ((e.key === 'p' || e.key === 'P') && !e.altKey && ED.canvas) { e.preventDefault(); ED.setTab('pen'); ED.setPen(true); } return; }
    const k = e.key;
    if (k === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); finish(); if (P.edit === null && !P.nodes.length) { /* stay in pen mode for the next shape */ } }
    else if (k === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (P.edit || P.nodes.length) { cancel(); if (!P.nodes.length) ED.setPen(false); } else ED.setPen(false); }
    else if (k === 'Backspace' || k === 'Delete') { e.preventDefault(); e.stopImmediatePropagation(); removeSel(); }
  }, true);

  const baseSetTab = ED.setTab;
  ED.setTab = (k) => { if (k !== 'pen' && P.on) ED.setPen(false); baseSetTab(k); };

  // ------------------------------------------------------------------ panel
  function refreshInfo() { const el = $('#pen-info'); if (el) el.textContent = P.edit ? `Editing ${P.nodes.length} points. Drag points or handles, Alt+click a point to switch corner/smooth, Ctrl+click a line to add a point. Press Enter when done.` : P.nodes.length ? `${P.nodes.length} point${P.nodes.length === 1 ? '' : 's'} placed. Click the first point to close the shape, or press Enter to finish a line.` : (P.on ? 'Click on the canvas to place the first point. Drag as you click to pull out a curve.' : 'Turn the pen on, then click on the canvas.'); }
  function syncUi() { const t = $('#pen-toggle'); if (t) { t.classList.toggle('primary', P.on); t.textContent = P.on ? 'Pen is on (click to stop)' : 'Start drawing with the pen'; } refreshInfo(); }
  ED.registerPanel({
    key: 'pen', label: 'Pen', after: 'draw',
    svg: '<path d="m12 19 7-7 3 3-7 7z"/><path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18z"/><path d="m2 2 7.6 7.6"/><circle cx="11" cy="11" r="2"/>',
    html: () => {
      const sel = ED.active(); const isPen = !!(sel && sel.fsPen);
      return `<h3>Pen tool</h3><p class="small muted">Draw exact vector shapes point by point: panel cut-lines, swooshes, logos, door shapes. Click for a corner, click and drag for a smooth curve.</p>
        <div class="stack" style="gap:10px">
          <button class="btn ${P.on ? 'primary' : ''}" id="pen-toggle">${P.on ? 'Pen is on (click to stop)' : 'Start drawing with the pen'}</button>
          <div class="small muted" id="pen-info" style="min-height:2.6em"></div>
          <div class="row gap-s wrap-r"><button class="btn sm" id="pen-done" title="Enter">Finish</button><button class="btn sm" id="pen-undo" title="Backspace">Remove last point</button><button class="btn sm" id="pen-cancel" title="Esc">Cancel</button></div>
          <div class="prop-group" style="margin:6px 0 0"><b>Look of the next shape</b>
            <div class="row" style="align-items:end"><label class="f grow"><input type="checkbox" id="pen-fo" ${P.fillOn ? 'checked' : ''}> Fill</label><input type="color" id="pen-f" value="${P.fill}" style="max-width:70px"></div>
            <div class="row" style="align-items:end;margin-top:6px"><label class="f grow"><input type="checkbox" id="pen-so" ${P.strokeOn ? 'checked' : ''}> Outline</label><input type="color" id="pen-s" value="${P.stroke}" style="max-width:70px"></div>
            <div style="margin-top:8px"><label class="f">Outline width <span class="dim" id="pen-wv">${P.width}</span> px</label><input type="range" id="pen-w" min="1" max="120" value="${P.width}"></div>
            <div class="row" style="margin-top:8px"><div class="grow"><label class="f">Corners</label><select id="pen-j"><option value="round" ${P.join === 'round' ? 'selected' : ''}>Round</option><option value="miter" ${P.join === 'miter' ? 'selected' : ''}>Sharp</option><option value="bevel" ${P.join === 'bevel' ? 'selected' : ''}>Bevel</option></select></div><div class="grow"><label class="f">Line ends</label><select id="pen-c"><option value="round" ${P.cap === 'round' ? 'selected' : ''}>Round</option><option value="butt" ${P.cap === 'butt' ? 'selected' : ''}>Flat</option><option value="square" ${P.cap === 'square' ? 'selected' : ''}>Square</option></select></div></div>
            <label class="f opt" style="margin-top:8px"><input type="checkbox" id="pen-sn" ${P.snapOn ? 'checked' : ''}> Hold Shift to snap lines to 45°</label>
          </div>
          <div class="prop-group" style="margin:6px 0 0"><b>Existing pen shapes</b>
            <button class="btn sm" id="pen-edit" ${isPen ? '' : 'disabled'} style="width:100%">Edit points of the selected shape</button>
            <p class="small dim" style="margin:6px 0 0">${isPen ? 'Tip: you can also double-click a pen shape on the canvas.' : 'Select a shape you drew with the pen to edit its points. Double-clicking one also works.'}</p></div>
          <p class="small dim">Shortcut: <b>P</b> turns the pen on. <b>Enter</b> finishes, <b>Esc</b> cancels.</p>
        </div>`;
    },
    bind: (p) => {
      syncUi();
      $('#pen-toggle', p).onclick = () => ED.setPen(!P.on);
      $('#pen-done', p).onclick = () => { if (!P.on) return FS.toast('Turn the pen on first'); finish(); };
      $('#pen-undo', p).onclick = () => removeSel();
      $('#pen-cancel', p).onclick = () => { cancel(); };
      $('#pen-edit', p).onclick = () => ED.penEdit();
      const bind = (id, key, fn) => { const el = $(id, p); el.oninput = el.onchange = () => { P[key] = fn ? fn(el) : el.value; if (key === 'width') $('#pen-wv', p).textContent = P.width; }; };
      bind('#pen-f', 'fill'); bind('#pen-s', 'stroke'); bind('#pen-w', 'width', (e) => Number(e.value)); bind('#pen-j', 'join'); bind('#pen-c', 'cap');
      bind('#pen-fo', 'fillOn', (e) => e.checked); bind('#pen-so', 'strokeOn', (e) => e.checked); bind('#pen-sn', 'snapOn', (e) => e.checked);
    },
  });
  ED.on('selection', () => { const b = $('#pen-edit'); if (b) { const a = ED.active(); b.disabled = !(a && a.fsPen); } });
  ED.on('section', () => { if (P.on) { P.nodes = []; P.edit = null; P.closed = false; ED.canvas.discardActiveObject(); ED.canvas.selection = false; ED.canvas.skipTargetFind = true; } });

  // Edit points button in the Properties panel for pen shapes
  const baseProps = ED.renderProps;
  ED.renderProps = function () {
    baseProps.apply(this, arguments);
    const body = $('#right-body'); const a = ED.active(); if (!body || !a || !a.fsPen || ED.activeList().length !== 1 || !$('#p-x', body)) return;
    const g = document.createElement('div'); g.className = 'prop-group'; g.innerHTML = '<b>Pen shape</b><button class="btn sm" id="pp-edit" style="width:100%">Edit points</button>';
    body.appendChild(g); $('#pp-edit', g).onclick = () => ED.penEdit(a);
  };
})();
