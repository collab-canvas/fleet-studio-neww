(async function () {
  const esc = FS.esc; await FS.boot('account'); const app = document.getElementById('app');
  const me = FS.state.me;
  if (!me.user || me.user.isGuest) { app.innerHTML = `<div class="wrap page"><div class="empty">You are using FleetStudio as a guest.<br><br><a class="btn primary" href="/signin">Sign in with Discord or Roblox</a></div></div>`; return; }
  const linked = new URLSearchParams(location.search).get('linked'); if (linked) FS.toast(`${linked[0].toUpperCase() + linked.slice(1)} connected`, 'ok');
  const u = me.user; const ids = {}; me.identities.forEach((i) => (ids[i.provider] = i));
  const row = (p, label) => { const i = ids[p]; const cfg = me.providers[p];
    return `<div class="card row between wrap-r"><div class="row">${i && i.avatar ? `<img class="avatar" src="${esc(i.avatar)}" referrerpolicy="no-referrer" alt="">` : '<span class="avatar"></span>'}<div><b>${label}</b><div class="small muted">${i ? `${esc(i.displayName || i.username || '')} <span class="dim">(@${esc(i.username || i.providerUserId)})</span> ${u.primaryProvider === p ? '<span class="badge teal">Primary</span>' : ''}` : 'Not connected'}</div></div></div><div class="row gap-s">${i ? `${u.primaryProvider === p ? '' : `<button class="btn sm" data-primary="${p}">Make primary</button>`}<button class="btn sm danger" data-un="${p}">Disconnect</button>` : cfg ? `<button class="btn sm primary" data-link="${p}">Connect ${label}</button>` : '<span class="badge warn">Not set up on this server</span>'}</div></div>`; };
  app.innerHTML = `<div class="wrap page" style="max-width:820px"><div class="page-head"><h1>Account</h1><div class="row"><a class="btn" href="/u/${esc(u.username)}">View public profile</a><button class="btn" id="out">Sign out</button></div></div>
    <h3>Connected accounts</h3><div class="stack">${row('discord', 'Discord')}${row('roblox', 'Roblox')}</div><p class="small dim" style="margin-top:8px">Connecting adds another way to sign in to this same FleetStudio account. If a Discord or Roblox account is already attached to a different FleetStudio account it will be refused - accounts are never merged automatically. You can't disconnect your only sign-in method. <a href="/link-roblox">Watch how to link Roblox</a> &middot; <a href="/terms">Terms</a> &middot; <a href="/privacy">Privacy</a></p>
    <h3 style="margin-top:30px">Roblox decal publishing &amp; inbox</h3><div class="card stack"><div id="rb-pub-state" class="small muted">Loading publishing status…</div><div id="rb-pub-inbox" class="stack"></div><div id="rb-pub-jobs" class="stack"></div></div>
    <h3 style="margin-top:30px">Profile</h3><div class="card stack"><div><label class="f">FleetStudio username</label><input type="text" id="un" maxlength="24" value="${esc(u.username)}"></div><div><label class="f">Display name</label><input type="text" id="dn" maxlength="40" value="${esc(u.displayName || '')}"></div><div><label class="f">Bio</label><textarea id="bio" rows="3" maxlength="500">${esc(u.bio || '')}</textarea></div><div><label class="f">Profile visibility</label><select id="pv"><option value="public">Public - anyone can see my designs</option><option value="private">Private - only me</option></select></div><div><button class="btn primary" id="save">Save profile</button></div></div></div>`;
  document.getElementById('pv').value = u.profileVisibility;
  const pubState = document.getElementById('rb-pub-state');
  try {
    const [access, inbox, jobs] = await Promise.all([
      FS.api('/api/roblox-publishing/status'), FS.api('/api/notifications'), FS.api('/api/roblox-decal-jobs'),
    ]);
    pubState.innerHTML = `${access.configured ? (access.authorized ? `Roblox publishing permission connected${access.username ? ` as @${esc(access.username)}` : ''}.` : 'Connect Roblox publishing permission to upload decals to your own account.') : 'Roblox publishing is not configured by this server operator.'}
      ${access.scannerAvailable ? '<div class="small dim">Local NSFW image screening is available; suspected or uncertain content is refused.</div>' : '<div class="alert err small" style="margin-top:8px">Local image screening is unavailable. Roblox decal publishing is disabled until the scanner can run safely.</div>'}
      ${access.blocked ? '<div class="alert err small" style="margin-top:8px">This feature is blocked after repeated content-policy strikes.</div>' : access.strikes ? `<div class="small dim">Content-policy strikes: ${access.strikes}/3</div>` : ''}
      ${access.configured && access.scannerAvailable && !access.blocked ? `<button class="btn sm ${access.authorized ? '' : 'primary'}" data-pub-connect>${access.authorized ? 'Reconnect Roblox publishing' : 'Connect Roblox publishing'}</button>` : ''}`;
    const notices = document.getElementById('rb-pub-inbox');
    notices.innerHTML = inbox.notifications.length ? `<h4>Inbox</h4>${inbox.notifications.map((n) => `<div class="list-item" style="cursor:default"><div class="grow"><b>${esc(n.title)}</b><div class="small muted">${esc(n.body)}</div><div class="small dim">${FS.fmtTime(n.createdAt)}</div>${n.data && n.data.assetId ? `<div class="small"><b>Asset ID:</b> ${esc(n.data.assetId)}${n.data.imageId ? ` · Image ID: ${esc(n.data.imageId)}` : ''}</div>` : ''}</div>${n.readAt ? '' : `<button class="btn sm" data-notice-read="${n.id}">Mark read</button>`}</div>`).join('')}` : '<p class="small dim">No inbox updates yet.</p>';
    const history = document.getElementById('rb-pub-jobs');
    history.innerHTML = jobs.jobs.length ? `<h4>Recent publishing jobs</h4>${jobs.jobs.map((j) => `<div class="list-item" style="cursor:default"><div class="grow"><b>${esc(j.title)}</b><div class="small muted">${esc(j.status)} · ${j.completed}/${j.total} decals · ${FS.fmtTime(j.createdAt)}</div>${j.results.map((r) => `<div class="small">${esc(r.section)}: ${esc(r.assetId)}${r.imageId ? ` (image ${esc(r.imageId)})` : ''}</div>`).join('')}${j.error ? `<div class="small dim">${esc(j.error)}</div>` : ''}</div></div>`).join('')}` : '';
  } catch (e) { pubState.textContent = e.message; }
  document.getElementById('save').onclick = async () => { try { await FS.api('/api/profile', { method: 'PATCH', json: { username: document.getElementById('un').value, displayName: document.getElementById('dn').value, bio: document.getElementById('bio').value, profileVisibility: document.getElementById('pv').value } }); FS.toast('Profile saved', 'ok'); } catch (e) { FS.toast(e.message, 'err'); } };
  document.getElementById('out').onclick = async () => { await FS.api('/api/auth/logout', { method: 'POST' }); location.href = '/'; };
  document.addEventListener('click', async (e) => {
    const l = e.target.closest('[data-link]'); const x = e.target.closest('[data-un]'); const p = e.target.closest('[data-primary]');
    const publishLink = e.target.closest('[data-pub-connect]'); const read = e.target.closest('[data-notice-read]');
    try {
      if (l) { const r = await FS.api(`/api/auth/link/${l.dataset.link}`, { method: 'POST' }); location.href = r.url; }
      if (x && await FS.confirm(`Disconnect ${x.dataset.un}?`, 'Disconnect', true)) { await FS.api(`/api/auth/unlink/${x.dataset.un}`, { method: 'POST' }); location.reload(); }
      if (p) { await FS.api('/api/auth/primary', { method: 'POST', json: { provider: p.dataset.primary } }); location.reload(); }
      if (publishLink) { const r = await FS.api('/api/roblox-publishing/connect', { method: 'POST' }); location.href = r.url; }
      if (read) { await FS.api(`/api/notifications/${read.dataset.noticeRead}/read`, { method: 'POST' }); location.reload(); }
    } catch (er) { FS.toast(er.message, 'err'); }
  });
})();
