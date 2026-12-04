# Monocross Studios

Static website with a small admin panel at `/admin`. Hosted on Vercel. Devlog data, covers and update media are stored in Backblaze B2 (S3-compatible object storage). Soundtrack audio alone is stored in DBByte.

## Structure

See **API.md** for the Member and Admin API contract (auth, scopes, errors, namespaces).

```
index.html              the website (inline styles, scripts in js/site.js)
css/theme.css           design layer: liquid glass, animated backdrop, switch toggles
css/ui.css              shared Material 3 Expressive tokens and component styles
js/theme.js             animated backdrop and pointer light for glass surfaces
js/ui.js                shared UI manager (buttons, dialogs, toasts, indicators)
js/site.js              public site behaviour and form logic
vendor/                 self-hosted Material 3 Expressive and Lit modules
assets/rokori.png       Rokori logo used by the community buttons and card
app/                    official Studio app for PC and phone, served at /app (app.js does the work)
admin.html              admin panel, served at /admin
embed.js                ad embed script for other sites
embed-demo.html         live demo of the embed
api/pack.js             the whole server: routes, admin session, storage, devlog
vercel.json             output folder, /admin and /api rewrites, security headers
README.md               this file
```

Every `/api/<route>` request is rewritten to `api/pack.js`, so the server is one function.

The public site, the account app and the admin share one UI layer. Pages load `/js/ui.js`
and call `MCUI` for busy buttons, wavy progress, full-page loading, switches,
checkboxes, dialogs and toasts; `/css/ui.css` supplies the matching tokens. Each page
sets `data-surface="site"`, `data-surface="app"` or `data-surface="admin"` so the same
components pick up the right accent and density. `vendor/` is committed so the site
never needs a CDN or a build step.

## Environment variables

Set these in Vercel: Project → Settings → Environment Variables.

| Name | Value |
| --- | --- |
| `DBBYTE_ACCESS_KEY_ID` | DBByte access key ID |
| `DBBYTE_SECRET_ACCESS_KEY` | DBByte secret access key |
| `ADMIN_PASSWORD` | Password for the admin panel |
| `ADMIN_SESSION_SECRET` | Long random text used to sign the admin session |

The endpoint (`s3.dbbyte.com`), region and bucket name (`monocross-studios`) are set at the top of `api/pack.js`. They are not secrets.

Backblaze B2 variables (`B2_ENDPOINT`, `B2_REGION`, `B2_BUCKET`, `B2_KEY_ID`, `B2_APPLICATION_KEY`) are required. `DBBYTE_API_KEY` and `DBBYTE_BUCKET` are used only for soundtrack audio.

Also remove any Build Command left over in the Vercel settings. This project no longer has a build step.

## Storage setup

1. Create the bucket `monocross-studios` in DBByte. Everything, including banners and the devlog, is stored there.
2. Keep the bucket private. The server signs each media link for one week, so files stay hidden from anyone without a link from the devlog.
3. Images under 4 MB work even without a CORS rule, because they fall back to `/api/upload-file`. Videos and larger files upload straight from the browser, so the bucket needs a CORS rule that allows `PUT` from `https://monocross-studios.vercel.app` (and `http://localhost:3000` if you test locally).

## Publishing an update

1. Open `/admin` and log in.
2. Pick the game, write the version (for example `0.0.2`), the date, the title and the text. Separate paragraphs with a blank line.
3. Select images or videos. They are published in the order you select them.
4. Click Publish. The files go straight to storage, then the update is added to `devlog.json`.

Deleting an update in the panel removes it from the devlog and deletes its files in the bucket.

## Security

- The site sends strict security headers from `vercel.json`: a Content-Security-Policy that only allows the site's own files, the font and CDN hosts it uses, and storage links; no framing; no MIME sniffing; a strict referrer policy; and no camera, microphone or location access.
- Every link has to be https://. Text from the admin (names, descriptions, titles) is shown as plain text, never as HTML.
- Uploads are checked on the server: allowed file types per purpose, size limits, and paths that must stay inside the folder for that game, update or ad.
- The admin session is an HMAC-signed HttpOnly cookie that expires after 7 days. The admin pages are not indexed and are never cached.
- The Content-Security-Policy allows one inline import map and no other inline scripts. The import map's sha256 hash is pinned in `vercel.json`; page logic stays in `js/site.js`, `js/admin.js` and `js/ui.js`.

