# Monocross Studios API

Machine-readable contract for the **Member Dashboard** and **Admin Dashboard** clients.

Base URL (production): `https://monocross-studios.vercel.app`  
All traffic must be **HTTPS**.

This document is the source of truth for client implementers. Do not guess auth, scopes, or error shapes.

---

## Principles

1. **CORS is not authentication.** Origin / Referer / User-Agent are never credentials.
2. **Authorization is always server-side.** Hiding a button in a UI does not protect a route.
3. **No long-lived secrets in apps.** Mobile and web clients never embed storage keys, admin passwords, or signing secrets.
4. **Short-lived access tokens** for members (Supabase JWT). **HttpOnly session cookies** for admin web. Refresh is handled by the identity provider; the API validates tokens on every protected call.
5. **Least privilege.** Every protected route checks an explicit permission/scope.
6. **Public data is intentionally public.** Everything else requires auth.

---

## Namespaces

| Prefix | Audience | Auth |
|--------|----------|------|
| `/api/devlog`, `/api/embed`, `/api/studio`, `/api/apply`, `/api/visit`, `/api/status` | Public / anonymous | None (rate-limited where needed) |
| `/api/v1/member/*` | Signed-in members (players / applicants with accounts) | Bearer access token (Supabase JWT) |
| `/api/v1/admin/*` | Studio staff | Admin session cookie **or** staff Bearer with admin role in claims |
| `/api/v1/*` (legacy mixed) | Mixed | See per-route notes — prefer member/admin namespaces in new clients |

Rewrites (`vercel.json`):

- `/api/v1/:path*` → `/api/pack?route=v1&path=:path*`
- `/api/:route` → `/api/pack?route=:route`

---

## Authentication

### Member (Bearer)

```
Authorization: Bearer <access_token>
```

- Access tokens are issued by Supabase Auth (email/OAuth).
- Lifetime: provider default (typically ~1 hour). Clients use the provider refresh flow; the Monocross API does not issue its own refresh tokens.
- The API verifies the JWT signature against the project JWKS / secret and rejects expired, malformed, or revoked tokens.
- Staff permissions are **never** inferred from the client. Staff roles live in server-controlled `app_metadata` (or equivalent), set only by administrators.

### Admin (session cookie)

```
Cookie: __Host-mc_admin=<role>.<expiry_ms>.<hmac>
```

- Issued by `POST /api/session` after password verification.
- Cookie flags: `HttpOnly`, `Secure`, `SameSite=Strict`, `__Host-` prefix (no Domain attribute).
- HMAC uses `ADMIN_SESSION_SECRET`. Role and expiry are covered by the signature (tamper-evident).
- Expiry: 7 days from issue (server-defined).
- Logout: `DELETE /api/session` clears the cookie.

### Admin (Bearer, for non-browser admin apps)

Staff tokens must carry a verified staff role in claims. The API maps role → permission list server-side (`ROLES` table). A client cannot escalate by sending a different role string.

### What is never auth

- `Origin`, `Referer`, `User-Agent`
- Presence of a UI route
- “Secret” query parameters embedded in apps
- Storage presign URLs as identity

---

## Roles and permissions (admin)

| Role key | Typical use | Permissions (examples) |
|----------|-------------|------------------------|
| `admin` | Full studio control | `content.edit`, `games.edit`, `media.manage`, `soundtrack.manage`, `publish`, `users.manage`, `settings.manage`, `logs.view`, `tools.run` |
| `claude_code_guy` / `gpt_astra_guy` | Restricted staff | Subset defined in server `ROLES` |

Every mutating admin route calls `assertCan(req, permission)`. Missing or insufficient permission → **403**.

---

## Error shape

### Legacy routes (`/api/:route`)

```json
{ "error": "Human-readable message" }
```

### Versioned routes (`/api/v1/...`)

```json
{
  "error": {
    "code": "unauthorized" | "forbidden" | "not_found" | "validation_error" | "rate_limited" | "internal_error" | "...",
    "message": "Human-readable message"
  }
}
```

