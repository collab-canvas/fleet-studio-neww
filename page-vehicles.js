(async function () {
  const esc = FS.esc; await FS.boot('vehicles'); const app = document.getElementById('app');
  const params = new URLSearchParams(location.search); let cat = params.get('category') || ''; let q = params.get('q') || '';
  app.innerHTML = `<div class="wrap page"><div class="page-head"><div class="ph-text"><h1>Vehicles</h1><p class="muted" id="v-sub" style="margin:6px 0 0">Choose a vehicle to open its livery template sections in the editor.</p></div><div class="searchbox" role="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input type="search" id="q" placeholder="Search vehicles" aria-label="Search vehicles" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" value="${esc(q)}"><button type="button" class="sclear" id="qx" aria-label="Clear search"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div></div>
    <div id="load-bar" class="load-bar hidden" role="status" aria-live="polite"><div class="lb-top"><b id="lb-title">Loading the template library…</b><span class="small dim" id="lb-count"></span></div><div class="lb-track"><div class="lb-fill" id="lb-fill"></div></div><div class="small dim" id="lb-note"></div></div>
    <div class="chips" id="cats" style="margin-bottom:20px"></div><div id="list"></div></div>`;
  let vehicles = []; let cats = []; let loadedOnce = false;
  const $ = (s) => document.getElementById(s);
  const norm = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const squash = (t) => t.replace(/ /g, '');

  async function fetchAll() {
    const [v, c] = await Promise.all([FS.api('/api/vehicles').then((d) => d.vehicles), FS.api('/api/categories').then((d) => d.categories)]);
    // lower-case haystack without punctuation, so "f150" finds "F-150" and "swat" finds "S.W.A.T."
    v.forEach((x) => { x._h = norm(x.name + ' ' + x.category); });
    vehicles = v; cats = c; loadedOnce = true;
  }
  const tileHtml = (v) => {
    const secs = v.sections || []; const names = secs.map((s) => s.label);
    const shown = names.slice(0, 6).join(', ') + (names.length > 6 ? ` +${names.length - 6} more` : '');
    return `<div class="tile" data-v="${esc(v.slug)}" tabindex="0" role="button" aria-label="Open ${esc(v.name)}"><div class="thumb template-thumb">${v.previewUrl ? `<img loading="lazy" decoding="async" src="${esc(v.previewUrl)}" ${v.thumbUrl ? `data-fallback="${esc(v.thumbUrl)}"` : ''} alt="${esc(v.name)} template preview">` : '<span class="nopv">No preview</span>'}</div><div class="meta"><b class="v-name" title="${esc(v.name)}">${esc(v.name)}</b><div class="small muted v-secs" title="${esc(names.join(', '))}">${v.sectionCount} section${v.sectionCount === 1 ? '' : 's'}${names.length ? ': ' + esc(shown) : ''}</div><div class="row small dim v-foot"><span>${secs[0] ? secs[0].width + '×' + secs[0].height : ''}</span><span>template v${v.templateVersion}</span>${v.modelKey ? '<span class="v-3d">3D model</span>' : ''}</div></div></div>`;
  };
  const draw = () => {
    $('cats').innerHTML = [{ category: '', count: vehicles.length }, ...cats].map((c) => `<button type="button" class="chip ${cat === c.category ? 'active' : ''}" data-c="${esc(c.category)}">${esc(c.category || 'All')} <span class="dim">${c.count}</span></button>`).join('');
    const terms = norm(q).split(' ').filter(Boolean);
    // every word typed has to appear somewhere in the name or category (any order)
    const list = vehicles.filter((v) => (!cat || v.category === cat) && terms.every((t) => v._h.includes(t) || squash(v._h).includes(t)));
    const el = $('list');
    $('v-sub').textContent = vehicles.length ? `${list.length === vehicles.length ? vehicles.length : list.length + ' of ' + vehicles.length} vehicle${vehicles.length === 1 ? '' : 's'}. Choose one to open its livery template sections in the editor.` : 'Choose a vehicle to open its livery template sections in the editor.';
    if (!vehicles.length) { el.innerHTML = `<div class="empty library-empty"><div class="le-ic">${FS.icon('car', 28)}</div><b>No vehicles are available yet</b><p class="small muted" id="lib-hint">Checking the template library...</p><div class="row" style="justify-content:center;gap:8px"><button class="btn sm" id="lib-retry">${FS.icon('refresh', 15)} Check again</button>${FS.perm('admin.overview') ? '<a class="btn sm primary" href="/admin">Open Admin</a>' : ''}</div></div>`; libHint(); return; }
    if (!list.length) { el.innerHTML = `<div class="empty">No vehicles match ${q ? '&ldquo;' + esc(q) + '&rdquo;' : 'this filter'}.${q || cat ? ' <button type="button" class="btn sm" id="reset-f" style="margin-left:8px">Clear filters</button>' : ''}</div>`; return; }
    const groups = {}; list.forEach((v) => (groups[v.category] = groups[v.category] || []).push(v));
    // Everything is rendered (nothing is paged away); off-screen tiles are skipped by the browser (content-visibility) and images load lazily.
    el.innerHTML = Object.entries(groups).map(([g, vs]) => `<h3 class="grp-h">${esc(g)} <span class="dim">${vs.length}</span></h3><div class="grid vgrid">${vs.map(tileHtml).join('')}</div>`).join('');
    // images that finished before our load listener existed (cache) must not stay invisible
    el.querySelectorAll('img').forEach((i) => { if (i.complete && i.naturalWidth) { i.classList.add('img-ready'); const f = i.closest('.thumb'); if (f) f.classList.add('loaded'); } });
  };

  // Thumbnails are generated on demand the first time: retry a failed one a couple of times before giving up.
  document.addEventListener('error', (e) => {
    const img = e.target; if (!img || img.tagName !== 'IMG' || !img.closest('.vgrid')) return;
    const n = Number(img.dataset.retry || 0); if (n >= 2) return;
    // common.js already swapped in the data-fallback if there is one; if that failed too, re-ask the original after a pause
    img.dataset.retry = String(n + 1);
    setTimeout(() => { const base = img.getAttribute('data-orig') || img.src.split('#')[0]; img.classList.remove('img-failed'); const f = img.closest('.thumb'); if (f) f.classList.remove('img-failed-frame'); img.src = base + (base.includes('?') ? '&' : '?') + 'r=' + Date.now(); }, 1500 * (n + 1));
  }, true);

  async function libHint() {
    const h = $('lib-hint'); if (!h) return;
    try { const s = await FS.api('/api/library-status'); h.textContent = s.sync && s.sync.running ? 'The library is being downloaded right now. Vehicles will appear here as they finish.' : (s.hint || 'Vehicles exist but were not returned. Refresh the page.'); } catch { h.textContent = 'The server could not be reached. Check your connection and try again.'; }
  }

  // ---- live loading: while a sync is running, show progress and add vehicles as they arrive
  let pollTimer = null; let lastCount = -1;
  async function poll() {
    clearTimeout(pollTimer);
    let s = null; try { s = await FS.api('/api/library-status'); } catch { /* try again */ }
    const bar = $('load-bar');
    if (s && s.sync && s.sync.running) {
      const sy = s.sync; const pct = sy.vehiclesTotal ? Math.round(sy.vehiclesDone / sy.vehiclesTotal * 100) : 0;
      bar.classList.remove('hidden');
      $('lb-title').textContent = sy.phase === 'listing' ? 'Reading the template library…' : 'Loading every vehicle template…';
      $('lb-count').textContent = sy.vehiclesTotal ? `${sy.vehiclesDone} of ${sy.vehiclesTotal} vehicles` : '';
      $('lb-fill').style.width = sy.vehiclesTotal ? Math.max(3, pct) + '%' : '8%'; $('lb-fill').classList.toggle('indet', !sy.vehiclesTotal);
      $('lb-note').textContent = `${vehicles.length} ready to use so far. New vehicles appear below as they finish.${sy.failed ? ` ${sy.failed} file${sy.failed === 1 ? '' : 's'} could not be read (see Admin > Template sync).` : ''}`;
      if (s.vehicles !== lastCount) { lastCount = s.vehicles; try { await fetchAll(); draw(); } catch { /* next tick */ } }
      pollTimer = setTimeout(poll, 2500); return;
    }
    if (!bar.classList.contains('hidden')) { bar.classList.add('hidden'); try { await fetchAll(); draw(); } catch { /* ignore */ } }   // final refresh when a running sync finishes
    if (s && (!vehicles.length || (s.pending || 0) > 0)) pollTimer = setTimeout(poll, 6000);                                                  // empty library or vehicles still pending: keep checking
  }

  try { await fetchAll(); } catch (e) { FS.toast(e.message, 'err'); }
  draw(); poll();
  document.addEventListener('click', (e) => { if (e.target.closest('#lib-retry')) { const h = $('lib-hint'); if (h) h.textContent = 'Checking the template library...'; fetchAll().then(draw).catch(() => {}).then(poll); } });
  // search: debounced (redrawing hundreds of tiles on every keystroke made typing lag), clear button, Esc, "/" to focus, URL kept in sync
  const sb = document.querySelector('.searchbox'); let qt = null;
  const syncUrl = () => { const u = new URL(location.href); q ? u.searchParams.set('q', q) : u.searchParams.delete('q'); cat ? u.searchParams.set('category', cat) : u.searchParams.delete('category'); history.replaceState(null, '', u); };
  const setQ = (val, now) => { q = val; sb.classList.toggle('has-q', !!q); clearTimeout(qt); const go = () => { draw(); syncUrl(); }; now ? go() : (qt = setTimeout(go, 140)); };
  sb.classList.toggle('has-q', !!q);
  $('q').addEventListener('input', (e) => setQ(e.target.value));
  $('q').addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('q').value = ''; setQ('', true); } if (e.key === 'Enter') { e.preventDefault(); $('q').blur(); } });
  $('qx').onclick = () => { $('q').value = ''; setQ('', true); $('q').focus(); };
  document.addEventListener('keydown', (e) => { if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target.tagName || '')) && !e.metaKey && !e.ctrlKey) { e.preventDefault(); $('q').focus(); } });
  document.addEventListener('click', (e) => { if (e.target.closest('#reset-f')) { cat = ''; $('q').value = ''; setQ('', true); } });
  const open = async (t) => { t.style.opacity = '.6'; try { location.href = `/editor/${await FS.startProject(t.dataset.v)}`; } catch (er) { t.style.opacity = ''; FS.toast(er.message, 'err'); } };
  document.addEventListener('click', (e) => { const c = e.target.closest('[data-c]'); if (c) { cat = c.dataset.c; draw(); syncUrl(); return; } const t = e.target.closest('[data-v]'); if (t) open(t); });
  document.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.tile[data-v]')) { e.preventDefault(); open(e.target); } });
})();
