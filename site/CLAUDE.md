# Monocross Studios

Static site + one serverless function. Deployed on Vercel.

## Layout

- `index.html` — site markup and inline styles
- `admin.html` + `js/admin.js` — admin panel at `/admin`
- `js/site.js` — site scripts
- `js/ui.js` + `css/ui.css` — shared `MCUI` behaviour layer and Material 3 Expressive tokens
- `vendor/` — self-hosted Material 3 Expressive and Lit modules (no build step)
- `api/pack.js` — the entire backend; every `/api/<route>` rewrites here
- `vercel.json` — output dir, `/admin` + `/api` rewrites, security headers
- `css/theme.css`, `js/theme.js` — design layer (liquid glass, animated backdrop, switch toggles)
- `embed.js`, `embed-demo.html` — ad embed for third-party sites

## Conventions

- No build step, no framework, no dependencies. Keep it that way.
- Backend = one file. Add routes inside `api/pack.js` router, not new files.
- Env vars (Vercel only): `DBBYTE_ACCESS_KEY_ID`, `DBBYTE_SECRET_ACCESS_KEY`, `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`. Never hardcode or commit them.
- Storage: Backblaze B2 (S3 API) for everything: media, covers, devlog, applications. Soundtrack audio alone goes to DBByte (REST API, `DBBYTE_API_KEY`). Constants live at the top of `api/pack.js`.
- Browser uploads go through same-origin proxies (`/api/v1/artwork-put`, `/api/v1/dbbyte-put`), so no bucket CORS rule is needed for them.

## Working rules

- Read only the file section needed; don't dump whole files.
- Preserve exact code, commands, error text, and config values.
- Verify frontend changes in a browser only when behavior is visual or interactive.
- Don't reformat unrelated code.