| HTTP | Meaning |
|------|---------|
| 400 | Validation / bad input |
| 401 | Missing or invalid authentication |
| 403 | Authenticated but not allowed |
| 404 | Unknown route or resource |
| 405 | Method not allowed |
| 413 | Body too large |
| 429 | Rate limited |
| 503 | Misconfigured environment / dependency down |

Clients must not parse message strings for control flow; use status + `code` when present.

---

## Rate limits (server-side)

| Surface | Rule (approximate) |
|---------|---------------------|
| Admin password sign-in | Per-IP throttle; failed attempts do not reveal which field failed |
| Application submit (`POST /api/apply`) | ~5 per client per 10 minutes |
| Visit counter (`POST /api/visit`) | One counted visit per client per 5 minutes |
| Upload URL minting | Authenticated + permission; size/type validated |

Exact numbers may change; treat **429** as retryable with backoff.

---

## Token lifecycle (member)

1. Client signs in via Supabase (or future IdP).
2. Client stores access + refresh tokens using the provider SDK secure storage (not in localStorage if avoidable on web).
3. Each API call: `Authorization: Bearer <access_token>`.
4. On **401**, client attempts refresh once; if refresh fails, return to signed-out state.
5. Server never accepts expired tokens. No “grace” window for privileged writes.

Admin session: re-login after cookie expiry; no refresh token for the password session.

---

## Public endpoints

### `GET /api/devlog`

Public catalogue: games, updates metadata, team public fields, site copy, popup settings.  
**No** storage credentials, **no** private paths, **no** application PII.

### `GET /api/embed?kind=banner|popup&size=...`

Public ad creative for embed script.

### `GET /api/studio`

Public studio facts for partners/embeds.

### `GET /api/apply` / `POST /api/apply`

Public application form options and submission. POST is rate-limited and validated. Honeypot + server-side field rules apply.

### `GET|POST /api/visit`

Anonymous traffic stats (aggregated). POST is rate-limited and bot-filtered.

### `GET /api/status`

Lightweight public health check for uptime monitors and the site itself.

```json
{
  "ok": true,
  "service": "monocross-studios",
  "version": "1.0",
  "time": "ISO-8601",
  "uptime": 12345,
  "checks": {
    "config": "ok",
    "storage": "ok",
    "storageLatencyMs": 42
  }
}
```

Returns 503 when config or storage is unhealthy. No secrets or private data.

### `GET /api/v1/health`

```json
{ "status": "ok", "api": "v1", "time": "ISO-8601" }
```

### `GET /api/v1/stats`

Public aggregates (visits, accounts, team size). Cacheable briefly.

### `GET /api/v1/games`

Public game list summary (id, slug, name, status, release, soundtrack counts).

---

## Member namespace (`/api/v1/member/*`)

All routes require a valid member access token unless marked public.

### `GET /api/v1/member/me`

**Auth:** Bearer member  
**Response 200:**

```json
{
  "id": "uuid",
  "email": "user@example.com",
  "displayName": "string|null",
  "roles": [],
  "createdAt": "ISO-8601"
}
```

### `GET /api/v1/member/applications`

**Auth:** Bearer member  
**Response 200:** `{ "applications": [ { "id", "status", "createdAt", "updatedAt" } ] }`  
Only the caller’s applications (no IDOR).

### `GET /api/v1/member/applications/:id`

**Auth:** Bearer member  
**403/404** if not owner.

### Linked game accounts

Existing account linking under `/api/v1/account/*` remains; new clients should prefer `/api/v1/member/...` wrappers that enforce the same ownership checks.

**IDOR rule:** resource IDs in the path are always checked against `sub` from the verified token. Never trust a `userId` from the body for authorization.

---

## Admin namespace (`/api/v1/admin/*`)

All routes require admin authentication **and** the listed permission.

### `GET /api/v1/admin/me`

**Permission:** any valid admin session  
**Response:** `{ "role", "permissions": ["..."] }`

### `GET /api/v1/admin/roles`