## Notes

- Media links expire after a week. The website and admin get fresh links every time they read the devlog, so nothing needs to be done when a link expires.
- If an upload finishes but saving fails, the files stay in `updates/<game>/<version>/`. Delete them in the DBByte dashboard before trying again with the same version.
- Games are managed in the admin (Games tab): add, edit and delete. Each game gets a 12-digit ID, generated automatically. Its folder and files use that ID.
- Built-in games (Bloodtubies I and Decadent) are added once, on the first load, without banners. A game deleted in the admin stays deleted.
- Game media supports PNG, JPG, WEBP, GIF (images) or MP4 and WEBM (videos), up to 20 items at 50 MB each. Media can be reordered with keyboard-accessible controls; the first item is featured. Videos are lazy-loaded and never autoplay on mobile.
- Built-in games start without a banner. To bring back the Bloodtubies artwork, open Games in the admin, edit Bloodtubies I and upload its banner.
- Ads come in two kinds. A banner goes to the top of the site or between the games. A popup opens after a delay you choose, once per visit or once per day. Ads have an image and an optional https:// link. HTML is never accepted, so ads cannot run scripts.
- Admin sessions last 7 days. Changing `ADMIN_SESSION_SECRET` signs everyone out immediately.
- Sign-in is limited to 10 failed attempts per client every 15 minutes (best effort; each server instance counts separately).

## Ad embed API (for other websites)

Other sites can show Monocross banners and popups with one script and one tag per slot. The script is `/embed.js` and the data comes from `/api/embed`, which is public and read-only.

```html
<script src="https://monocross-studios.vercel.app/embed.js" async></script>
<div data-monocross-ad="banner" data-size="small"></div>
<div data-monocross-ad="banner" data-size="medium"></div>
<div data-monocross-ad="banner" data-size="big"></div>
<div data-monocross-ad="popup" data-size="medium" data-delay="5" data-frequency="day"></div>
```

- Two kinds: `banner` and `popup`. Three sizes: `small`, `medium`, `big`.
- A slot shows the live campaigns of that kind first, then the banners of released games that have a download link. With no campaigns, a slot still shows game promos.
- `GET /api/embed?kind=banner|popup&size=small|medium|big` returns the items as JSON. Links are checked to be https:// both when saved and when served.
- The script draws each ad inside a Shadow DOM, so the host page's CSS cannot change it. Text is written as plain text.
- `/embed-demo.html` is a live page with every size and the install snippet.

## Public surface

The home page shows live telemetry in the hero, and a keyboard command deck: `/` or `Cmd/Ctrl+K` opens it, `G`, `U`, `T`, `D` and `K` jump straight to the games, the devlog, the team, Discord and TikTok. None of it exposes storage paths or admin state.

`GET /api/studio` returns the public studio manifest: game count, development count, update count, media count, release count, game summaries, latest update and next release. It is cacheable for 60 seconds, supports ETags, and allows cross-origin read-only clients. It contains no signed media URLs and no private fields.

`GET /api/status` is a lightweight health endpoint for uptime monitors (config + storage reachability + latency). Returns 200 or 503 with a small JSON body and short public cache. No secrets.

## Loading screen

`index.html` shows a black loading screen with the wordmark and a red bar. It leaves when the page and fonts are ready, with a short minimum time so it never flickers, and a 4 second limit so a slow network never traps the visitor. Motion is reduced when the visitor asks for it, and the screen is hidden when JavaScript is off.

## Studio applications

The join form is its own page at `/form` (a view of `index.html`, switched by the path `/form`). The home page links to it. Each submission is checked on the server by `POST /api/form` and saved as a JSON file in the private bucket at `applications/<id>.json`. The admin panel has an Applications tab. It lists the newest 100 with every answer, the terms version and the acceptance time, and can delete one.

