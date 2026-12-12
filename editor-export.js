/* Export: per-section transparent PNGs at exact template size + ZIP */
(function () {
  const esc = FS.esc; const $ = (s, r = document) => r.querySelector(s);

  const dataUrlToBlob = (u) => { const [h, b] = u.split(','); const bin = atob(b); const arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i); return new Blob([arr], { type: 'image/png' }); };
  const download = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };

  /** Full-size transparent PNG of a section's artwork (no template guides). */
  ED.renderPng = async (key) => { const t = await ED.renderArtwork(key, 1); const url = t.toDataURL({ format: 'png', multiplier: 1 }); t.dispose(); return url; };

  ED.exportDialog = async () => {
    ED.storeActive();
    const rows = ED.data.sectionOrder.map((k) => ({ key: k, ...ED.data.sections[k], count: ED.objectCount(k) }));
    const anyArt = rows.some((r) => r.count);
    const m = FS.modal(`<h2>Export livery</h2>
      <p class="muted small">Each section is rendered as a separate transparent PNG at the template's exact size and original filename. Only your artwork is exported - not the template guide lines.</p>
      ${anyArt ? '' : '<div class="alert warn small">This project has no artwork yet. Exported files would be blank transparent images.</div>'}
      <div id="ex-list" style="margin:12px 0">${rows.map((r) => `<div class="list-item" style="cursor:default"><input type="checkbox" class="ex-sec" value="${esc(r.key)}" ${r.count ? 'checked' : ''}><div class="sq" data-ex-prev="${esc(r.key)}" style="width:90px;height:56px"></div><div class="grow"><b class="small">${esc(r.filename)}</b><div class="small dim">${r.width}×${r.height}px · ${r.count} object${r.count === 1 ? '' : 's'}${r.count ? '' : ' · blank'}</div></div><button class="btn sm" data-ex-one="${esc(r.key)}">PNG</button></div>`).join('')}</div>
      <label class="small" style="display:block;margin-bottom:12px"><input type="checkbox" id="ex-blank"> Also include blank sections in the ZIP</label>
      <div class="row" style="justify-content:space-between"><button class="btn ghost" data-x="no">Close</button><button class="btn primary" id="ex-zip">Download ZIP</button></div>
      <details style="margin-top:18px" ${anyArt ? '' : 'open'}><summary style="cursor:pointer;font-weight:600">How to use these in ER:LC</summary><div class="small muted" style="margin-top:8px">
        <ol><li>Unzip the download. Keep the filenames - they match the template slot each file belongs to.</li><li>Upload each PNG to Roblox as a <b>Decal</b> from the Creator Hub (Creator Dashboard > Creations > Decals).</li><li>Wait for Roblox to approve each decal, then copy its <b>asset ID</b> (the number in the decal's URL).</li><li>In your ER:LC <b>private server</b>, open the custom livery editor for the vehicle and paste each asset ID into the slot that matches the filename (Left, Right, Front, Back, Top…).</li></ol>
        <p>Custom liveries work in private servers following the official PRC rules - see the <a href="/help/export" target="_blank">export guide</a>.</p></div></details>
      <details style="margin-top:18px"><summary style="cursor:pointer;font-weight:600">Publish decals to Roblox</summary><div class="small muted" style="margin-top:8px">
        <p>Each selected decal is screened locally for adult sexual imagery. Suspected, borderline, uncertain, or unscannable images are refused and may add a strike. Imported image layers and prohibited project text are also refused; three strikes block the feature.</p>
        <p>This classifier does not detect copyright, violence, hate symbols, or every kind of inappropriate content, and automated checks can miss violations. Only publish original artwork you have permission to use and follow Roblox's rules. Roblox applies its own moderation and may delay, reject, restrict, or remove assets at any time; continued availability is not guaranteed.</p>
        <label style="display:block;margin:10px 0"><input type="checkbox" id="ex-rights"> I own or have permission to publish all selected artwork and text.</label>
        <button class="btn primary" id="ex-roblox">Publish selected decals</button><div class="small dim" id="ex-roblox-status" aria-live="polite" style="margin-top:8px"></div>
      </div></details>`);
    // lightweight previews
    m.el.querySelectorAll('[data-ex-prev]').forEach(async (el) => { try { const c = await ED.renderComposite(el.dataset.exPrev, 200); c.style.cssText = 'width:100%;height:100%;object-fit:contain'; el.appendChild(c); } catch { /* ignore */ } });
    m.el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-x="no"]')) return m.close();
      const one = e.target.closest('[data-ex-one]');
      if (one) { try { one.disabled = true; const url = await ED.renderPng(one.dataset.exOne); download(dataUrlToBlob(url), ED.data.sections[one.dataset.exOne].filename.replace(/[^\w .()-]/g, '_')); } catch (er) { FS.toast(er.message, 'err'); } one.disabled = false; return; }
      if (e.target.closest('#ex-roblox')) {
        const btn = $('#ex-roblox', m.el); const status = $('#ex-roblox-status', m.el);
        const user = FS.state.me && FS.state.me.user;
        if (!user || user.isGuest) return FS.toast('Sign in before publishing decals to Roblox.', 'err');
        if (!$('#ex-rights', m.el).checked) return FS.toast('Confirm you have permission to publish this artwork.', 'err');
        const keys = [...m.el.querySelectorAll('.ex-sec:checked')].map((i) => i.value).filter((k) => ED.objectCount(k));
        if (!keys.length) return FS.toast('Choose at least one non-empty section.', 'err');
        if (keys.length > 12) return FS.toast('Choose no more than 12 sections per publishing job.', 'err');
        btn.disabled = true;
        try {
          const access = await FS.api('/api/roblox-publishing/status');
          if (!access.configured) throw new Error('Roblox publishing is not configured on this server.');
          if (!access.scannerAvailable) throw new Error('Local image screening is unavailable. Publishing is temporarily blocked.');
          if (access.blocked) throw new Error('Roblox decal publishing is blocked on this account.');
          if (!access.authorized) {
            const linked = await FS.api('/api/roblox-publishing/connect', { method: 'POST' });
            location.href = linked.url;
            return;
          }
          ED.storeActive(); await ED.save();
          status.textContent = 'Rendering selected sections…';
          const sections = [];
          for (const key of keys) sections.push({ key, png: await ED.renderPng(key) });
          const started = await FS.api('/api/roblox-decal-jobs', { method: 'POST', json: { projectId: ED.pid, title: $('#proj-name').value, rightsConfirmed: true, sections } });
          status.textContent = 'Submitted. Waiting for Roblox processing…';
          let job;
          do {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            if (!m.el.isConnected) break;
            job = (await FS.api(`/api/roblox-decal-jobs/${started.jobId}`)).job;
            status.textContent = `${job.status === 'running' ? 'Roblox processing' : 'Publishing'}: ${job.completed}/${job.total} decals`;
          } while (job.status === 'queued' || job.status === 'running');
          if (job && job.status === 'completed') {
            status.textContent = job.results.map((r) => `${r.section}: ${r.assetId}`).join(' · ');
            FS.toast('Roblox decal publishing complete. Roblox moderation may still affect availability.', 'ok');
          } else if (job && job.status === 'failed') {
            status.textContent = `${job.error || 'Publishing stopped.'}${job.results.length ? ` IDs already created: ${job.results.map((r) => r.assetId).join(', ')}` : ''}`;
            FS.toast(job.error || 'Roblox publishing stopped.', 'err');
          }
        } catch (er) { status.textContent = er.message; FS.toast(er.message, 'err'); }
        finally { if (btn.isConnected) btn.disabled = false; }
        return;
      }
      if (e.target.closest('#ex-zip')) {
        const btn = $('#ex-zip', m.el); const keys = [...m.el.querySelectorAll('.ex-sec:checked')].map((i) => i.value);
        const blank = $('#ex-blank', m.el).checked; const all = blank ? ED.data.sectionOrder : keys;
        const list = blank ? [...new Set([...keys, ...ED.data.sectionOrder.filter((k) => !ED.objectCount(k))])] : keys;
        if (!list.length) return FS.toast('Choose at least one section', 'err');
        btn.disabled = true; btn.textContent = 'Rendering…';
        try {
          await ED.save(); const sections = [];
          for (const k of ED.data.sectionOrder.filter((x) => list.includes(x))) sections.push({ key: k, png: await ED.renderPng(k) });
          btn.textContent = 'Packaging…';
          const r = await FS.api('/api/export/package', { method: 'POST', json: { projectId: ED.pid, sections }, raw: true });
          if (!r.ok) { let msg = 'Export failed'; try { msg = (await r.json()).error || msg; } catch { /* ignore */ } throw new Error(msg); }
          const name = ((r.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/) || [])[1] || 'livery.zip';
          download(await r.blob(), name); FS.toast(`Exported ${sections.length} PNG${sections.length === 1 ? '' : 's'} in ${name}`, 'ok');
        } catch (er) { FS.toast(er.message, 'err'); }
        btn.disabled = false; btn.textContent = 'Download ZIP';
      }
    });
  };
})();