**Permission:** `users.manage`  
**Response:** `{ "roles": { "<role>": ["perm", ...] } }`

### `GET /api/v1/admin/audit`

**Permission:** `logs.view`  
**Response:** `{ "entries": [ { "at", "action", "detail" } ] }` (newest first, capped)

### `GET /api/v1/admin/storage`

**Permission:** `media.manage`  
**Response:** storage health (no secrets): reachability, CORS check result messages.

### `POST /api/v1/admin/game-clients`

**Permission:** `users.manage`  
**Body:**

```json
{
  "client_id": "lowercase-slug",
  "name": "Game display name",
  "redirect_uris": ["https://app.example/callback"]
}
```

**Rules:** `client_id` 3–64 `[a-z0-9-]`; 1–5 https redirect URIs (http only for localhost); no fragments.

### Games / updates / ads / team / popups / site

Prefer existing authenticated routes until fully migrated:

| Action | Route | Permission |
|--------|-------|------------|
| List/edit games | `/api/games` | `games.edit` |
| Publish update | `/api/updates` | `publish` / `content.edit` |
| Ads | `/api/ads` | `content.edit` |
| Team | `/api/team` | `users.manage` |
| Popups timing | `/api/popups` | `content.edit` |
| Site copy | `/api/site` | `settings.manage` |
| Applications review | `/api/applications` | `users.manage` |
| Mint upload URL | `/api/upload-url` | `media.manage` |
| Activity log | `/api/activity` | `logs.view` |

**Destructive actions** (delete game, delete update, reject application) require the same permission checks and should be confirmed in the UI; the API still enforces auth even if the UI is bypassed.

---

## Uploads and storage

1. Client requests a presigned upload URL via an **authenticated** admin route with purpose, size, and content type.
2. Server validates type/size/path prefix for the game or update.
3. Client `PUT`s bytes **directly to storage** when CORS allows; otherwise falls back to `/api/upload-file` (authenticated, size-capped).
4. Presigned URLs are short-lived and path-scoped. They are **not** identity tokens.
5. Clients never receive long-term storage access keys.

---

## Cross-site writes

For non-GET methods, if `Origin` is present it must match the request host. This is CSRF defence-in-depth for cookie sessions, **not** a substitute for authentication.

Admin cookie is `SameSite=Strict` + `__Host-`.

---

## Pagination

Where lists grow (applications, audit, activity):

- Default page size: 50 (server may cap lower).
- Query: `?limit=50&cursor=<opaque>` when implemented.
- Response: `{ "items": [...], "nextCursor": "..." | null }`.

Until cursor pagination is exposed on a route, assume a hard server-side cap (e.g. audit 100).

---

## Examples

### Member: current user

```http
GET /api/v1/member/me HTTP/1.1
Host: monocross-studios.vercel.app
Authorization: Bearer eyJhbGciOi...
```

### Admin: audit log

```http
GET /api/v1/admin/audit HTTP/1.1
Host: monocross-studios.vercel.app
Cookie: __Host-mc_admin=admin.1730000000000.abc123...
```

### Public health

```http
GET /api/v1/health HTTP/1.1
```

```json
{ "status": "ok", "api": "v1", "time": "2026-12-01T17:00:00.000Z" }
```

---

## Security checklist for client authors

- [ ] No storage or admin secrets in the app binary or env shipped to devices
- [ ] Tokens only in secure storage; send only on HTTPS
- [ ] On 401, refresh once then sign out
- [ ] Never authorize UI-only (always handle 403)
- [ ] Validate deep links / redirect URIs against allowlists
- [ ] Do not log access tokens, cookies, or PII from applications
- [ ] Treat every `userId` / `applicationId` from the network as untrusted until the server confirms ownership

---

## Migration notes

Legacy `/api/*` admin routes remain for the current `admin.html` SPA. New Member and Admin dashboard apps should target `/api/v1/member/*` and `/api/v1/admin/*` exclusively. Server authorization is identical in spirit: cookie or Bearer, permission checked on the server, no trust of client-supplied roles.
