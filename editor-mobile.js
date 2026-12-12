/* FleetStudio editor on phones/tablets: bottom dock + sheets, pinch-to-zoom and two-finger pan. Desktop is untouched. */
(function () {
  const mq = window.matchMedia('(max-width: 900px)');
  const $ = (s) => document.querySelector(s);
  const left = $('.ed-left'); const right = $('.ed-right'); const stage = $('#stage'); const body = document.body;
  if (!left || !right || !stage) return;

  // wrap the rail+panel so the sheet has a grab handle above them; add a handle to the right sheet too
  const grab = () => { const g = document.createElement('button'); g.type = 'button'; g.className = 'm-grab'; g.setAttribute('aria-label', 'Close panel'); g.onclick = () => open(null); return g; };
  const lbody = document.createElement('div'); lbody.className = 'm-body';
  while (left.firstChild) lbody.appendChild(left.firstChild);
  left.append(grab(), lbody); right.prepend(grab());

  const ic = (p) => `<svg viewBox="0 0 24 24" aria-hidden="true">${p}</svg>`;
  const dock = document.createElement('nav'); dock.className = 'm-dock'; dock.setAttribute('aria-label', 'Editor');
  dock.innerHTML = `<button type="button" data-m="left">${ic('<path d="M4 6h16M4 12h16M4 18h16"/>')}Tools</button>
    <button type="button" data-m="right">${ic('<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>')}Edit</button>
    <button type="button" data-m="fit">${ic('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>')}Fit</button>
    <button type="button" data-m="undo">${ic('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>')}Undo</button>
    <button type="button" data-m="redo">${ic('<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>')}Redo</button>
    <button type="button" data-m="share">${ic('<circle cx="6" cy="12" r="2.4"/><circle cx="18" cy="6" r="2.4"/><circle cx="18" cy="18" r="2.4"/><path d="m8.2 10.9 7.6-3.8M8.2 13.1l7.6 3.8"/>')}Share</button>`;
  body.appendChild(dock);

  function open(which) {
    body.classList.toggle('m-left', which === 'left'); body.classList.toggle('m-right', which === 'right');
    dock.querySelector('[data-m="left"]').classList.toggle('on', which === 'left');
    dock.querySelector('[data-m="right"]').classList.toggle('on', which === 'right');
    if (window.ED && ED.fit) setTimeout(() => ED.zoomFit && ED.zoomFit(), 300);
  }
  dock.addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]'); if (!b) return; const m = b.dataset.m;
    if (m === 'fit') { if (window.ED) ED.zoomFit(); return; }
    if (m === 'undo' || m === 'redo' || m === 'share') { const u = $('#b-' + m); if (u) u.click(); return; }
    open(body.classList.contains('m-' + m) ? null : m);
  });
  // "Preview" in the top bar lives in the right sheet on phones
  const pv = $('#b-preview'); if (pv) pv.addEventListener('click', () => { if (mq.matches) open('right'); });
  mq.addEventListener('change', () => open(null));

  // ---- two-finger pinch zoom + pan (one finger still edits the design; fabric keeps touch-action: none on the canvas)
  let pinch = null;
  const mid = (t) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  stage.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 2 || !window.ED || !ED.canvas) return;
    e.stopPropagation(); e.preventDefault();
    try { const c = ED.canvas; c._currentTransform = null; c._groupSelector = null; c.requestRenderAll(); } catch { /* fabric internals differ: ignore */ }
    const host = $('#canvas-host').getBoundingClientRect(); const m = mid(e.touches);
    pinch = { d: dist(e.touches), z: ED.zoom, px: (m.x - host.left) / ED.zoom, py: (m.y - host.top) / ED.zoom };
  }, { capture: true, passive: false });
  stage.addEventListener('touchmove', (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.stopPropagation(); e.preventDefault();
    ED.setZoom(pinch.z * dist(e.touches) / pinch.d);
    const host = $('#canvas-host').getBoundingClientRect(); const m = mid(e.touches);
    stage.scrollLeft += host.left + pinch.px * ED.zoom - m.x; stage.scrollTop += host.top + pinch.py * ED.zoom - m.y;
  }, { capture: true, passive: false });
  const end = (e) => { if (pinch && e.touches.length < 2) { pinch = null; e.stopPropagation(); } };
  stage.addEventListener('touchend', end, { capture: true }); stage.addEventListener('touchcancel', end, { capture: true });
})();