- The roles, languages and tools shown in the form come from `APPLY_OPTIONS` in `api/pack.js`. The server only accepts values from those lists. To add an option, add it there. The form picks it up on the next load.
- The terms have a version, `TERMS_VERSION` in `api/pack.js`. The server refuses any submission that does not accept the current version, and it stores the version and the time of acceptance with each application.
- When you change the terms text in the dialog in `index.html`, change `TERMS_VERSION` too. Otherwise new applications would be recorded as accepting the old text.
- The form has a hidden honeypot field (`website`). Submissions that fill it in are refused. Each client can send 5 applications every 10 minutes; the limit is kept in memory, so it is best effort, like the sign-in limit.
- Applicants' email addresses are personal data. Keep the bucket private, and delete applications when you no longer need them.

## Game editions

A game can have up to 5 editions, such as Story Mode and Multiplayer. In the admin, open a game and add one edition per line in the EDITIONS section: `name | https link | description`. A line without a link shows the button as Coming soon. On the site, editions appear as a selector on the card. Choosing one changes the description and the button without reloading the page. Editions have no media of their own yet; the card keeps the game's media.

## Launcher data

Each game has a `launcher` object. It holds whether the launcher supports the game, the platforms (`pc-native`, `pc-compatibility`, `android`, `ios`, `web`, `other`), minimum requirements, install and download sizes in MB and a manifest link. The manifest holds the files, versions, hashes and launch command, so the launch command is never published on the site. The game dialog in the admin edits these fields in its LAUNCHER section.

## Compact layout

The home page shows the games, releases, updates and team without extra decoration. The intro sequence, letterbox bars, lens, timecode, hero HUD, marquee, large background numbers, scroll cue and signal canvas were removed from the markup. The scripts that used them check that the elements exist before they run. The compact rules are in one block at the end of the main stylesheet, under "Compact layout". Section spacing and the hero height are set there.

## Pages

`index.html` is the whole public site: the home page and the application page. The page at `/form` is the same document; the path switches the view on load, and the rewrite in `vercel.json` sends `/form` to `index.html`. `admin.html` is the admin. Styles are inline in `index.html` and in `admin.html`. The design layer is the one separate stylesheet, `css/theme.css`, loaded after the inline styles.

## Home popups

The home page shows popups one at a time, in this order: Discord and TikTok, then sponsored popups from the admin, then the invitation to apply. Each popup waits for the one before it to close, plus the gap set in the admin. The Discord/TikTok and application popups are set in the admin's Popups tab, or with `PATCH /api/popups` (fields: `gapSeconds`, `social`, `apply`; each of `social` and `apply` has `enabled`, `delaySeconds` and `frequency`, which is `session` or `day`). The public devlog returns the settings in `popups`.

## Application languages

The form offers four languages: Português (Brasil), Português (Portugal), Español and English. The server accepts only these.

## Form address

The application form is at `/form`. The old `/apply` address redirects to it, so links shared earlier still work.

## Security notes

- Sessions: the admin cookie is `__Host-` prefixed, `HttpOnly`, `Secure`, `SameSite=Strict`, lasts one week (`SESSION_MS`), and carries the role inside the signed value. Sessions created before this version are invalid: sign in again once after deploying.
- Roles: `admin`, `claude_code_guy` and `gpt_astra_guy` are defined with their permissions in `ROLES` in `api/pack.js`. Every write calls `assertCan(req, permission)`. The role is read from the signed cookie only.
- Cross-site writes: any write whose `Origin` is not this host gets 403.
- Uploads: browsers send files straight to Backblaze B2 through short-lived signed links. After the upload, the server checks the stored size and the real file type from its first bytes. A renamed file is refused and deleted. Upload links are signed and bound to one game and one file.
- Content Security Policy: `script-src` allows only this site, the pinned icon library host and the sha256 hash of the inline import map. Page logic lives in `js/site.js`, `js/admin.js`, `js/ui.js` and the account app; Material components and Lit are self-hosted under `vendor/`. `style-src` still allows `'unsafe-inline'` for `style` attributes used by the pages and Material components.
- Known limit: the role passwords are shared secrets per role, not personal accounts. Personal accounts come with the external auth provider (see below).

