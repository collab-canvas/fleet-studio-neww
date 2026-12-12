# FleetStudio — Your fleet. Your design.

A free, Canva-style livery design platform for Roblox's *Emergency Response: Liberty County* (ER:LC). No subscriptions, no paid templates, no export limits, no payment code anywhere.

> FleetStudio is an independent community project. It is **not** affiliated with, endorsed by or sponsored by Roblox or Police Roleplay Community. ER:LC vehicle models and official templates belong to their owners.

## Requirements

- Node.js **22.5+** (uses the built-in `node:sqlite`)
- `sharp` and `onnxruntime-web` (`npm install`)
- Internet access in the *browser* for Fabric.js / Three.js (loaded from cdnjs / jsDelivr; allowed by the CSP) and Google Fonts

## Quick start

```bash
npm install
cp .env.example .env      # fill in what you need
npm start                 # http://localhost:3000
npm test                  # backend test suite
```

On first run FleetStudio creates `data/` (SQLite DB, templates, uploads, 3D models), runs migrations and seeds 39 built-in editable presets (layout presets, not vehicles). It contains **no built-in or placeholder vehicles**: every vehicle comes from the Drive library, the import inbox, or an admin upload. **Full instructions: see [SETUP.md](SETUP.md).**

## Configuration (`.env`)

| Variable | Purpose |
|---|---|
| `BASE_URL` | Public URL. OAuth redirect URIs are `{BASE_URL}/auth/discord/callback` and `{BASE_URL}/auth/roblox/callback` |
| `TRUST_PROXY=1` | Only when behind a reverse proxy you control |
| `DISCORD_CLIENT_ID/SECRET` | Discord application (OAuth2, scope `identify`) |
| `ROBLOX_CLIENT_ID/SECRET` | Roblox OAuth 2.0 app (profile scopes plus `asset:write` for explicit decal publishing authorization) |
| `ROBLOX_TOKEN_ENCRYPTION_KEY` | Private 32-byte key encoded as 64 hex characters; encrypts Roblox publishing tokens at rest |
| `ADMIN_DISCORD_IDS`, `ADMIN_ROBLOX_IDS` | Comma-separated provider user IDs that become admins when they sign in |
| `TEMPLATE_DRIVE_FOLDER_ID` (defaults to the Custom Liveries library), `GOOGLE_API_KEY` | Drive auto-pull; the key is required (see SETUP.md) |
| `SYNC_INTERVAL_HOURS` (1), `SYNC_ON_START`, `SYNC_MAX_FILE_MB` | Sync engine |

All secrets come from the environment. Client secrets and provider access tokens never reach the browser. Roblox publishing uses each user's explicit OAuth `asset:write` grant, not the operator's shared API key; tokens are encrypted at rest and removed when Roblox is disconnected.

## Authentication

Authorization-code flow with **PKCE (S256)**, single-use server-side `state` (10 min), HttpOnly + SameSite=Lax cookies (`Secure` on https), hashed session tokens, per-session CSRF token + Origin check on every state-changing request, session expiry and idle timeout. Guests get a real (limited) session. Linking is explicit from **Account**; a provider identity already attached to another account is refused — accounts are **never** merged by matching usernames. The last sign-in method cannot be disconnected. Guest projects can be moved into an account right after signing in.

## Template Sync Engine

`sync.js`, runs every hour and from **Admin > Template sync > Sync now**. It lists vehicle folders and PNGs, compares file IDs / modified time / size / MD5 with the database, downloads only new or changed files, validates every PNG by content, records dimensions, infers the section (left/right/front/back/top/…) from filenames, stores a **new version** on change (old versions are kept), marks vanished templates/vehicles **removed** (never deleted), flags projects built on older versions, and logs every run and event. Failures are recorded as failures — an inaccessible source is never reported as a successful sync, and an empty/failed listing never marks anything removed.

### The official source — what you need to know

