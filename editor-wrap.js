/* FleetStudio: car silhouette detection + Auto-wrap.
 * ED.silhouette(versionId) works out the real outline of the car on a template image (the part that is vehicle, not empty
 * background) by flood-filling the background from the edges, so windows and gaps inside the outline still count as car.
 * Auto-wrap uses it to fit a picture / colour / gradient / pattern over the whole car body and clip it to that outline.
 * The 3D fold-up preview and the rule-line tool use the same outline. */
(function () {
  const esc = FS.esc; const $ = (s, r = document) => r.querySelector(s);
  const guard = () => { if (ED.readOnly) { FS.toast('This design is read-only', 'err'); return true; } return false; };
  ED.PROPS.push('fsWrap');

  // ------------------------------------------------------------------ image loading (cached)
  const imgCache = new Map();
  ED.loadImage = (url) => { if (!imgCache.has(url)) imgCache.set(url, new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = () => { imgCache.delete(url); rej(new Error('Could not load image')); }; i.src = url; })); return imgCache.get(url); };

  // ------------------------------------------------------------------ silhouette
  const silCache = new Map();
  /**
   * -> { W, H, sc, w, h, solid: Uint8Array (w*h, 1 = car), fraction, detected, body: {x,y,w,h} (template px), maskCanvas, crop(bbox) }
   * `solid` is at reduced resolution (sc). Falls back to the full rectangle when the template has no usable outline.
   */
  ED.silhouette = (versionId, { max = 360 } = {}) => {
    const key = `${versionId}:${max}`;
    if (!silCache.has(key)) silCache.set(key, (async () => {
      const img = await ED.loadImage(`/api/template-versions/${versionId}/image`);
      const W = img.naturalWidth; const H = img.naturalHeight; const sc = Math.min(1, max / Math.max(W, H));
      const w = Math.max(2, Math.round(W * sc)); const h = Math.max(2, Math.round(H * sc));
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const cx = cv.getContext('2d', { willReadFrequently: true });
      cx.drawImage(img, 0, 0, w, h); const px = cx.getImageData(0, 0, w, h).data; const n = w * h;
      let clear = 0; for (let i = 3; i < px.length; i += 4) if (px[i] < 200) clear++;
      const alphaMode = clear / n > 0.02;
      let ink = new Uint8Array(n);
      if (alphaMode) { for (let i = 0; i < n; i++) ink[i] = px[i * 4 + 3] >= 24 ? 1 : 0; } else {
        const counts = new Map(); const add = (x, y) => { const i = (y * w + x) * 4; const k = `${px[i] >> 4},${px[i + 1] >> 4},${px[i + 2] >> 4}`; counts.set(k, (counts.get(k) || 0) + 1); };
        for (let x = 0; x < w; x++) { add(x, 0); add(x, h - 1); } for (let y = 0; y < h; y++) { add(0, y); add(w - 1, y); }
        const bg = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0].split(',').map((v) => (Number(v) << 4) + 8);
        for (let i = 0; i < n; i++) ink[i] = (Math.abs(px[i * 4] - bg[0]) + Math.abs(px[i * 4 + 1] - bg[1]) + Math.abs(px[i * 4 + 2] - bg[2]) > 60 && px[i * 4 + 3] > 24) ? 1 : 0;
      }
      // seal tiny gaps in thin outlines (3x3 dilation), then flood the outside from every border pixel
      const blocked = new Uint8Array(n);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { if (!ink[y * w + x]) continue; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx; const yy = y + dy; if (xx >= 0 && yy >= 0 && xx < w && yy < h) blocked[yy * w + xx] = 1; } }
      const outside = new Uint8Array(n); const q = new Int32Array(n); let qh = 0; let qt = 0;
      const push = (i) => { if (!blocked[i] && !outside[i]) { outside[i] = 1; q[qt++] = i; } };
      for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); } for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
      while (qh < qt) { const i = q[qh++]; const x = i % w; const y = (i / w) | 0; if (x > 0) push(i - 1); if (x < w - 1) push(i + 1); if (y > 0) push(i - w); if (y < h - 1) push(i + w); }
      let solid = new Uint8Array(n); let count = 0; for (let i = 0; i < n; i++) { solid[i] = outside[i] ? 0 : 1; count += solid[i]; }
      let detected = true; let fraction = count / n;
      // box of the detected car
      let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (solid[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      const boxArea = x1 >= 0 ? (x1 - x0 + 1) * (y1 - y0 + 1) : 0;
      if (!boxArea || count / boxArea < 0.12 || boxArea < n * 0.04) { solid = new Uint8Array(n).fill(1); x0 = 0; y0 = 0; x1 = w - 1; y1 = h - 1; fraction = 1; detected = false; }
      const mc = document.createElement('canvas'); mc.width = w; mc.height = h; const mx = mc.getContext('2d'); const id = mx.createImageData(w, h);
      for (let i = 0; i < n; i++) { const o = i * 4; id.data[o] = id.data[o + 1] = id.data[o + 2] = 255; id.data[o + 3] = solid[i] ? 255 : 0; } mx.putImageData(id, 0, 0);
      const body = { x: Math.floor(x0 / sc), y: Math.floor(y0 / sc), w: Math.min(W, Math.ceil((x1 - x0 + 1) / sc)), h: Math.min(H, Math.ceil((y1 - y0 + 1) / sc)) };
      return {
        W, H, sc, w, h, solid, fraction, detected, body, maskCanvas: mc,
        /** mask restricted to a template-pixel box, as { w, h, data } */
        crop(b) {
          const bx = Math.max(0, Math.floor(b.x * sc)); const by = Math.max(0, Math.floor(b.y * sc)); const bw = Math.max(1, Math.min(w - bx, Math.round(b.w * sc))); const bh = Math.max(1, Math.min(h - by, Math.round(b.h * sc)));
          const out = new Uint8Array(bw * bh); for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) out[y * bw + x] = solid[(by + y) * w + bx + x];
          return { w: bw, h: bh, data: out };
        },
      };
    })());
    return silCache.get(key);
  };

  /** fabric clip object (absolute, in template coordinates) from a silhouette */
  const maskClip = (sil, W, H) => new fabric.Image(sil.maskCanvas, { left: 0, top: 0, originX: 'left', originY: 'top', scaleX: W / sil.w, scaleY: H / sil.h, absolutePositioned: true });
  ED.silhouetteClip = maskClip;

  // outline preview on the canvas
  const OV = { on: false, key: null, cv: null };
  function hookOverlay() {
    const c = ED.canvas; if (!c || c.__fsOutline) return; c.__fsOutline = true;
    c.on('after:render', () => { if (!OV.on || !OV.cv || OV.key !== ED.activeKey) return; const z = c.getZoom(); const s = ED.section(); const ctx = c.getContext(); ctx.save(); ctx.globalAlpha = 0.34; ctx.drawImage(OV.cv, 0, 0, s.width * z, s.height * z); ctx.restore(); });
  }
  ED.showOutline = async (on) => {
    hookOverlay(); OV.on = on;
    if (on) {
      const s = ED.section(); const sil = await ED.silhouette(s.versionId); OV.key = ED.activeKey;
      const t = document.createElement('canvas'); t.width = sil.w; t.height = sil.h; const x = t.getContext('2d'); x.drawImage(sil.maskCanvas, 0, 0); x.globalCompositeOperation = 'source-in'; x.fillStyle = '#2dd4bf'; x.fillRect(0, 0, sil.w, sil.h); OV.cv = t;
      if (!sil.detected) FS.toast('No clear car outline found on this template: the whole template area is used.', '');
    }
    ED.canvas.requestRenderAll();
  };
  ED.on('section', () => { if (OV.on) ED.showOutline(true); });

  // ------------------------------------------------------------------ uploads helpers
  ED.uploadBlob = async (blob, name) => {
    const d = await FS.api(`/api/uploads?name=${encodeURIComponent(name)}`, { method: 'POST', body: await blob.arrayBuffer(), headers: { 'Content-Type': 'application/octet-stream' } });
    return d.upload;
  };
  const canvasBlob = (cv) => new Promise((res) => cv.toBlob(res, 'image/png'));

  // ------------------------------------------------------------------ the wrap itself
  const W = { src: 'colour', color: '#14307a', c2: '#56a8e8', angle: 90, fit: 'cover', tile: 30, rot: 0, scope: 'all', clip: true, mirror: true, replace: true, upload: null, uploads: null, opacity: 100 };
  ED.wrapState = W;

  const gradientFor = (w, h, c1, c2, angle) => {
    const a = (angle - 90) * Math.PI / 180; const dx = Math.cos(a); const dy = Math.sin(a); const half = (Math.abs(dx) * w + Math.abs(dy) * h) / 2;
    return new fabric.Gradient({ type: 'linear', gradientUnits: 'pixels', coords: { x1: w / 2 - dx * half, y1: h / 2 - dy * half, x2: w / 2 + dx * half, y2: h / 2 + dy * half }, colorStops: [{ offset: 0, color: c1 }, { offset: 1, color: c2 }] });
  };

  /** Build the wrap object for the section currently loaded in the canvas. */
  async function buildWrap(secKey, srcUrl, imgEl) {
    const s = ED.data.sections[secKey]; const sil = await ED.silhouette(s.versionId); const b = sil.body; const common = { name: 'Auto wrap', fsKind: 'wrap', opacity: W.opacity / 100, strokeUniform: true };
    let o;
    if (W.src === 'colour') o = new fabric.Rect({ ...common, left: b.x, top: b.y, width: b.w, height: b.h, fill: W.color });
    else if (W.src === 'gradient') o = new fabric.Rect({ ...common, left: b.x, top: b.y, width: b.w, height: b.h, fill: gradientFor(b.w, b.h, W.color, W.c2, W.angle) });
    else {
      const iw = imgEl.naturalWidth || imgEl.width; const ih = imgEl.naturalHeight || imgEl.height; const flip = W.mirror && s.role === 'right';
      if (W.fit === 'tile') {
        const k = Math.max(0.01, (b.w * W.tile / 100) / iw); const r = W.rot * Math.PI / 180;
        const pat = new fabric.Pattern({ source: imgEl, repeat: 'repeat', crossOrigin: 'anonymous', patternTransform: [k * Math.cos(r), k * Math.sin(r), -k * Math.sin(r), k * Math.cos(r), 0, 0] });
        o = new fabric.Rect({ ...common, left: b.x, top: b.y, width: b.w, height: b.h, fill: pat, flipX: flip });
      } else {
        const sx = W.fit === 'stretch' ? b.w / iw : W.fit === 'contain' ? Math.min(b.w / iw, b.h / ih) : Math.max(b.w / iw, b.h / ih);
        const sy = W.fit === 'stretch' ? b.h / ih : sx;
        o = new fabric.Image(imgEl, { ...common, left: b.x + b.w / 2, top: b.y + b.h / 2, originX: 'center', originY: 'center', scaleX: sx, scaleY: sy, angle: W.rot, flipX: flip, fsKind: 'wrap', fsSrc: srcUrl });
      }
    }
    // an image that does not fill the body (contain) still must not spill outside it: clip to the outline, or at least to the body box
    if (W.clip) o.clipPath = maskClip(sil, s.width, s.height);
    return o;
  }

  async function sourceImage() {
    if (W.src === 'colour' || W.src === 'gradient') return { url: null, el: null };
    if (W.src === 'selection') {
      const a = ED.active(); if (!a) throw new Error('Select something on the canvas first, or choose another source');
      if (a.type === 'image' && a.fsSrc && !(a.filters && a.filters.length)) return { url: a.fsSrc, el: await ED.loadImage(a.fsSrc) };
      const cv = a.toCanvasElement({ multiplier: 1 }); const big = Math.max(cv.width, cv.height);
      let use = cv; if (big > 2048) { use = document.createElement('canvas'); const k = 2048 / big; use.width = Math.round(cv.width * k); use.height = Math.round(cv.height * k); use.getContext('2d').drawImage(cv, 0, 0, use.width, use.height); }
      const up = await ED.uploadBlob(await canvasBlob(use), 'Wrap source'); W.uploads = null;
      return { url: up.url, el: await ED.loadImage(up.url) };
    }
    if (!W.upload) throw new Error('Choose or upload an image first');
    return { url: W.upload.url, el: await ED.loadImage(W.upload.url) };
  }

  ED.autoWrap = async () => {
    if (guard()) return;
    let src; try { src = await sourceImage(); } catch (e) { return FS.toast(e.message, 'err'); }
    const keys = W.scope === 'this' ? [ED.activeKey] : W.scope === 'sides' ? ED.data.sectionOrder.filter((k) => ['left', 'right'].includes(ED.data.sections[k].role)) : ED.data.sectionOrder.slice();
    if (!keys.length) return FS.toast('No sections to wrap', 'err');
    const cur = ED.activeKey; ED.storeActive(); let n = 0; const btn = $('#wr-go'); if (btn) { btn.disabled = true; btn.textContent = 'Wrapping…'; }
    try {
      for (const k of keys) {
        await ED.loadSection(k);
        if (W.replace) { const old = ED.canvas.getObjects().filter((o) => o.fsKind === 'wrap'); if (old.length) { ED.loading = true; old.forEach((o) => ED.canvas.remove(o)); ED.loading = false; } }
        const o = await buildWrap(k, src.url, src.el); ED.canvas.add(o); ED.canvas.sendToBack(o); ED.commit(); n++;
      }
    } catch (e) { FS.toast(e.message, 'err'); } finally { await ED.loadSection(cur); if (btn) { btn.disabled = false; btn.textContent = 'Wrap the car'; } }
    ED.canvas.discardActiveObject(); ED.emit('objects'); ED.markDirty();
    FS.toast(`Wrapped ${n} section${n === 1 ? '' : 's'}${W.clip ? ', clipped to the car outline' : ''}`, 'ok');
  };
  ED.removeWraps = async () => {
    if (guard()) return; const cur = ED.activeKey; ED.storeActive(); let n = 0;
    for (const k of ED.data.sectionOrder) { const objs = ED.data.sections[k].canvas.objects; const keep = objs.filter((o) => o.fsKind !== 'wrap'); if (keep.length !== objs.length) { n += objs.length - keep.length; ED.data.sections[k].canvas.objects = keep; } }
    ED.activeKey = null; await ED.loadSection(cur); ED.histories = {}; ED.markDirty(); FS.toast(n ? `Removed ${n} wrap layer${n === 1 ? '' : 's'}` : 'No wrap layers to remove', n ? 'ok' : '');
  };

  // ------------------------------------------------------------------ panel
  ED.registerPanel({
    key: 'wrap', label: 'Wrap', after: 'uploads',
    svg: '<path d="M4 15c0-4 3-6 8-6s8 2 8 6v2H4z"/><path d="M7 15a2 2 0 1 0 4 0M13 15a2 2 0 1 0 4 0"/><path d="M3 5c3 2 6 2 9 0s6-2 9 0"/>',
    html: async () => {
      if (!W.uploads) { try { W.uploads = (await FS.api('/api/uploads')).uploads.filter((u) => u.kind === 'image').slice(0, 12); } catch { W.uploads = []; } }
      const sel = ED.active(); const hasSel = !!sel;
      const radio = (v, l, extra = '') => `<label class="f opt"><input type="radio" name="wr-src" value="${v}" ${W.src === v ? 'checked' : ''} ${extra}> ${l}</label>`;
      const sel2 = (id, list, cur) => `<select id="${id}">${list.map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
      return `<h3>Auto-wrap the car</h3>
        <p class="small muted">Fit a picture, colour, gradient or repeating pattern over the whole vehicle in one click. FleetStudio finds the real outline of the car on every template and keeps the wrap inside it.</p>
        <div class="prop-group"><b>What to wrap with</b>
          ${radio('colour', 'Solid colour')}${radio('gradient', 'Gradient')}${radio('upload', 'An image from your uploads')}${radio('selection', 'The object I have selected' + (hasSel ? '' : ' <span class="dim">(nothing selected)</span>'), hasSel ? '' : 'disabled')}
          <div id="wr-colour" class="${W.src === 'colour' || W.src === 'gradient' ? '' : 'hidden'}"><div class="row" style="margin-top:8px"><div class="grow"><label class="f">Colour</label><input type="color" id="wr-c1" value="${W.color}"></div><div class="grow ${W.src === 'gradient' ? '' : 'hidden'}" id="wr-c2w"><label class="f">Second colour</label><input type="color" id="wr-c2" value="${W.c2}"></div></div>
          <div class="${W.src === 'gradient' ? '' : 'hidden'}" id="wr-angw" style="margin-top:8px"><label class="f">Gradient angle <span class="dim" id="wr-av">${W.angle}</span>°</label><input type="range" id="wr-ang" min="0" max="360" value="${W.angle}"></div></div>
          <div id="wr-img" class="${W.src === 'upload' ? '' : 'hidden'}" style="margin-top:8px"><div class="lib-grid wr-ups">${(W.uploads || []).map((u) => `<div class="lib-item ${W.upload && W.upload.id === u.id ? 'on' : ''}" data-wu="${u.id}" title="${esc(u.name || '')}"><img src="${u.url}" alt="${esc(u.name || '')}"></div>`).join('') || '<div class="small dim" style="grid-column:1/-1">No uploads yet.</div>'}</div>
            <button class="btn sm" id="wr-up" style="margin-top:8px;width:100%">Upload a new image…</button><input type="file" id="wr-file" accept="image/png,image/jpeg,image/svg+xml" class="hidden"></div>
        </div>
        <div class="prop-group ${W.src === 'colour' || W.src === 'gradient' ? 'hidden' : ''}" id="wr-fitg"><b>How it fits</b>
          ${sel2('wr-fit', [['cover', 'Cover the whole car body'], ['contain', 'Fit inside the car body'], ['stretch', 'Stretch to the car body'], ['tile', 'Repeat as a pattern']], W.fit)}
          <div class="${W.fit === 'tile' ? '' : 'hidden'}" id="wr-tilew" style="margin-top:8px"><label class="f">Pattern size <span class="dim" id="wr-tv">${W.tile}</span>% of the car</label><input type="range" id="wr-tile" min="2" max="100" value="${W.tile}"></div>
          <div style="margin-top:8px"><label class="f">Rotate <span class="dim" id="wr-rv">${W.rot}</span>°</label><input type="range" id="wr-rot" min="-180" max="180" value="${W.rot}"></div>
        </div>
        <div class="prop-group"><b>Where</b>
          ${sel2('wr-scope', [['all', 'Every section'], ['sides', 'Left and right sides only'], ['this', 'Only the section I am editing']], W.scope)}
          <label class="f opt" style="margin-top:8px"><input type="checkbox" id="wr-clip" ${W.clip ? 'checked' : ''}> Keep it inside the car outline</label>
          <label class="f opt"><input type="checkbox" id="wr-mirror" ${W.mirror ? 'checked' : ''}> Mirror pictures on right-side sections</label>
          <label class="f opt"><input type="checkbox" id="wr-replace" ${W.replace ? 'checked' : ''}> Replace my earlier wrap</label>
          <div style="margin-top:8px"><label class="f">Opacity <span class="dim" id="wr-ov">${W.opacity}</span>%</label><input type="range" id="wr-op" min="5" max="100" value="${W.opacity}"></div></div>
        <div class="stack" style="gap:8px"><button class="btn primary" id="wr-go">Wrap the car</button><button class="btn sm" id="wr-out">${'Show the detected car outline'}</button><button class="btn sm" id="wr-rm">Remove all wraps</button></div>
        <p class="small dim" style="margin-top:10px">The wrap is added at the very back as a normal layer called <b>Auto wrap</b>, so your stripes, text and logos stay on top. Move it, resize it or delete it like anything else.</p>`;
    },
    bind: (p) => {
      const rerender = () => ED.renderPanel();
      p.querySelectorAll('[name="wr-src"]').forEach((r) => r.onchange = () => { W.src = r.value; rerender(); });
      const bindv = (id, key, num, label) => { const el = $(id, p); if (!el) return; el.oninput = () => { W[key] = num ? Number(el.value) : el.value; if (label) $(label, p).textContent = el.value; }; };
      bindv('#wr-c1', 'color'); bindv('#wr-c2', 'c2'); bindv('#wr-ang', 'angle', true, '#wr-av'); bindv('#wr-tile', 'tile', true, '#wr-tv'); bindv('#wr-rot', 'rot', true, '#wr-rv'); bindv('#wr-op', 'opacity', true, '#wr-ov');
      $('#wr-fit', p).onchange = (e) => { W.fit = e.target.value; rerender(); };
      $('#wr-scope', p).onchange = (e) => { W.scope = e.target.value; };
      [['#wr-clip', 'clip'], ['#wr-mirror', 'mirror'], ['#wr-replace', 'replace']].forEach(([id, k]) => { $(id, p).onchange = (e) => { W[k] = e.target.checked; }; });
      p.querySelectorAll('[data-wu]').forEach((el) => el.onclick = () => { W.upload = (W.uploads || []).find((u) => u.id === el.dataset.wu) || null; p.querySelectorAll('[data-wu]').forEach((x) => x.classList.toggle('on', x === el)); });
      const file = $('#wr-file', p); if ($('#wr-up', p)) $('#wr-up', p).onclick = () => file.click();
      if (file) file.onchange = async () => { const f = file.files[0]; if (!f) return; try { const u = await ED.uploadBlob(f, f.name); W.upload = u; W.uploads = null; rerender(); } catch (e) { FS.toast(e.message, 'err'); } };
      $('#wr-go', p).onclick = () => ED.autoWrap();
      $('#wr-rm', p).onclick = () => ED.removeWraps();
      const out = $('#wr-out', p); out.textContent = OV.on ? 'Hide the detected car outline' : 'Show the detected car outline';
      out.onclick = async () => { await ED.showOutline(!OV.on); out.textContent = OV.on ? 'Hide the detected car outline' : 'Show the detected car outline'; };
    },
  });
  ED.on('selection', () => { if (ED.panelState && ED.panelState.tab === 'wrap') { const r = document.querySelector('input[name="wr-src"][value="selection"]'); if (r) r.disabled = !ED.active(); } });
})();