## Environment variables (set in Vercel)

```bash
# Copy to Vercel Environment Variables. Never commit real values.

# Admin sign-in (one password per role, until an external auth provider is connected)
ADMIN_PASSWORD=                 # role: admin (full access)
CLAUDE_CODE_GUY_PASSWORD=       # role: claude_code_guy (content, games, media, soundtrack, logs)
GPT_ASTRA_GUY_PASSWORD=         # role: gpt_astra_guy (same permissions as claude_code_guy)
ADMIN_SESSION_SECRET=           # long random string; signs sessions and upload links

# Backblaze B2 (S3-compatible API). Create an application key limited to this bucket.
B2_ENDPOINT=                    # e.g. s3.us-west-004.backblazeb2.com
B2_REGION=                      # e.g. us-west-004
B2_BUCKET=                      # bucket name, private (no public listing)
B2_KEY_ID=                      # application key ID
B2_APPLICATION_KEY=             # application key secret
# Older names still read as a fallback: DBBYTE_ENDPOINT, DBBYTE_REGION, DBBYTE_BUCKET,
# DBBYTE_ACCESS_KEY_ID, DBBYTE_SECRET_ACCESS_KEY.

# Supabase (accounts, staff sign-in and game connections). Server keys never reach the browser.
SUPABASE_URL=                   # https://<project-ref>.supabase.co
SUPABASE_PUBLISHABLE_KEY=       # public key, safe in the browser
SUPABASE_SERVICE_ROLE_KEY=      # server only: used to read and write the game tables
SUPABASE_JWT_SECRET=            # only if the project still uses the legacy HS256 secret
```

## Soundtrack

Each game has folders (nested up to four levels), tracks and artwork. The admin view is "Soundtrack". Public pages show a soundtrack panel on game cards and a persistent mini-player. Playback starts only when a visitor chooses a track; links to the audio last five minutes.

Versioned API (`/api/v1`):

- `GET /api/v1/health`, `GET /api/v1/me`
- `GET /api/v1/games/:game/soundtrack` (public list, no storage keys)
- `GET /api/v1/games/:game/soundtrack/tracks/:track/stream` and `/artwork` (short-lived links)
- Writes need `soundtrack.manage`: folders (`POST`, `PATCH`, `DELETE`), uploads (`POST .../uploads`), tracks (`POST`, `PATCH`, `DELETE`, `.../replace`, `.../artwork`, `.../reorder`)
- `GET /api/v1/admin/roles` needs `users.manage`; `GET /api/v1/admin/audit` needs `logs.view`

## Official app API (accounts and connected games)

The official Studio app signs the player in with Supabase (the same sign-in as the site) and then calls these routes with the Supabase access token in `Authorization: Bearer <token>`.

- `GET /api/v1/account` returns `{ id, email }` for the signed-in player.
- `GET /api/v1/account/connections` lists the games the player connected: `{ connections: [{ clientId, name, connectedAt }] }`, newest first.
- `DELETE /api/v1/account/connections/:clientId` disconnects one game. The game's access token stops working at once, because `GET /api/v1/oauth/me` checks that the link still exists.

Games connect through the consent flow in the Connection flow section above. The app only reads and removes links; it never sees game tokens or their secrets.

## Browser uploads (CORS)

Files go from the browser straight to the bucket, so the bucket must allow this site. The two quick options in the Backblaze web page are for sharing files; for uploads, create a custom rule with the B2 command line tool. Save this as `cors.json`:

```json
[{"corsRuleName":"monocross-uploads","allowedOrigins":["https://monocross-studios.vercel.app"],"allowedOperations":["s3_put","s3_get","s3_head"],"allowedHeaders":["content-type","range"],"exposeHeaders":["ETag"],"maxAgeSeconds":3600}]
```

Then run (log in with the master key, since only it can change bucket settings; the key in Vercel stays the application key):