The official templates are linked from the ER:LC / Police Roleplay Community website as a Google Drive library. **This build could not inspect that site or those folders** (the build environment had no access to them), so no Drive folder ID is hard-coded and nothing has been verified against the real library. Two ways to feed the engine:

1. **Google Drive API** — set `TEMPLATE_DRIVE_FOLDER_ID` (the folder's ID or its full share URL; several folders can be comma-separated; Drive shortcuts are followed) and `GOOGLE_API_KEY` (Drive API enabled). This works **only if the folders are shared as "anyone with the link"**. Use **Admin > Check source access** to find out. If Google refuses (403/404) the sync fails honestly. FleetStudio does not scrape pages or bypass permissions. Subfolders are walked; a folder that directly contains PNGs is a vehicle, its parent folder is the category.
2. **Fallback — import inbox / admin upload** — drop files in `data/import-inbox/<Category>/<Vehicle>/<Section>.png` (synced like any source) or use **Admin > Vehicles & templates > Manual template import**. Manually imported vehicles wait for approval.

Adding a vehicle needs no redeploy: the editor reads vehicles, sections and dimensions from the database.

## 3D previews

Every vehicle gets a 3D preview. If the vehicle has a real `.glb` (Drive folder or admin upload) you can switch between **Real model** and **Fold-up from templates**; every other vehicle uses the fold-up automatically.

**Fold-up** (`editor-fold3d.js`): the flat template sections (Left/Right, Front/Back, Top/Bottom) are folded around a box like a paper net, their car outlines (`ED.silhouette`) are carved against each other into a solid (visual hull: roofline from the side, width from the front, plan shape from the top), the solid is smoothed into a mesh, and each template - with your livery on it - is projected back onto it. It updates live as you design. Sections can be reassigned to a face, flipped or rotated under *Which template goes on which side*; base paint, wheels, width and height are adjustable. Missing views are estimated and the panel says so. It is an approximation built from flat templates, not the game's own mesh.

## Editor tools added in this version

| Tool | Where | What it does |
|---|---|---|
| Pen | rail > Pen (shortcut **P**) | Bezier anchors with drag handles, close/finish, Shift = 45 degrees; double-click a pen shape (or *Edit points*) to move points/handles, Alt+click = corner/smooth, Ctrl+click a line = add point |
| Blending options | Properties > Blending options (Ctrl+Alt+B) | Blend mode, opacity, fill opacity, drop shadow / outer glow, stroke, colour overlay, gradient overlay; stored on the object (`fsFx`) |
| Auto-wrap | rail > Wrap | Fits a colour, gradient, picture or repeating pattern over the car body on every section and clips it to the detected car outline; "Show the detected car outline" previews the detection |
| Rule lines | rail > Lines | Vector line-spacing tool: evenly spaced (white by default) lines across the body, a band or a selection; angle, sets of lines, dashes, bend, clipped to the car; edits live |
| Battenburg | rail > Lines | UK police check band with white rule lines between cells and along the edges |

## Template library loading

The sync reads folders in parallel (6 at a time) and processes 4 vehicles at once, retries transient Drive errors, and a folder or vehicle that fails never stops the rest (it is logged and the listing is treated as partial, so nothing is marked removed). A folder whose sub-folders are named like sections (`Left`, `Right`, `Front`...) is one vehicle. PNG, JPEG and WebP templates are accepted (non-PNG are converted to PNG). `/api/library-status` reports live progress and the Vehicles page shows a loading bar and adds vehicles as they finish.

## Export

Each section > one transparent PNG at the template's exact pixel size with its original filename, packaged as a ZIP (plus individual PNG downloads). Signed-in users can submit up to 12 sections as Roblox decals after explicitly granting `asset:write`. A compact local ONNX classifier screens rendered decal images for suspected adult sexual content; scores at or above 0.20, borderline results, and scanner errors are refused. Imported image layers and detected prohibited text are also refused and may receive a strike; three strikes block the feature. This classifier cannot check copyright, violence, hate symbols, or every inappropriate image, and no automated check guarantees detection. Roblox applies its own moderation and may delay, reject, restrict, or remove assets at any time. Account inbox updates include processed asset IDs, but approval and continued availability are not guaranteed. Model attribution and license are in [MODEL-NOTICE.txt](MODEL-NOTICE.txt) and [LICENSE-2.0.txt](LICENSE-2.0.txt). Operators must configure Roblox OAuth with `asset:write` and a private `ROBLOX_TOKEN_ENCRYPTION_KEY`; see [SETUP.md](SETUP.md).

## Project layout

Everything lives in the project root (no folders; `data/` is created at runtime).

```
config.js, server.js        env + paths, app entry          router.js, security.js, zip.js, logger.js   HTTP layer
db.js, migrate.js, 001_init.sql   node:sqlite + SQL migrations
auth-routes.js, oauth.js, sessions.js         OAuth, sessions, permissions
sources.js, sync.js, store.js, imaging.js, sections.js, models.js, templates-routes.js   template sync + versioned store
projects-routes.js          projects, autosave revisions, template-update
editor-routes.js, roblox-publishing.js        uploads, fonts, export, OAuth decal publishing, inbox
image-moderation.js, image-moderation-model.onnx   local NSFW screening; model is not publicly served
MODEL-NOTICE.txt, LICENSE-2.0.txt              model attribution and license
editor-pen/fx/wrap/rules/fold3d.js             pen tool, blending options, auto-wrap + outline detection, rule lines + Battenburg, 3D fold-up
community-routes.js, seed-presets.js          presets, gallery, comments, reports, profiles
admin-routes.js             admin API (every route permission-checked server-side)
*.html, page-*.js, common.js, theme.js, app.css, editor.css, editor-core/panels/format/preview/export/main.js   browser UI
logo-*.svg/png              brand assets (hexagon mark + wordmarks)          models-registry.json, models-README.md   3D model registry
api.test.js, helpers.js     node --test suite
```

Static files are served from the root through a whitelist (`config.isPublicFile`): only pages, CSS, images and the browser scripts are reachable; server code, `.env`, and `data/` are never served.

## Notes on the HTTP layer

The HTTP server is a small built-in Express-style router (`router.js`) rather than the `express` package, and the ZIP writer is in-house.

## Security summary

Parameterised SQL everywhere; strict CSP and security headers; rate limiting (auth, uploads, exports, API); body-size limits; uploads are verified by magic bytes, decoded, size-capped and re-encoded (strips metadata and trailing payloads); SVGs go through an allow-list sanitiser; fonts are magic-byte checked; uploads are served with a sandboxing CSP; template and upload IDs are validated; permission checks (`admin.*`, `templates.manage`, `sync.run`, `community.moderate`, `users.manage`, `system.view`) run on the server.

## Changelog: motion and tools

- Motion layer (app.css, editor.css): page and tile entrance, staggered reveals, spring buttons, modal/toast pop, sidebar hover, drifting sign-in wall, editor panel and canvas transitions. All disabled under prefers-reduced-motion.
- New editor script `editor-tools.js`: Tools panel (eyedropper, swap fill/stroke, replace colour, grid + snap, align objects to each other, distribute, centre in template, mirror copy, repeat/array, rotate 90/15, select/lock/show all) and an Effects group in Properties (drop shadow, corner radius, dashed outline). Grid shortcut: G.

## Editor tools (v2.1)

- **Fonts:** 80+ fonts in groups (standard, display, sans, tech/stencil, serif, script, mono) plus your own uploads. Google fonts load only when first used, so the editor starts fast.
- **Draw tab:** freehand pencil, spray and dot brushes; every stroke is a normal editable layer.
- **Image adjustments:** brightness, contrast, saturation, hue, blur, black-and-white / sepia / invert, one-click looks, and *Remove a colour* for logos on flat backgrounds.
- **Blend modes** (multiply, screen, overlay, ...) on any layer.
- **Text style & effects:** Shadow, Lift, Outline, Hollow, Neon, Echo, line height, underline, strikethrough, case conversion.
- Not included: this is not a full Photopea/PSD editor (no PSD import, masks or pixel-level retouching).

## Performance

Text assets are served brotli/gzip-compressed and cached; section thumbnails are generated during sync; template sync downloads three files at a time (`SYNC_DOWNLOAD_CONCURRENCY`, 1-6) and logs progress (`Sync #N: [12/80] Vehicle: downloading 4 of 4 files`).
On Render, attach a persistent disk and set `DATA_DIR=/var/data`, otherwise the database and templates are erased on every deploy.

## Memory (small-instance safeguards)

A web service on a 512 MB instance was restarted for exceeding its memory limit. The template sync used to decode multiple large vehicles and buffer multiple 3D models simultaneously. The sync now defaults to one vehicle/file at a time; large body requests and image transformations are admitted one at a time, request-body concurrency is capped, and background sync skips work if memory pressure remains high. The ONNX classifier adds roughly 225 MB RSS in a local Windows measurement when first loaded, so it is serialized and should be used with a 512 MB-or-larger instance. Actual RSS depends on the host and loaded data; monitor `/api/health/memory`.

- `memguard.js`: reads the container limit, rejects excess heavy requests, drops caches under pressure, and provides `/api/health/memory`.
- Templates are validated by streaming the decode into a tiny image (the pixels are never held), one template is ingested at a time (`IMAGE_CONCURRENCY`), and downloads are capped by a byte budget (`SYNC_DOWNLOAD_BUDGET_MB`).
- `.glb` models stream to disk instead of into memory; thumbnails read from disk, are deduplicated and queued; sharp's cache and thread count are small (`SHARP_CONCURRENCY`).
- Prepared SQL statements are cached, the compressed-asset cache is capped at 16 MB, the vehicle list is cached for 5 s.
- `npm start` sets `MALLOC_ARENA_MAX=2` and a 220 MB heap cap (use `npm run start:windows` on Windows). The classifier uses one WASM thread and loads only when publishing is first requested.

## Vehicles: automatic add, admin removal

The sync adds every vehicle it finds and makes it live as soon as it has a template (no approval step), every hour. Admin > Vehicles & templates has **Remove** (hides the vehicle; the sync never re-adds or touches it; existing projects keep working) and **Restore**. Vehicles that vanish from the source are hidden automatically and return on their own if they reappear. Manually imported vehicles still wait for approval.

## Mobile

Every page is responsive. In the editor (<= 900 px) the canvas fills the screen; **Tools** and **Edit** open as bottom sheets from a dock (with Fit, Undo, Redo, Share); pinch to zoom and pan with two fingers.

## Legal pages and the Roblox-link video

| URL | What it is |
|---|---|
| `/terms` | Terms of Service |
| `/privacy` | Privacy Policy |
| `/link-roblox` | Video walkthrough + written steps for signing in with / linking Roblox (its own shareable link) |

All three are rendered by `page-legal.js` and are linked from the footer, the sign-in page and Account. The text describes what the code actually does (scopes `identify` / `openid profile`, hashed sessions, 30-day guest cleanup, etc.), so **review it and edit the wording in `page-legal.js` if your deployment differs** (contact details, retention, your own legal advice). Update the `UPDATED` date when you change it.

The video is `roblox-link-demo.mp4` (+ `roblox-link-demo.vtt` captions and `roblox-link-demo-poster.png`). It is an **animated illustration** of the flow, not a recording of the live Roblox screens. If Roblox's app review (or you) want a real screen recording, just replace `roblox-link-demo.mp4` with your own file of the same name. The server answers HTTP Range requests so it plays on iPhones. The animation source is `video-src/link-roblox-demo.html` (not served); each frame is drawn with `renderAt(seconds)`, so it can be re-rendered to MP4 with any headless browser + ffmpeg.

## Admin on phones

The admin area is fully usable on phones: tabs become a swipeable row, tables turn into stacked label/value cards, forms go full width and buttons get touch-sized. Implemented in `page-admin.js` (`cardify`) and the "Admin area on phones" block at the end of `app.css`.
