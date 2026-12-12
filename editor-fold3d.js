/* FleetStudio fold-up 3D preview.
 * Every vehicle gets a 3D model, even without a .glb: the flat template "photos" are folded together into a solid.
 *   1. Left/Right, Front/Back and Top/Bottom templates are placed on the faces of a box (like folding a paper net).
 *   2. Their car outlines (found with ED.silhouette) are carved against each other (a visual hull), so the box becomes the
 *      car's shape: the roofline from the side view, the width from the front view, the plan shape from the top view.
 *   3. The carved volume is smoothed into a mesh and painted by projecting each template (with your livery on it) back onto it.
 * Whatever you draw updates the model live. Sections can be reassigned to a face and flipped in the panel. */
(function () {
  const esc = FS.esc; const $ = (s, r = document) => r.querySelector(s);
  const THREE_BASE = 'https://cdn.jsdelivr.net/npm/three@0.128.0';
  const loadScript = (src) => new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`)) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); });
  const FACES = ['left', 'right', 'front', 'back', 'top', 'bottom'];
  const FACE_LABEL = { left: 'Left side', right: 'Right side', front: 'Front', back: 'Back', top: 'Top / roof', bottom: 'Underside', off: 'Not used' };

  // ------------------------------------------------------------------ settings
  function S() {
    const st = (ED.data.settings = ED.data.settings || {}); const f = (st.fold = st.fold || {});
    if (f.paint === undefined) Object.assign(f, { paint: '#f1f3f6', details: true, wheels: true, wScale: 1, hScale: 1 });
    f.assign = f.assign || {};
    // default: first section of each role takes that face; anything new gets a sensible default, saved choices win
    const taken = new Set(Object.values(f.assign).filter((a) => a.face !== 'off').map((a) => a.face));
    for (const k of ED.data.sectionOrder) {
      if (!ED.data.sections[k] || f.assign[k]) continue; const sec = ED.data.sections[k]; const role = sec.role;
      if (FACES.includes(role) && !taken.has(role)) { taken.add(role); const b = ED.bbox(k); f.assign[k] = { face: role, flip: false, rot: (role === 'top' || role === 'bottom') && b.w > b.h * 1.15 ? 1 : 0 }; } else f.assign[k] = { face: 'off', flip: false, rot: 0 };
    }
    for (const k of Object.keys(f.assign)) if (!ED.data.sections[k]) delete f.assign[k];
    return f;
  }
  const faceMap = () => { const m = {}; const f = S(); for (const [k, a] of Object.entries(f.assign)) if (a.face !== 'off' && !m[a.face]) m[a.face] = { key: k, ...a }; return m; };

  // ------------------------------------------------------------------ image helpers
  function orientCanvas(src, rot, flip) {
    const w = src.width; const h = src.height; const odd = rot % 2 === 1; const dw = odd ? h : w; const dh = odd ? w : h;
    const c = document.createElement('canvas'); c.width = dw; c.height = dh; const x = c.getContext('2d');
    if (flip) { x.translate(dw, 0); x.scale(-1, 1); }
    if (rot === 1) { x.translate(h, 0); x.rotate(Math.PI / 2); } else if (rot === 2) { x.translate(w, h); x.rotate(Math.PI); } else if (rot === 3) { x.translate(0, w); x.rotate(-Math.PI / 2); }
    x.drawImage(src, 0, 0); return c;
  }
  function orientMask(m, rot, flip) {
    const odd = rot % 2 === 1; const dw = odd ? m.h : m.w; const dh = odd ? m.w : m.h; const out = new Uint8Array(dw * dh);
    for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
      const fx = flip ? dw - 1 - x : x; let sx; let sy;
      if (rot === 0) { sx = fx; sy = y; } else if (rot === 1) { sx = y; sy = m.h - 1 - fx; } else if (rot === 2) { sx = m.w - 1 - fx; sy = m.h - 1 - y; } else { sx = m.w - 1 - y; sy = fx; }
      out[y * dw + x] = m.data[sy * m.w + sx];
    }
    return { w: dw, h: dh, data: out };
  }
  const flipCanvas = (c) => orientCanvas(c, 0, true);

  /** Template (multiply, optional) + livery artwork for one section, cropped to the template's content area and oriented. */
  async function bakeFace(a, f, size = 1024) {
    const sec = ED.data.sections[a.key]; const b = ED.bbox(a.key); const sc = Math.min(1, size / Math.max(b.w, b.h));
    const cw = Math.max(2, Math.round(b.w * sc)); const ch = Math.max(2, Math.round(b.h * sc));
    const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch; const x = cv.getContext('2d');
    x.fillStyle = f.paint; x.fillRect(0, 0, cw, ch);
    if (f.details) { try { const img = await ED.loadImage(`/api/template-versions/${sec.versionId}/image`); x.globalCompositeOperation = 'multiply'; x.drawImage(img, b.x, b.y, b.w, b.h, 0, 0, cw, ch); x.globalCompositeOperation = 'source-over'; } catch { /* template missing */ } }
    const art = await ED.renderArtwork(a.key, sc); x.drawImage(art.lowerCanvasEl, b.x * sc, b.y * sc, b.w * sc, b.h * sc, 0, 0, cw, ch); art.dispose();
    return orientCanvas(cv, a.rot || 0, !!a.flip);
  }
  async function maskFor(a) { const sec = ED.data.sections[a.key]; const sil = await ED.silhouette(sec.versionId); return orientMask(sil.crop(ED.bbox(a.key)), a.rot || 0, !!a.flip); }

  // ------------------------------------------------------------------ hull -> mesh
  const inside = (m, u, v) => { if (u < 0 || u > 1 || v < 0 || v > 1) return false; return m.data[Math.min(m.h - 1, (v * m.h) | 0) * m.w + Math.min(m.w - 1, (u * m.w) | 0)] === 1; };

  function surfaceNets(f, nx, ny, nz) {
    const cx = nx - 1; const cy = ny - 1; const vid = new Int32Array(cx * cy * (nz - 1)).fill(-1); const pos = [];
    const C = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
    const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    const v = new Float32Array(8);
    for (let z = 0; z < nz - 1; z++) for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
      let neg = 0; for (let i = 0; i < 8; i++) { const c = C[i]; v[i] = f[(x + c[0]) + nx * ((y + c[1]) + ny * (z + c[2]))]; if (v[i] < 0) neg++; }
      if (neg === 0 || neg === 8) continue;
      let sx = 0; let sy = 0; let sz = 0; let n = 0;
      for (const [a, b] of E) { if ((v[a] < 0) === (v[b] < 0)) continue; const t = v[a] / (v[a] - v[b]); sx += C[a][0] + t * (C[b][0] - C[a][0]); sy += C[a][1] + t * (C[b][1] - C[a][1]); sz += C[a][2] + t * (C[b][2] - C[a][2]); n++; }
      vid[x + cx * (y + cy * z)] = pos.length / 3; pos.push(x + sx / n, y + sy / n, z + sz / n);
    }
    const idx = []; const cid = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= cx || y >= cy || z >= nz - 1 ? -1 : vid[x + cx * (y + cy * z)]);
    const quad = (q, axis, outPositive) => {
      if (q.some((i) => i < 0)) return;
      const P = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
      const a = P(q[0]); const b = P(q[1]); const c = P(q[2]); const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const nrm = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; const flip = (nrm[axis] > 0) !== outPositive;
      const o = flip ? [q[0], q[3], q[2], q[1]] : q; idx.push(o[0], o[1], o[2], o[0], o[2], o[3]);
    };
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const a = f[x + nx * (y + ny * z)] < 0;
      if (x + 1 < nx && a !== (f[(x + 1) + nx * (y + ny * z)] < 0)) quad([cid(x, y - 1, z - 1), cid(x, y, z - 1), cid(x, y, z), cid(x, y - 1, z)], 0, a);
      if (y + 1 < ny && a !== (f[x + nx * ((y + 1) + ny * z)] < 0)) quad([cid(x - 1, y, z - 1), cid(x, y, z - 1), cid(x, y, z), cid(x - 1, y, z)], 1, a);
      if (z + 1 < nz && a !== (f[x + nx * (y + ny * (z + 1))] < 0)) quad([cid(x - 1, y - 1, z), cid(x, y - 1, z), cid(x, y, z), cid(x - 1, y, z)], 2, a);
    }
    return { pos, idx };
  }

  /** build the carved, smoothed body. returns { geometry, L, H, W } in model units (length along +x = nose). */
  async function buildBody(fm, f) {
    const masks = {}; for (const face of FACES) if (fm[face]) masks[face] = await maskFor(fm[face]);
    const dimOf = (face) => (masks[face] ? { w: masks[face].w, h: masks[face].h } : null);
    const side = dimOf('right') || dimOf('left'); const front = dimOf('front') || dimOf('back'); const top = dimOf('top') || dimOf('bottom');
    const L = 4; let H = side ? L * side.h / side.w : (front ? 1.5 : 1.4); let W;
    if (front) W = H * front.w / front.h; else if (top) W = L * top.w / top.h; else W = L * 0.42;
    if (!side && top) { /* no side view: take the height from the front view proportions */ }
    H *= f.hScale; W *= f.wScale;
    const nx0 = 120; const dx = L / nx0; const ny0 = Math.max(6, Math.ceil(H / dx)); const nz0 = Math.max(6, Math.ceil(W / dx)); const pad = 3;
    const nx = nx0 + pad * 2; const ny = ny0 + pad * 2; const nz = nz0 + pad * 2; const occ = new Float32Array(nx * ny * nz);
    const sideM = masks.right || masks.left; const sideFlip = !masks.right; const frontM = masks.front || masks.back; const frontFlip = !masks.front; const topM = masks.top || masks.bottom; const topFlip = !masks.top;
    for (let k = 0; k < nz0; k++) for (let j = 0; j < ny0; j++) for (let i = 0; i < nx0; i++) {
      const xn = (i + 0.5) / nx0; const yn = (j + 0.5) / ny0; const zn = (k + 0.5) / nz0; let ok = true;
      if (sideM) ok = inside(sideM, sideFlip ? 1 - xn : xn, 1 - yn);
      if (ok) ok = frontM ? inside(frontM, frontFlip ? zn : 1 - zn, 1 - yn) : (Math.pow(Math.abs(zn * 2 - 1), 4) + Math.pow(Math.abs(yn * 2 - 1), 4) <= 1);
      if (ok) ok = topM ? inside(topM, topFlip ? 1 - zn : zn, 1 - xn) : (Math.pow(Math.abs(zn * 2 - 1), 3.2) + Math.pow(Math.abs(xn * 2 - 1), 3.2) <= 1);
      if (ok) occ[(i + pad) + nx * ((j + pad) + ny * (k + pad))] = 1;
    }
    // smooth (3 passes of a 1-2-1 blur on every axis)
    const tmp = new Float32Array(occ.length);
    const blur = (src, dst, step, n, stride2, n2, stride3, n3) => { for (let c = 0; c < n3; c++) for (let b = 0; b < n2; b++) { const base = b * stride2 + c * stride3; for (let a = 0; a < n; a++) { const i = base + a * step; const p = a > 0 ? src[i - step] : src[i]; const q = a < n - 1 ? src[i + step] : src[i]; dst[i] = (p + 2 * src[i] + q) * 0.25; } } };
    let A = occ; let Bf = tmp;
    for (let pass = 0; pass < 2; pass++) { blur(A, Bf, 1, nx, nx, ny, nx * ny, nz); [A, Bf] = [Bf, A]; blur(A, Bf, nx, ny, 1, nx, nx * ny, nz); [A, Bf] = [Bf, A]; blur(A, Bf, nx * ny, nz, 1, nx, nx, ny); [A, Bf] = [Bf, A]; }
    const field = new Float32Array(A.length); for (let i = 0; i < A.length; i++) field[i] = 0.5 - A[i];
    const { pos, idx } = surfaceNets(field, nx, ny, nz);
    const P = new Float32Array(pos.length); const zmin = -W / 2;
    for (let i = 0; i < pos.length; i += 3) { P[i] = (pos[i] - pad + 0.5) * dx; P[i + 1] = (pos[i + 1] - pad + 0.5) * dx; P[i + 2] = zmin + (pos[i + 2] - pad + 0.5) * dx; }
    const N = new Float32Array(P.length);
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 3; const b = idx[t + 1] * 3; const c = idx[t + 2] * 3;
      const ux = P[b] - P[a]; const uy = P[b + 1] - P[a + 1]; const uz = P[b + 2] - P[a + 2]; const vx = P[c] - P[a]; const vy = P[c + 1] - P[a + 1]; const vz = P[c + 2] - P[a + 2];
      const nx_ = uy * vz - uz * vy; const ny_ = uz * vx - ux * vz; const nz_ = ux * vy - uy * vx;
      for (const o of [a, b, c]) { N[o] += nx_; N[o + 1] += ny_; N[o + 2] += nz_; }
    }
    for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l; }
    const T = window.THREE; const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(P, 3)); g.setAttribute('normal', new T.BufferAttribute(N, 3)); g.setIndex(idx);
    return { geometry: g, L, H, W, triangles: idx.length / 3, views: { side: !!sideM, front: !!frontM, top: !!topM } };
  }

  const VERT = 'varying vec3 vP; varying vec3 vN; void main(){ vP = position; vN = normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }';
  const FRAG = `precision highp float;
    uniform sampler2D tL,tR,tF,tB,tT,tD; uniform vec4 hasLRFB; uniform vec2 hasTD; uniform vec3 uPaint; uniform vec3 uMin; uniform vec3 uSize;
    varying vec3 vP; varying vec3 vN;
    vec3 lin(vec3 c){ return pow(c, vec3(2.2)); }
    void main(){
      vec3 n = normalize(vN); vec3 p = (vP - uMin) / uSize; vec3 paint = lin(uPaint);
      vec3 w = pow(abs(n), vec3(7.0)); w /= (w.x + w.y + w.z + 1e-5);
      vec3 cx = n.x > 0.0 ? (hasLRFB.z > .5 ? lin(texture2D(tF, vec2(1.0 - p.z, 1.0 - p.y)).rgb) : paint) : (hasLRFB.w > .5 ? lin(texture2D(tB, vec2(p.z, 1.0 - p.y)).rgb) : paint);
      vec3 cy = n.y > 0.0 ? (hasTD.x > .5 ? lin(texture2D(tT, vec2(p.z, 1.0 - p.x)).rgb) : paint) : (hasTD.y > .5 ? lin(texture2D(tD, vec2(1.0 - p.z, 1.0 - p.x)).rgb) : paint);
      vec3 cz = n.z > 0.0 ? (hasLRFB.y > .5 ? lin(texture2D(tR, vec2(p.x, 1.0 - p.y)).rgb) : paint) : (hasLRFB.x > .5 ? lin(texture2D(tL, vec2(1.0 - p.x, 1.0 - p.y)).rgb) : paint);
      vec3 base = cx * w.x + cy * w.y + cz * w.z;
      vec3 V = normalize(cameraPosition - vP); vec3 key = normalize(vec3(.5,.85,.6)); vec3 fill = normalize(vec3(-.7,.3,-.45)); vec3 rim = normalize(vec3(-.3,.2,.9));
      float hemi = .42 + .22 * n.y; float d1 = max(dot(n,key),0.); float d2 = max(dot(n,fill),0.); float d3 = max(dot(n,rim),0.);
      vec3 diff = base * (hemi + .75 * d1 + .28 * d2 + .15 * d3);
      vec3 h = normalize(key + V); float spec = pow(max(dot(n,h),0.), 90.) * .55;
      vec3 R = reflect(-V, n); vec3 sky = mix(vec3(.10,.11,.13), vec3(.62,.74,.92), clamp(R.y * .6 + .5, 0., 1.));
      float fres = .05 + .55 * pow(1. - max(dot(n,V),0.), 4.);
      vec3 col = mix(diff, sky, fres * .55) + spec;
      col = col / (1.0 + col * .12);
      gl_FragColor = vec4(pow(col, vec3(1.0/2.2)), 1.0);
    }`;

  // ------------------------------------------------------------------ viewer
  let V = null;   // current viewer
  ED.fold3dDispose = () => { if (!V) return; cancelAnimationFrame(V.raf); if (V.ro) V.ro.disconnect(); try { V.renderer.dispose(); V.scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); }); } catch { /* ignore */ } Object.values(V.tex || {}).forEach((t) => t && t.dispose && t.dispose()); V = null; };

  ED.renderFold3d = async (pv, hasModel) => {
    ED.fold3dDispose(); const f = S(); const fm = faceMap();
    const toggle = hasModel ? '<div class="row gap-s" style="margin-bottom:10px"><button class="btn sm" data-m3="real">Real model</button><button class="btn sm active" data-m3="fold">Fold-up from templates</button></div>' : '';
    pv.innerHTML = `${toggle}<div class="three-host" id="fold-host"><div class="three-msg small dim">Folding the templates together…</div></div>
      <div class="row gap-s wrap-r small" style="margin-top:8px"><button class="btn sm active" id="f-spin">Auto-rotate</button><button class="btn sm" id="f-reset">Reset view</button><button class="btn sm" id="f-big">Expand</button><button class="btn sm" id="f-snap">Save picture</button></div>
      <div class="small dim" style="margin-top:6px">Drag to rotate · scroll to zoom · right-drag to pan</div>
      <div id="f-note" class="small dim" style="margin-top:6px"></div>
      <div class="prop-group" style="margin-top:14px"><b>Fold-up settings</b>
        <div class="row" style="align-items:end"><div class="grow"><label class="f">Base paint</label><input type="color" id="f-paint" value="${f.paint}"></div><label class="f opt grow"><input type="checkbox" id="f-det" ${f.details ? 'checked' : ''}> Show template details</label></div>
        <label class="f opt"><input type="checkbox" id="f-wh" ${f.wheels ? 'checked' : ''}> Add wheels</label>
        <div style="margin-top:6px"><label class="f">Width <span class="dim" id="f-wsv">${Math.round(f.wScale * 100)}</span>%</label><input type="range" id="f-ws" min="60" max="150" value="${Math.round(f.wScale * 100)}"></div>
        <div><label class="f">Height <span class="dim" id="f-hsv">${Math.round(f.hScale * 100)}</span>%</label><input type="range" id="f-hs" min="60" max="150" value="${Math.round(f.hScale * 100)}"></div></div>
      <details class="fx-sec" style="margin-top:6px"><summary><span>Which template goes on which side</span></summary><div class="fx-body" id="f-assign"></div></details>`;
    pv.querySelectorAll('[data-m3]').forEach((b) => b.onclick = () => { ED.model3dMode = b.dataset.m3; ED.renderPreviewTab(); });
    const host = $('#fold-host', pv);
    // assignment table
    const asg = $('#f-assign', pv);
    asg.innerHTML = ED.data.sectionOrder.map((k) => { const a = f.assign[k]; return `<div class="f-as" data-k="${esc(k)}"><span class="f-as-n" title="${esc(ED.data.sections[k].label)}">${esc(ED.data.sections[k].label)}</span><select data-face>${[...FACES, 'off'].map((x) => `<option value="${x}" ${a.face === x ? 'selected' : ''}>${FACE_LABEL[x]}</option>`).join('')}</select><label class="f opt" title="Mirror this template left-to-right"><input type="checkbox" data-flip ${a.flip ? 'checked' : ''}> flip</label><button class="btn sm icon" data-rot title="Rotate 90°">↻</button></div>`; }).join('') + '<p class="small dim" style="margin:8px 0 0">Each side is used once. If a template looks the wrong way round, flip or rotate it. The car outline is carved from the side, front and top templates.</p>';
    asg.onchange = asg.onclick = (e) => {
      const row = e.target.closest('.f-as'); if (!row) return; const a = f.assign[row.dataset.k];
      if (e.type === 'change' && e.target.matches('[data-face]')) { a.face = e.target.value; if (a.face !== 'off') for (const [k2, b2] of Object.entries(f.assign)) if (k2 !== row.dataset.k && b2.face === a.face) b2.face = 'off'; asg.querySelectorAll('.f-as').forEach((r) => { r.querySelector('[data-face]').value = f.assign[r.dataset.k].face; }); }
      else if (e.type === 'change' && e.target.matches('[data-flip]')) a.flip = e.target.checked;
      else if (e.type === 'click' && e.target.closest('[data-rot]')) a.rot = ((a.rot || 0) + 1) % 4; else return;
      ED.markDirty(); rebuild();
    };
    let tm = null; const later = (fn, ms = 250) => { clearTimeout(tm); tm = setTimeout(fn, ms); };
    $('#f-paint', pv).oninput = (e) => { f.paint = e.target.value; V && V.uniforms.uPaint.value.set(f.paint); later(() => { ED.markDirty(); retexture(); }, 350); };
    $('#f-det', pv).onchange = (e) => { f.details = e.target.checked; ED.markDirty(); retexture(); };
    $('#f-wh', pv).onchange = (e) => { f.wheels = e.target.checked; ED.markDirty(); if (V && V.wheels) V.wheels.visible = f.wheels; };
    $('#f-ws', pv).oninput = (e) => { f.wScale = Number(e.target.value) / 100; $('#f-wsv', pv).textContent = e.target.value; later(() => { ED.markDirty(); rebuild(); }, 350); };
    $('#f-hs', pv).oninput = (e) => { f.hScale = Number(e.target.value) / 100; $('#f-hsv', pv).textContent = e.target.value; later(() => { ED.markDirty(); rebuild(); }, 350); };

    try { await loadScript(`${THREE_BASE}/build/three.min.js`); await loadScript(`${THREE_BASE}/examples/js/controls/OrbitControls.js`); } catch (e) { host.innerHTML = `<div class="alert err small">3D preview could not start: ${esc(e.message)}</div>`; return; }
    const T = window.THREE; host.innerHTML = '';
    const scene = new T.Scene(); const css = (v, d) => (getComputedStyle(document.documentElement).getPropertyValue(v).trim() || d);
    scene.background = new T.Color(css('--stage-b', '#0c121f'));
    const cam = new T.PerspectiveCamera(36, 1, 0.05, 200);
    const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); renderer.setPixelRatio(Math.min(2, devicePixelRatio)); host.appendChild(renderer.domElement);
    scene.add(new T.HemisphereLight(0xffffff, 0x3a4458, 0.8)); const dl = new T.DirectionalLight(0xffffff, 0.9); dl.position.set(4, 8, 5); scene.add(dl);
    const controls = new T.OrbitControls(cam, renderer.domElement); controls.enableDamping = true; controls.maxPolarAngle = Math.PI * 0.495; controls.autoRotate = true; controls.autoRotateSpeed = 1.4;
    const dummy = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, T.RGBAFormat);
    const uniforms = { tL: { value: dummy }, tR: { value: dummy }, tF: { value: dummy }, tB: { value: dummy }, tT: { value: dummy }, tD: { value: dummy }, hasLRFB: { value: new T.Vector4() }, hasTD: { value: new T.Vector2() }, uPaint: { value: new T.Color(f.paint) }, uMin: { value: new T.Vector3() }, uSize: { value: new T.Vector3(1, 1, 1) } };
    const mat = new T.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader: FRAG });
    V = { renderer, scene, cam, controls, uniforms, mat, tex: {}, host, body: null, wheels: null, home: null, raf: 0, ttoken: 0, btoken: 0 };
    const size = () => { const w = Math.max(50, host.clientWidth); const h = Math.max(50, host.clientHeight); renderer.setSize(w, h); cam.aspect = w / h; cam.updateProjectionMatrix(); };
    size(); V.ro = new ResizeObserver(size); V.ro.observe(host);
    const loop = () => { if (!V || V.renderer !== renderer) return; V.raf = requestAnimationFrame(loop); controls.update(); renderer.render(scene, cam); }; loop();
    document.addEventListener('fs-theme', () => { if (V) scene.background = new T.Color(css('--stage-b', '#0c121f')); }, { once: true });
    $('#f-spin', pv).onclick = (e) => { controls.autoRotate = !controls.autoRotate; e.currentTarget.classList.toggle('active', controls.autoRotate); };
    $('#f-reset', pv).onclick = () => V && V.home && V.home();
    $('#f-snap', pv).onclick = () => { renderer.render(scene, cam); const a = document.createElement('a'); a.download = `${(ED.meta && ED.meta.name) || 'livery'}-3d.png`; a.href = renderer.domElement.toDataURL('image/png'); a.click(); };
    $('#f-big', pv).onclick = () => {
      const back = host.parentNode; const ph = document.createElement('div'); back.insertBefore(ph, host);
      const m = FS.modal('<div id="f-bigbox" class="f-bigbox"></div>'); m.el.classList.add('f-bigmodal'); const box = $('#f-bigbox', m.el); box.appendChild(host); host.classList.add('big'); size();
      const obs = new MutationObserver(() => { if (!document.body.contains(m.el)) { obs.disconnect(); host.classList.remove('big'); if (ph.parentNode) { ph.parentNode.replaceChild(host, ph); } size(); } }); obs.observe(document.body, { childList: true });
    };

    async function retexture() {
      if (!V || V.renderer !== renderer) return; const my = ++V.ttoken; const fm2 = faceMap(); const u = uniforms; const has = { left: 0, right: 0, front: 0, back: 0, top: 0, bottom: 0 }; const cvs = {};
      for (const face of FACES) if (fm2[face]) { cvs[face] = await bakeFace(fm2[face], f); has[face] = 1; if (!V || my !== V.ttoken) return; }
      if (!cvs.right && cvs.left) { cvs.right = flipCanvas(cvs.left); has.right = 1; } else if (!cvs.left && cvs.right) { cvs.left = flipCanvas(cvs.right); has.left = 1; }
      const set = (slot, face) => { const old = V.tex[face]; if (!cvs[face]) { u[slot].value = dummy; V.tex[face] = null; if (old) old.dispose(); return; } const t = new T.CanvasTexture(cvs[face]); t.flipY = false; t.anisotropy = 8; t.minFilter = T.LinearMipmapLinearFilter; t.generateMipmaps = true; u[slot].value = t; V.tex[face] = t; if (old) old.dispose(); };
      set('tL', 'left'); set('tR', 'right'); set('tF', 'front'); set('tB', 'back'); set('tT', 'top'); set('tD', 'bottom');
      u.hasLRFB.value.set(has.left, has.right, has.front, has.back); u.hasTD.value.set(has.top, has.bottom); u.uPaint.value.set(f.paint);
    }
    async function rebuild() {
      if (!V || V.renderer !== renderer) return; const my = ++V.btoken; const fm2 = faceMap();
      if (!Object.keys(fm2).length) { $('#f-note', pv).textContent = 'No template is assigned to any side yet.'; return; }
      let built; try { built = await buildBody(fm2, f); } catch (e) { $('#f-note', pv).textContent = 'Could not fold this vehicle: ' + e.message; console.error(e); return; }
      if (!V || V.renderer !== renderer || my !== V.btoken) return;   // a newer rebuild took over
      if (V.body) { scene.remove(V.body); V.body.geometry.dispose(); } if (V.wheels) scene.remove(V.wheels); if (V.shadow) scene.remove(V.shadow); if (V.ground) scene.remove(V.ground);
      const { L, H, W } = built; uniforms.uMin.value.set(0, 0, -W / 2); uniforms.uSize.value.set(L, H, W);
      const body = new T.Mesh(built.geometry, mat); body.position.set(-L / 2, 0, 0); scene.add(body); V.body = body;
      // wheels
      const wr = H * 0.21; const ww = W * 0.13; const wg = new T.Group(); const wm = new T.MeshPhongMaterial({ color: 0x15181e, shininess: 20 }); const hubm = new T.MeshPhongMaterial({ color: 0x9aa3b2, shininess: 90 });
      for (const wx of [0.2, 0.79]) for (const s of [-1, 1]) { const cyl = new T.Mesh(new T.CylinderGeometry(wr, wr, ww, 28), wm); cyl.rotation.x = Math.PI / 2; const hub = new T.Mesh(new T.CylinderGeometry(wr * 0.55, wr * 0.55, ww * 1.04, 20), hubm); hub.rotation.x = Math.PI / 2; const g = new T.Group(); g.add(cyl, hub); g.position.set(wx * L - L / 2, wr, s * (W / 2 - ww * 0.35)); wg.add(g); }
      wg.visible = f.wheels; scene.add(wg); V.wheels = wg;
      // ground + soft shadow
      const diag = Math.hypot(L, W) * 1.4; const ground = new T.Mesh(new T.CircleGeometry(diag, 64), new T.MeshBasicMaterial({ color: new T.Color(css('--panel3', '#252e3f')), transparent: true, opacity: 0.55 })); ground.rotation.x = -Math.PI / 2; ground.position.y = -0.004; scene.add(ground); V.ground = ground;
      const sc = document.createElement('canvas'); sc.width = sc.height = 128; const sx = sc.getContext('2d'); const gr = sx.createRadialGradient(64, 64, 4, 64, 64, 62); gr.addColorStop(0, 'rgba(0,0,0,.65)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); sx.fillStyle = gr; sx.fillRect(0, 0, 128, 128);
      const sh = new T.Mesh(new T.PlaneGeometry(L * 1.25, W * 1.5), new T.MeshBasicMaterial({ map: new T.CanvasTexture(sc), transparent: true, depthWrite: false })); sh.rotation.x = -Math.PI / 2; sh.position.y = 0.002; scene.add(sh); V.shadow = sh;
      V.home = () => { const d = Math.max(L, H * 2.2) * 1.12; controls.target.set(0, H * 0.4, 0); cam.position.set(d * 0.78, H * 1.15 + d * 0.16, d * 0.82); cam.near = d / 100; cam.far = d * 20; cam.updateProjectionMatrix(); controls.update(); }; V.home();
      const used = Object.keys(fm2).map((x) => FACE_LABEL[x]).join(', ');
      const miss = []; if (!built.views.side) miss.push('side'); if (!built.views.front) miss.push('front/back'); if (!built.views.top) miss.push('top');
      $('#f-note', pv).textContent = `Folded from: ${used}.${miss.length ? ` No ${miss.join(', ')} template, so that part of the shape is estimated.` : ' The shape is carved from your side, front and top templates.'}`;
      await retexture();
    }
    V.retexture = retexture; V.rebuild = rebuild;
    await rebuild();
  };

  // live updates while you draw
  let t = null;
  ED.on('history', () => { if (V && ED.rightTab && ED.rightTab() === 'preview' && ED.pvMode === '3d') { clearTimeout(t); t = setTimeout(() => V && V.retexture && V.retexture(), 700); } });
  ED.on('section', () => { if (V && ED.rightTab && ED.rightTab() === 'preview' && ED.pvMode === '3d') { clearTimeout(t); t = setTimeout(() => V && V.retexture && V.retexture(), 400); } });
})();