```bash
b2 account authorize
b2 bucket update --cors-rules "$(cat cors.json)" monocross-studios allPrivate
```

On Windows PowerShell use `--cors-rules (Get-Content cors.json -Raw)`. Older tool versions call the commands `b2 authorize-account` and `b2 update-bucket`. Keep `allPrivate` at the end: the bucket must stay private. The Soundtrack tab then shows "Browser uploads are allowed".

## Accounts with Supabase

Sign-in uses Supabase Auth (email and password, Google, Discord). Access tokens are checked against the project's public signing keys (RS256 or ES256); the legacy HS256 secret is accepted only when `SUPABASE_JWT_SECRET` is set. Staff roles come from the user's `app_metadata.role` (`admin`, `claude_code_guy` or `gpt_astra_guy`), which only project administrators can set.

Dashboard setup in Supabase (Authentication > URL Configuration):

- Site URL: `https://monocross-studios.vercel.app`
- Redirect URLs (allow list): `https://monocross-studios.vercel.app/auth/callback` and `https://monocross-studios.vercel.app/**`. The site sends every sign-in (e-mail confirmation, Google, Discord) to `/auth/callback` with no query string, and remembers the page to return to in the browser. While developing, add `http://localhost:3000/**` or your local address.

`/oauth/consent` is not the URL Supabase redirects to after a login. It is the page where a game asks for a connection. After signing in, Supabase sends the player to `/auth/callback`, which shows "Redirecting to the main website..." and returns them to the page they were on (for a game connection, back to `/oauth/consent` with the game's request).

Providers (Authentication > Providers): enable Google and Discord with their own client ID and secret. In the Google and Discord developer consoles, the redirect (callback) address is the Supabase one, shown in the provider page of the dashboard, in the format `https://<project-ref>.supabase.co/auth/v1/callback`. That address is not the site's address.

Tables for game connections (run once in the SQL editor; row level security stays on with no public policies, so only the server key can read or write):

```sql
create table game_clients (
  client_id text primary key,
  name text not null,
  redirect_uris text[] not null
);
create table oauth_codes (
  code_hash text primary key,
  client_id text not null references game_clients(client_id),
  user_id uuid not null,
  redirect_uri text not null,
  code_challenge text not null,
  scope text not null,
  expires_at timestamptz not null,
  used boolean not null default false
);
create table game_links (
  user_id uuid not null,
  client_id text not null references game_clients(client_id),
  created_at timestamptz not null default now(),
  primary key (user_id, client_id)
);
alter table game_clients enable row level security;
alter table oauth_codes enable row level security;
alter table game_links enable row level security;
```

Connection flow for a game: the game opens `/oauth/consent?client_id=…&redirect_uri=…&state=…&code_challenge=…&code_challenge_method=S256&scope=account.link`. The player signs in if needed and approves. The site redirects to the registered address with a one-time `code` (valid 60 seconds, stored only as a hash) and the same `state`. The game exchanges the code at `POST /api/v1/oauth/token` with its `code_verifier`, and receives a token valid for 15 minutes. `GET /api/v1/oauth/me` with that token returns the linked account. Games are registered by `users.manage` with `POST /api/v1/admin/game-clients`.

## Not built yet

- Connection tests against a live Supabase project: the logic is tested with a stand-in for the Supabase REST API and with generated keys, but not yet against the real service.
- Browser test of the consent page is not stable in the test environment; it has to be checked by hand after deploy.
- Staff sign-in button in the admin screen (the admin still uses the password per role; the account route `POST /api/v1/auth/session` is ready).
- Full CMS for game pages, the progressive-disclosure forms, and the image edit workflow.
- Media library folders and bulk actions; drag and drop (the reorder buttons are the non-drag alternative).
- OpenAPI document for the v1 API.
- Removing `'unsafe-inline'` from `style-src`.

## SEO

`robots.txt` allows the public pages and blocks `/admin` and `/api/`. `sitemap.xml` lists `/` and `/form`. The home page has a canonical URL, Open Graph URL, and Organization structured data (JSON-LD) that match the site's own text.
