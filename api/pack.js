// The whole server in one file. Vercel rewrites /api/<route> to this function with ?route=<route>.
// Sections: validation, admin sessions, storage (DBByte, S3 API), the devlog store, and the routes.
const crypto = require('crypto');

const MB = 1024 * 1024;
const FILE = 'data/devlog.json';
// Older deployments kept the database at the bucket root. It is read once here and moved to FILE on the next save.
const LEGACY_FILE = 'devlog.json';
let legacyPending = false;
const ACTIVITY_LIMIT = 200;
const WEEK_SECONDS = 7 * 24 * 60 * 60;
const HOUR_SECONDS = 60 * 60;
const SESSION_MS = WEEK_SECONDS * 1000;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const SERVER_UPLOAD_MAX = 4 * MB;
const JSON_MAX = 64 * 1024;
// Routes that may be cached and read without the admin cookie. Everything else is no-store.
const PUBLIC_ROUTES = new Set(['devlog', 'embed', 'studio', 'apply', 'visit', 'status']);

// Storage. Endpoint, region and bucket are not secrets, so they live here. Only the two keys come from Vercel.
// Backblaze B2 through its S3-compatible API. Set in Vercel: B2_ENDPOINT, B2_REGION, B2_BUCKET, B2_KEY_ID, B2_APPLICATION_KEY.
// The older DBBYTE_* names are still read as a fallback so an existing deployment keeps working.
// The endpoint is the host only, such as s3.us-west-004.backblazeb2.com. A protocol, trailing slashes or spaces pasted from the dashboard are removed.
function cleanEndpoint(value) {
  return String(value || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').replace(/\s+/g, '');
}

// For Backblaze the region is part of the endpoint, and signatures fail if the region differs, so the endpoint wins.
function regionFromEndpoint(endpoint) {
  const match = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/i.exec(endpoint);
  return match ? match[1] : '';
}

// Primary site storage: Backblaze B2 (S3 API). DBByte is only used for soundtrack audio (see audioStorage).
const STORE_ENDPOINT = cleanEndpoint(process.env.B2_ENDPOINT || 's3.us-west-004.backblazeb2.com');
const STORE = {
  endpoint: STORE_ENDPOINT,
  region: regionFromEndpoint(STORE_ENDPOINT) || (process.env.B2_REGION || 'us-west-004').trim(),
  service: 's3',
  bucket: (process.env.B2_BUCKET || 'monocross-studios').trim(),
};

// Asks the bucket what a browser would ask before uploading (the CORS preflight), from the site's own origin.
async function corsCheck(origin) {
  if (!origin) return { ok: null, message: 'CORS was not checked.' };
  try {
    const url = presign('PUT', `cors-check/${Date.now()}.tmp`, 60);
    const response = await fetch(url, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type' } });
    const allowOrigin = response.headers.get('access-control-allow-origin') || '';
    const allowMethods = response.headers.get('access-control-allow-methods') || '';
    const allowHeaders = (response.headers.get('access-control-allow-headers') || '').toLowerCase();
    const allowed = (allowOrigin === '*' || allowOrigin === origin)
      && (!allowMethods || /\bPUT\b/i.test(allowMethods))
      && (!allowHeaders || allowHeaders.includes('content-type') || allowHeaders.includes('*'));
    if (response.ok && allowed) return { ok: true, message: 'Browser uploads are allowed (CORS).' };
    return { ok: false, origin, status: response.status, message: `The bucket's CORS rules do not allow browser uploads from ${origin}. Add a custom CORS rule with the s3_put operation (README, "Browser uploads").` };
  } catch (err) {
    return { ok: null, message: 'CORS could not be checked from the server.' };
  }
}

// Plain-language reasons for the errors Backblaze returns.
const STORAGE_MESSAGES = {
  InvalidAccessKeyId: 'Backblaze did not accept the key ID. The master application key does not work with the S3 API: in Backblaze open App Keys, click "Add a New Application Key", and use that key\'s keyID and applicationKey. The key must also belong to the same account as the bucket.',
  SignatureDoesNotMatch: 'The application key is wrong, or B2_REGION does not match the endpoint. Copy B2_APPLICATION_KEY again and check the region.',
  NoSuchBucket: 'The bucket was not found. B2_BUCKET must be the exact bucket name.',
  AccessDenied: 'The key cannot use this bucket. Create the key for this bucket with read and write access, and turn on "Allow List All Bucket Names".',
  AuthorizationHeaderMalformed: 'The region does not match the endpoint. Check B2_REGION.',
};

// Built-in games, added to devlog.json once. After that the admin manages them.
const SEED_GAMES = [
  { slug: 'bloodtubies', name: 'Bloodtubies I', description: 'Horror game inspired by Slendytubbies 3.', status: 'released' },
  { slug: 'decadent', name: 'Decadent', description: 'Asymmetric horror inspired by Dead by Daylight.', status: 'in_development' },
];

// ---------- Validation ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const DIGITS_12 = /^\d{12}$/;
const UPDATE_CODE = /^[A-Za-z0-9]{12}$/;
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const VIDEO_EXTENSIONS = ['.mp4', '.webm'];

const isGameId = value => typeof value === 'string' && DIGITS_12.test(value);

function requireGameId(value) {
  if (!isGameId(value)) throw new HttpError(400, 'Game ID must be 12 digits');
  return value;
}

function randomDigits(length) {
  let out = '';
  while (out.length < length) out += crypto.randomInt(0, 10).toString();
  return out;
}

// Employee ID: exactly 12 characters, letters and numbers, unique and immutable.
const EMPLOYEE_ID = /^[A-Za-z0-9]{12}$/;
const EMPLOYEE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function isEmployeeId(value) {
  return typeof value === 'string' && EMPLOYEE_ID.test(value);
}

function requireEmployeeId(value) {
  if (!isEmployeeId(value)) throw new HttpError(400, 'Employee ID must be exactly 12 characters');
  return value;
}

function randomEmployeeId() {
  let out = '';
  for (let i = 0; i < 12; i += 1) out += EMPLOYEE_CHARS[crypto.randomInt(0, EMPLOYEE_CHARS.length)];
  return out;
}

function uniqueEmployeeId(employees) {
  let id;
  do { id = randomEmployeeId(); } while (employees && employees.some(e => e.id === id));
  return id;
}

// Permanent, per-employee folder tree under the employee's own ID prefix.
// Employees can only reach files inside their own prefix; the admin manages every folder.
const EMPLOYEE_FOLDERS = [
  { id: 'profile', label: 'Profile & identification' },
  { id: 'documents', label: 'Documents & contracts' },
  { id: 'role', label: 'Role & department' },
  { id: 'history', label: 'Professional history' },
  { id: 'access', label: 'Permissions & access' },
  { id: 'admin', label: 'Administrative records' },
];

const EMPLOYEE_FOLDER_IDS = new Set(EMPLOYEE_FOLDERS.map(folder => folder.id));
const EMPLOYEE_PREFIX = /^employees\/[A-Za-z0-9]{12}\/(profile|documents|role|history|access|admin)\/.*$/;

function employeeRoot(id) {
  return `employees/${id}/`;
}

function employeeFolderPath(id, folder) {
  if (!EMPLOYEE_FOLDER_IDS.has(folder)) throw new HttpError(400, 'Unknown employee folder');
  return `employees/${id}/${folder}/`;
}

function isOwnedEmployeePath(path, id) {
  return typeof path === 'string' && path.startsWith(`employees/${id}/`) && !path.includes('..') && !path.includes('\\');
}

const isUpdateId = value => typeof value === 'string' && UPDATE_CODE.test(value);

function safeId(value) {
  if (typeof value !== 'string' || !SAFE_ID.test(value)) throw new HttpError(400, 'Invalid update code');
  return value;
}

function safeSegment(value, label) {
  if (typeof value !== 'string' || !SAFE_SEGMENT.test(value)) {
    throw new HttpError(400, `${label} may only use letters, numbers, dots, dashes and underscores`);
  }
  return value;
}

function safeMediaName(value) {
  if (typeof value !== 'string' || !SAFE_FILE.test(value)) throw new HttpError(400, 'Invalid file name');
  return value;
}

const extensionOf = name => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

function mediaType(name) {
  return VIDEO_EXTENSIONS.includes('.' + extensionOf(name)) ? 'video' : 'image';
}

// Control characters are removed. Text is always shown as plain text, never as HTML.
function cleanText(value, label, max, { required = true } = {}) {
  const text = String(value == null ? '' : value).replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  if (required && !text) throw new HttpError(400, `${label} is required`);
  if (text.length > max) throw new HttpError(400, `${label} must be ${max} characters or fewer`);
  return text;
}

// Links are only accepted as https://. Anything else (javascript:, data:, http:) is refused.
function cleanUrl(value, label) {
  const text = String(value || '').trim();
  if (!text) return '';
  let url;
  try {
    url = new URL(text);
  } catch (err) {
    throw new HttpError(400, `${label} must be a full https:// address`);
  }
  if (url.protocol !== 'https:' || url.href.length > 500) throw new HttpError(400, `${label} must be an https:// address`);
  return url.href;
}

function cleanDay(value, label) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, `${label} must be YYYY-MM-DD`);
  return value;
}

function cleanStatus(value) {
  if (value !== 'released' && value !== 'in_development') throw new HttpError(400, 'Status must be released or in_development');
  return value;
}

// Brazilian Classificação Indicativa (or empty for unrated).
const AGE_RATINGS = new Set(['', 'L', '10', '12', '14', '16', '18']);
function cleanAgeRating(value) {
  const text = String(value == null ? '' : value).trim().toUpperCase();
  if (text === 'LIVRE') return 'L';
  if (!AGE_RATINGS.has(text)) throw new HttpError(400, 'Age rating must be L, 10, 12, 14, 16, 18 or empty');
  return text;
}

// Storage paths must stay inside the prefix the caller owns. Blocks "../" tricks.
const isOwnedPath = (path, prefix) =>
  typeof path === 'string' && path.startsWith(prefix) && !path.includes('..') && !path.includes('\\');

// ---------- Admin session ----------

const COOKIE = '__Host-mc_admin';

// Roles and what each may do. Permissions are checked on the server by assertCan; the names are never trusted from the client.
const ROLES = {
  admin: ['content.edit', 'games.edit', 'media.manage', 'soundtrack.manage', 'publish', 'users.manage', 'settings.manage', 'logs.view', 'tools.run', 'employees.manage', 'employees.view'],
  claude_code_guy: ['content.edit', 'games.edit', 'media.manage', 'soundtrack.manage', 'logs.view', 'employees.view'],
  gpt_astra_guy: ['content.edit', 'games.edit', 'media.manage', 'soundtrack.manage', 'logs.view', 'employees.view'],
};
// The password that selects each role. Interim: one shared password per role until an external auth provider is connected.
const ROLE_SECRETS = { admin: 'ADMIN_PASSWORD', claude_code_guy: 'CLAUDE_CODE_GUY_PASSWORD', gpt_astra_guy: 'GPT_ASTRA_GUY_PASSWORD' };

function envValue(name) {
  return (process.env[name] || '').trim();
}

// Storage keys pasted from a dashboard sometimes keep their quotes. One pair of surrounding quotes is removed.
function storageSecret(name) {
  return envValue(name).replace(/^(["'])(.*)\1$/, '$2').trim();
}

// Names of missing settings. Logged on the server only, never shown to visitors.
function configError() {
  const missing = ['ADMIN_PASSWORD', 'ADMIN_SESSION_SECRET'].filter(name => !envValue(name));
  return missing.length ? 'Missing on the server: ' + missing.join(', ') : null;
}

function sign(payload) {
  return crypto.createHmac('sha256', envValue('ADMIN_SESSION_SECRET')).update(payload).digest('hex');
}

// Cookie value: "<expiry in ms>.<signature>". The signature covers the expiry, so it cannot be extended.
// Session cookie: "<role>.<expiry in ms>.<signature>". The signature covers role and expiry, so neither can be changed.
function issueToken(role) {
  const expires = Date.now() + SESSION_MS;
  return `${role}.${expires}.${sign(`${role}|${expires}`)}`;
}

function sessionRole(value) {
  const [role, expires, signature] = String(value || '').split('.');
  if (!role || !Object.prototype.hasOwnProperty.call(ROLES, role) || !expires || !signature) return null;
  if (!/^\d+$/.test(expires) || Number(expires) < Date.now()) return null;
  const expected = Buffer.from(sign(`${role}|${expires}`));
  const given = Buffer.from(signature);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected) ? role : null;
}

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return '';
}

const auth = {
  user(req) {
    if (configError()) return null;
    const role = sessionRole(readCookie(req.headers.cookie, COOKIE));
    return role ? { role, permissions: ROLES[role] } : null;
  },
  isAdmin(req) {
    return Boolean(auth.user(req));
  },
};

// Every write goes through here. The role comes from the signed session, never from the request body.
function assertCan(req, permission) {
  const user = auth.user(req);
  if (!user) throw new HttpError(401, 'Log in first');
  if (!user.permissions.includes(permission)) throw new HttpError(403, 'Your role cannot do this');
}

// Returns the role whose password matches, or null. Each comparison is constant-time.
function checkPassword(password) {
  if (typeof password !== 'string') return null;
  const given = Buffer.from(password.trim());
  for (const role of Object.keys(ROLE_SECRETS)) {
    const expected = envValue(ROLE_SECRETS[role]);
    if (!expected) continue;
    const real = Buffer.from(expected);
    if (given.length === real.length && crypto.timingSafeEqual(given, real)) return role;
  }
  return null;
}

// Best-effort throttle per client. Each serverless instance keeps its own count.
const failures = new Map();

function clientKey(req) {
  // The client can send any X-Forwarded-For it likes, but the proxy appends the real address at the end.
  const chain = String(req.headers['x-forwarded-for'] || '').split(',').map(part => part.trim()).filter(Boolean);
  return chain[chain.length - 1] || String(req.headers['x-real-ip'] || '') || (req.socket && req.socket.remoteAddress) || 'unknown';
}

function tooManyAttempts(req) {
  const record = failures.get(clientKey(req));
  return Boolean(record) && Date.now() - record.first < FAILURE_WINDOW_MS && record.count >= MAX_FAILURES;
}

function recordFailure(req) {
  const key = clientKey(req);
  const now = Date.now();
  const record = failures.get(key);
  if (!record || now - record.first >= FAILURE_WINDOW_MS) {
    if (failures.size > 1000) failures.clear();
    failures.set(key, { count: 1, first: now });
  } else {
    record.count += 1;
  }
}

function setSessionCookie(res, role) {
  res.setHeader('Set-Cookie', `${COOKIE}=${issueToken(role)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`);
}

function assertAdmin(req) {
  if (!auth.isAdmin(req)) throw new HttpError(401, 'Log in first');
}

// ---------- Storage (DBByte, S3-compatible, signed with AWS SigV4) ----------

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

function encodeRfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

const encodePath = key => key.split('/').map(encodeRfc3986).join('/');
const requestPath = key => (key ? `/${STORE.bucket}/${encodePath(key)}` : `/${STORE.bucket}/`);

function canonicalQuery(params) {
  return Object.keys(params).sort().map(name => `${encodeRfc3986(name)}=${encodeRfc3986(String(params[name]))}`).join('&');
}

// AWS Signature Version 4, as a pure function, so it can be checked against AWS's published example.
function sigv4({ method, host, path, query = '', headers, payloadHash, accessKeyId, secret, amzDate }) {
  const lower = {};
  for (const name of Object.keys(headers)) lower[name.toLowerCase()] = headers[name];
  const names = Object.keys(lower).sort();
  const canonicalHeaders = names.map(name => `${name}:${String(lower[name]).trim()}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [method, path, query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${STORE.region}/${STORE.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac('AWS4' + secret, dateStamp), STORE.region), STORE.service), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  return { signature, signedHeaders, scope };
}

function credentials() {
  const accessKeyId = storageSecret('B2_KEY_ID') || storageSecret('DBBYTE_ACCESS_KEY_ID');
  const secret = storageSecret('B2_APPLICATION_KEY') || storageSecret('DBBYTE_SECRET_ACCESS_KEY');
  if (!accessKeyId || !secret) throw new Error('Missing B2_KEY_ID or B2_APPLICATION_KEY in Vercel');
  return { accessKeyId, secret };
}

const amzDateNow = () => new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');

async function s3Request(method, key, { query = {}, body = null, contentType, range } = {}) {
  const { accessKeyId, secret } = credentials();
  const amzDate = amzDateNow();
  const payloadHash = sha256(body == null ? '' : body);
  const headers = { host: STORE.endpoint, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  if (contentType) headers['content-type'] = contentType;
  if (range) headers.range = range;
  const qs = canonicalQuery(query);
  const path = requestPath(key);
  const { signature, signedHeaders, scope } = sigv4({ method, host: STORE.endpoint, path, query: qs, headers, payloadHash, accessKeyId, secret, amzDate });
  const sent = { ...headers };
  delete sent.host;
  sent.authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return fetch(`https://${STORE.endpoint}${path}${qs ? '?' + qs : ''}`, { method, headers: sent, body: body == null ? undefined : body });
}

// A link that works without credentials, for a limited time (downloads and direct browser uploads).
function presign(method, key, seconds) {
  const { accessKeyId, secret } = credentials();
  const amzDate = amzDateNow();
  const path = requestPath(key);
  const base = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${accessKeyId}/${amzDate.slice(0, 8)}/${STORE.region}/${STORE.service}/aws4_request`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(Math.min(seconds, WEEK_SECONDS)),
    'X-Amz-SignedHeaders': 'host',
  };
  const qs = canonicalQuery(base);
  const { signature } = sigv4({ method, host: STORE.endpoint, path, query: qs, headers: { host: STORE.endpoint }, payloadHash: 'UNSIGNED-PAYLOAD', accessKeyId, secret, amzDate });
  return `https://${STORE.endpoint}${path}?${qs}&X-Amz-Signature=${signature}`;
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm', json: 'application/json' };

function decodeXml(text) {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function xmlTag(xml, name) {
  const match = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return match ? decodeXml(match[1]) : null;
}

function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch (err) {
    return text;
  }
}

// Stored media can be a full link (older updates) or a plain path. Both become the path in the bucket.
function mediaPath(src) {
  const text = String(src || '');
  const marker = '/file/';
  const at = text.indexOf(marker);
  if (at === -1) return safeDecode(text);
  const rest = text.slice(at + marker.length);
  return safeDecode(rest.slice(rest.indexOf('/') + 1).split('?')[0]);
}

// Every storage operation the app uses. Tests can swap these out through module.exports.__storage.
const storage = {
  async uploadBytes(key, content, contentType = 'application/octet-stream') {
    const response = await s3Request('PUT', key, { body: content, contentType });
    if (!response.ok) throw new Error(`Storage upload failed (${response.status})`);
  },

  async readJson(key) {
    const response = await s3Request('GET', key);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Could not read ${key} (${response.status})`);
    return response.json();
  },

  async listFiles(prefix) {
    const files = [];
    let token = null;
    do {
      const query = { 'list-type': '2', prefix };
      if (token) query['continuation-token'] = token;
      const response = await s3Request('GET', '', { query });
      if (!response.ok) throw new Error(`Storage listing failed (${response.status})`);
      const xml = await response.text();
      for (const [, item] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const fileName = xmlTag(item, 'Key');
        const ext = fileName.split('.').pop().toLowerCase();
        files.push({
          fileName,
          contentLength: Number(xmlTag(item, 'Size') || 0),
          contentType: MIME[ext] || 'application/octet-stream',
          uploadTimestamp: Date.parse(xmlTag(item, 'LastModified') || '') || 0,
        });
      }
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlTag(xml, 'NextContinuationToken') : null;
    } while (token);
    return files;
  },

  async deleteFile(file) {
    const key = typeof file === 'string' ? file : file.fileName;
    const response = await s3Request('DELETE', key);
    if (!response.ok && response.status !== 404) throw new Error(`Storage delete failed (${response.status})`);
  },

  signedUrl(key) {
    return presign('GET', key, WEEK_SECONDS);
  },

  // Short-lived links: the browser uploads or plays directly, the bucket stays private.
  presignGet(key, seconds) {
    return presign('GET', key, seconds);
  },
  presignPut(key, seconds) {
    return presign('PUT', key, seconds);
  },

  // Asks the bucket for one object name. The answer says whether the endpoint, the key, the region and the bucket name work.
  async checkAccess(origin) {
    const config = {
      endpoint: STORE.endpoint, region: STORE.region, bucket: STORE.bucket,
      keyIdSet: Boolean(storageSecret('B2_KEY_ID') || storageSecret('DBBYTE_ACCESS_KEY_ID')),
      applicationKeySet: Boolean(storageSecret('B2_APPLICATION_KEY') || storageSecret('DBBYTE_SECRET_ACCESS_KEY')),
    };
    // Only the start of the key ID is shown, so it can be compared with the one in Backblaze.
    const keyId = storageSecret('B2_KEY_ID') || storageSecret('DBBYTE_ACCESS_KEY_ID');
    if (keyId) config.keyIdPreview = `${keyId.slice(0, 4)}… (${keyId.length} characters)`;
    const keyIdSource = storageSecret('B2_KEY_ID') ? 'B2_KEY_ID' : (storageSecret('DBBYTE_ACCESS_KEY_ID') ? 'DBBYTE_ACCESS_KEY_ID' : '');
    const secretSource = storageSecret('B2_APPLICATION_KEY') ? 'B2_APPLICATION_KEY' : (storageSecret('DBBYTE_SECRET_ACCESS_KEY') ? 'DBBYTE_SECRET_ACCESS_KEY' : '');
    config.keyIdSource = keyIdSource;
    config.applicationKeySource = secretSource;
    config.environment = process.env.VERCEL_ENV || 'local';
    const oldNames = ['DBBYTE_ACCESS_KEY_ID', 'DBBYTE_SECRET_ACCESS_KEY', 'DBBYTE_ENDPOINT', 'DBBYTE_BUCKET', 'DBBYTE_REGION'].filter(name => envValue(name));
    const hints = [];
    if (keyIdSource.startsWith('DBBYTE')) hints.push(`The key ID comes from the old variable ${keyIdSource}, because B2_KEY_ID is empty in the ${config.environment} environment. Set B2_KEY_ID there.`);
    else if (oldNames.length) hints.push(`Old variables are still set and ignored: ${oldNames.join(', ')}. You can delete them.`);
    if (keyIdSource && secretSource && keyIdSource.startsWith('B2') !== secretSource.startsWith('B2')) hints.push('The key ID and the application key come from different sets of variables.');
    if (keyId && keyId.length <= 14) hints.push('This key ID is short. It looks like the account (master) ID, which the S3 API does not accept.');
    if (envValue('B2_KEY_ID') && envValue('B2_KEY_ID') !== keyId) hints.push('Quotes around B2_KEY_ID were removed.');
    if (envValue('B2_APPLICATION_KEY') && envValue('B2_APPLICATION_KEY') !== storageSecret('B2_APPLICATION_KEY')) hints.push('Quotes around B2_APPLICATION_KEY were removed.');
    const configuredRegion = envValue('B2_REGION');
    if (configuredRegion && regionFromEndpoint(STORE.endpoint) && configuredRegion !== regionFromEndpoint(STORE.endpoint)) {
      config.note = `B2_REGION is "${configuredRegion}" but the endpoint is in "${STORE.region}". The endpoint was used.`;
    }
    if (!config.keyIdSet || !config.applicationKeySet) {
      return { ok: false, config, problem: 'missing-credentials', message: 'B2_KEY_ID or B2_APPLICATION_KEY is missing in Vercel.' };
    }
    let response;
    try {
      response = await s3Request('GET', '', { query: { 'list-type': '2', 'max-keys': '1' } });
    } catch (err) {
      return { ok: false, config, problem: 'network', message: `The server could not reach ${STORE.endpoint}. Check B2_ENDPOINT.` };
    }
    const text = await response.text();
    if (response.ok) return { ok: true, config, cors: await corsCheck(origin), message: 'Connected to the bucket.' };
    const code = (/<Code>([^<]+)<\/Code>/.exec(text) || [])[1] || String(response.status);
    if (hints.length) config.note = [config.note, ...hints].filter(Boolean).join(' ');
    return { ok: false, config, problem: code, message: STORAGE_MESSAGES[code] || `Backblaze answered ${response.status} (${code}).` };
  },

  // Size and type as stored, or null when nothing is there.
  async headObject(key) {
    const response = await s3Request('HEAD', key);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Storage check failed (${response.status})`);
    return { contentLength: Number(response.headers.get('content-length') || 0), contentType: response.headers.get('content-type') || '' };
  },

  async readRange(key, bytes) {
    const response = await s3Request('GET', key, { range: `bytes=0-${bytes - 1}` });
    if (!response.ok && response.status !== 206) throw new Error(`Storage read failed (${response.status})`);
    return Buffer.from(await response.arrayBuffer());
  },

  presignUpload(key) {
    return presign('PUT', key, HOUR_SECONDS);
  },

  mediaPath,
};

// ---------- Soundtrack audio only: DBByte REST API (api.dbbyte.com) ----------
// JSON, images and general media stay on Backblaze above. Track audio files go here.
// Env: DBBYTE_API_KEY (Bearer), DBBYTE_BUCKET (slug). See https://dbbyte.com/api-reference#buckets
const DBBYTE_API = 'https://api.dbbyte.com';
const DBBYTE_MESSAGES = {
  401: 'The DBByte API key was not accepted. Copy DBBYTE_API_KEY again from the dashboard.',
  403: 'This DBByte key cannot use the bucket. Scope the key to this bucket with read, write and delete.',
  404: 'DBByte bucket not found. DBBYTE_BUCKET must be the bucket slug.',
  413: 'File exceeds the 100 MB DBByte upload limit.',
  502: 'DBByte storage error. Try again in a moment.',
};
function dbbyteBucket() {
  return String(envValue('DBBYTE_BUCKET') || '').replace(/^["']|["']$/g, '').trim() || 'monocross-studios';
}
function dbbyteKey() {
  return String(envValue('DBBYTE_API_KEY') || '').replace(/^["']|["']$/g, '').trim();
}
function dbbyteCall(method, path, { query, headers = {}, body } = {}) {
  const key = dbbyteKey();
  if (!key) throw new HttpError(503, 'Soundtrack storage is not configured: set DBBYTE_API_KEY in Vercel');
  const url = new URL(DBBYTE_API + path);
  Object.entries(query || {}).forEach(([name, value]) => {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(name, String(value));
  });
  return fetch(url, { method, headers: { Authorization: `Bearer ${key}`, ...headers }, body });
}
const dbbyteObjectPath = (action, name) =>
  `/storage/${encodeURIComponent(dbbyteBucket())}/${action}/${String(name).split('/').map(encodeURIComponent).join('/')}`;

const audioStorage = {
  async uploadBytes(name, content, contentType = 'application/octet-stream') {
    const form = new FormData();
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
    form.append('file', new Blob([bytes], { type: contentType }), name.split('/').pop() || 'audio.bin');
    // DBByte stores by file name; we also pass a stable key-like name in the form field filename.
    // Overwrite so replace-track works.
    const response = await dbbyteCall('POST', `/storage/${encodeURIComponent(dbbyteBucket())}/upload`, {
      query: { overwrite: 'true' },
      body: form,
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`DBByte upload failed (${response.status}) ${errText.slice(0, 200)}`);
    }
    // Prefer the name we intended; DBByte may prefix. Store our logical key in metadata via naming convention:
    // we upload with the full path as the file "name" when possible by using a single-segment safe name.
    return response.json().catch(() => ({}));
  },

  // Upload with explicit object name (path with slashes) by putting the path in the file field name.
  async uploadNamed(name, content, contentType = 'application/octet-stream') {
    const form = new FormData();
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
    // Use the full logical key as the filename so list/download can address it.
    form.append('file', new Blob([bytes], { type: contentType }), name);
    const response = await dbbyteCall('POST', `/storage/${encodeURIComponent(dbbyteBucket())}/upload`, {
      query: { overwrite: 'true' },
      body: form,
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`DBByte upload failed (${response.status}) ${errText.slice(0, 200)}`);
    }
    return response.json().catch(() => ({}));
  },

  async deleteFile(name) {
    const key = typeof name === 'string' ? name : name.fileName;
    const response = await dbbyteCall('DELETE', dbbyteObjectPath('delete', key), { query: { version: 'all' } });
    if (!response.ok && response.status !== 404) throw new Error(`DBByte delete failed (${response.status})`);
  },

  async headObject(name) {
    // List with exact prefix/name heuristic
    const response = await dbbyteCall('GET', `/storage/${encodeURIComponent(dbbyteBucket())}/list`, {
      query: { prefix: name, limit: 20 },
    });
    if (!response.ok) return null;
    const page = await response.json();
    const hit = (page.files || []).find(f => (f.name || f.key) === name || (f.name || f.key).endsWith('/' + name.split('/').pop()));
    if (!hit) return null;
    return { contentLength: Number(hit.size) || 0, contentType: hit.mimeType || '' };
  },

  async signedUrl(name, seconds = 3600) {
    const response = await dbbyteCall('POST', dbbyteObjectPath('sign', name), {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expiresIn: Math.min(Math.max(Number(seconds) || 3600, 60), 604800) }),
    });
    if (!response.ok) throw new Error(`DBByte sign failed (${response.status})`);
    const data = await response.json();
    return data.url;
  },

  async checkAccess() {
    const key = dbbyteKey();
    const config = {
      provider: 'dbbyte',
      endpoint: 'api.dbbyte.com',
      bucket: dbbyteBucket(),
      keySet: Boolean(key),
      keyPreview: key ? key.slice(0, 6) + '…' : '',
    };
    if (!key) {
      return { ok: false, config, problem: 'missing-credentials', message: 'DBBYTE_API_KEY is missing. Required only for soundtrack audio uploads.' };
    }
    try {
      const response = await dbbyteCall('GET', `/storage/${encodeURIComponent(dbbyteBucket())}/list`, { query: { limit: 1 } });
      if (response.ok) return { ok: true, config, message: 'Connected to DBByte soundtrack bucket.' };
      return { ok: false, config, problem: String(response.status), message: DBBYTE_MESSAGES[response.status] || `DBByte answered ${response.status}.` };
    } catch (err) {
      return { ok: false, config, problem: 'network', message: 'Could not reach api.dbbyte.com.' };
    }
  },
};

// True when a soundtrack key is audio stored on DBByte (not artwork on Backblaze).
function isAudioTrackKey(key) {
  return /\/tracks\//.test(String(key || '')) || /\.(mp3|ogg|opus|aac|wav|flac|m4a)$/i.test(String(key || ''));
}

// ---------- Upload planner: where a file may go, what it may be, how large it may be ----------

const IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const VIDEOS = { mp4: 'video/mp4', webm: 'video/webm' };
const PURPOSES = {
  update: { types: { ...IMAGES, ...VIDEOS }, maxBytes: 50 * MB },
  banner: { types: { ...IMAGES, ...VIDEOS }, maxBytes: 50 * MB },
  ad: { types: IMAGES, maxBytes: 10 * MB },
};

function plan(purpose = 'update', params = {}) {
  const rule = PURPOSES[purpose];
  if (!rule) throw new HttpError(400, 'Unknown upload purpose');
  const name = safeMediaName(params.name);
  const type = rule.types[extensionOf(name)];
  if (!type) throw new HttpError(415, 'This file type is not allowed for this upload');
  let key;
  if (purpose === 'update') {
    const game = requireGameId(params.game);
    safeSegment(params.version, 'Version');
    if (!isUpdateId(params.updateId)) throw new HttpError(400, 'Update code is missing or invalid');
    key = `updates/${game}/${params.version}/${params.updateId}/${name}`;
  } else if (purpose === 'banner') {
    key = `games/${requireGameId(params.game)}/media-${Date.now()}-${randomDigits(4)}.${extensionOf(name)}`;
  } else {
    key = `ads/${randomDigits(12)}-${name}`;
  }
  return { key, type, maxBytes: rule.maxBytes };
}

// ---------- The devlog: games, updates, ads and activity in one file in the bucket ----------

function seedId(slug) {
  const hash = crypto.createHash('sha256').update('game:' + slug).digest();
  return String(hash.readBigUInt64BE(0) % 1000000000000n).padStart(12, '0');
}

const EMPTY_PLATFORM = { available: false, url: '', version: '' };

// Updates saved before update codes existed: their version is the key, and their files sit in updates/<slug>/<version>/.
function normalizeUpdate(update, slug) {
  return { ...update, id: update.id || update.version, folder: update.folder || `updates/${slug}/${update.version}` };
}

function normalizeGame(saved) {
  const platforms = saved.platforms || {};
  const legacyMedia = saved.banner ? [{ ...saved.banner, alt: saved.name + ' banner' }] : [];
  return {
    id: saved.id,
    slug: saved.slug,
    name: saved.name,
    description: saved.description || '',
    status: saved.status === 'in_development' ? 'in_development' : 'released',
    platforms: {
      windows: { ...EMPTY_PLATFORM, ...(platforms.windows || {}) },
      android: { ...EMPTY_PLATFORM, ...(platforms.android || {}) },
      web: { ...EMPTY_PLATFORM, ...(platforms.web || {}) },
    },
    ageRating: typeof saved.ageRating === 'string' ? saved.ageRating : '',
    banner: saved.banner || null,
    media: (Array.isArray(saved.media) ? saved.media : legacyMedia).slice(0, 20),
    release: saved.release && typeof saved.release === 'object' ? saved.release : { type: 'tba' },
    updates: (saved.updates || []).map(update => normalizeUpdate(update, saved.slug)),
    editions: Array.isArray(saved.editions) ? saved.editions : [],
    archived: saved.archived === true,
    archiveNote: typeof saved.archiveNote === 'string' ? saved.archiveNote.slice(0, 200) : '',
    soundtrack: saved.soundtrack && typeof saved.soundtrack === 'object' ? saved.soundtrack : { folders: [], tracks: [] },
    // Launcher fields always have the full shape, even when older saved data is missing some of them.
    launcher: { supported: false, platforms: [], minimumRequirements: '', installSizeMb: null, downloadSizeMb: null, manifestUrl: '', ...(saved.launcher && typeof saved.launcher === 'object' ? saved.launcher : {}) },
  };
}

async function loadDevlog() {
  let stored = await storage.readJson(FILE);
  if (!stored) {
    stored = await storage.readJson(LEGACY_FILE);
    if (stored) legacyPending = true;
  }
  stored = stored || {};
  const games = (Array.isArray(stored.games) ? stored.games : []).map(game => normalizeGame({ ...game, id: game.id || seedId(game.slug) }));
  // Built-in games are added only once. After that, a game deleted in the admin stays deleted.
  if (!stored.seeded) {
    for (const seed of SEED_GAMES) {
      if (games.some(game => game.slug === seed.slug)) continue;
      games.push(normalizeGame({ id: seedId(seed.slug), slug: seed.slug, name: seed.name, description: seed.description, status: seed.status, banner: null, updates: [] }));
    }
  }
  return {
    seeded: true,
    games,
    ads: Array.isArray(stored.ads) ? stored.ads : [],
    popups: popupsOrDefault(stored.popups),
    team: teamOrDefault(stored.team),
    site: siteOrDefault(stored.site),
    employees: employeesOrDefault(stored.employees),
    activity: Array.isArray(stored.activity) ? stored.activity : [],
  };
}

async function saveDevlog(data) {
  const out = { seeded: true, games: data.games, ads: data.ads || [], popups: data.popups || DEFAULT_POPUPS, team: data.team || DEFAULT_TEAM, site: data.site || DEFAULT_SITE, employees: data.employees || [], activity: data.activity || [] };
  await storage.uploadBytes(FILE, JSON.stringify(out, null, 2), 'application/json');
  if (legacyPending) {
    legacyPending = false;
    await storage.deleteFile(LEGACY_FILE).catch(err => console.error('Could not remove the old devlog file', err));
  }
}

function logActivity(data, action, detail) {
  data.activity = [{ at: new Date().toISOString(), action, detail }, ...(data.activity || [])].slice(0, ACTIVITY_LIMIT);
}

// ---------- Request helpers ----------

function methodNotAllowed(res, allowed) {
  res.setHeader('Allow', allowed);
  return res.status(405).end();
}

// Reads the body once. Upload requests keep the raw bytes; everything else is parsed as JSON.
async function readBody(req, limit) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > limit) throw new HttpError(413, 'The request is too large');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'The request is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(buffer) {
  if (!buffer.length) return {};
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch (err) {
    throw new HttpError(400, 'The request body is not valid JSON');
  }
}

const cleanDate = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, 'Date must be YYYY-MM-DD');
  return value;
};

function cleanParagraphs(body) {
  const paragraphs = String(body || '').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  if (!paragraphs.length) throw new HttpError(400, 'Write at least one paragraph');
  if (paragraphs.join('\n\n').length > 20000) throw new HttpError(400, 'The text is too long');
  return paragraphs;
}

const NEWEST_FIRST = (a, b) => b.date.localeCompare(a.date) || b.version.localeCompare(a.version, undefined, { numeric: true });

// ---------- Routes ----------

async function sessionRoute({ req, res, method, body }) {
  if (method === 'GET') {
    if (configError()) return res.status(503).json({ error: 'The admin panel is not configured yet.' });
    const user = auth.user(req);
    return res.status(200).json({ admin: Boolean(user), role: user ? user.role : null, permissions: user ? user.permissions : [] });
  }
  if (method === 'POST') {
    if (configError()) return res.status(503).json({ error: 'The admin panel is not configured yet.' });
    if (tooManyAttempts(req)) return res.status(429).json({ error: 'Too many attempts. Please wait 15 minutes and try again.' });
    const role = checkPassword(body.password);
    if (!role) {
      recordFailure(req);
      return res.status(401).json({ error: 'Incorrect password. Please try again.' });
    }
    failures.delete(clientKey(req));
    setSessionCookie(res, role);
    return res.status(200).json({ admin: true, role, permissions: ROLES[role] });
  }
  if (method === 'DELETE') {
    clearSessionCookie(res);
    return res.status(200).json({ admin: false });
  }
  return methodNotAllowed(res, 'GET, POST, DELETE');
}

// Public: games, updates, banners and active ads. Only enabled ads inside their dates are sent.
async function devlogRoute({ res, method }) {
  if (method !== 'GET') return methodNotAllowed(res, 'GET');
  const data = await loadDevlog();
  const today = new Date().toISOString().slice(0, 10);
  const games = await Promise.all(data.games.map(async game => ({
    soundtrack: publicSoundtrack(game),
    id: game.id,
    slug: game.slug,
    name: game.name,
    description: game.description,
    status: game.status,
    platforms: game.platforms,
    ageRating: game.ageRating || '',
    banner: game.banner ? { type: game.banner.type, src: storage.signedUrl(game.banner.path) } : null,
    media: await Promise.all((game.media || (game.banner ? [game.banner] : [])).map(async item => ({ ...item, alt: item.alt || game.name + ' artwork', posterPath: item.poster || '', poster: item.poster ? storage.signedUrl(item.poster) : '', src: storage.signedUrl(item.path) }))),
    archived: game.archived === true,
    archiveNote: game.archiveNote || '',
    release: game.release || { type: 'tba' },
    editions: game.editions || [],
    // The launch command belongs in the launcher manifest, so it is never part of the public data.
    launcher: game.launcher ? { ...game.launcher, launchCommand: undefined } : null,
    updates: await Promise.all(game.updates.map(async update => ({
      ...update,
      media: await Promise.all((update.media || []).map(async item => ({ ...item, src: storage.signedUrl(storage.mediaPath(item.src)) }))),
    }))),
  })));
  const ads = data.ads
    .filter(ad => ad.enabled && (!ad.starts || ad.starts <= today) && (!ad.ends || ad.ends >= today))
    .map(ad => {
      const base = { id: ad.id, kind: ad.kind, title: ad.title, link: ad.link, image: { type: 'image', src: storage.signedUrl(ad.image.path) } };
      return ad.kind === 'popup' ? { ...base, delaySeconds: ad.delaySeconds, frequency: ad.frequency } : { ...base, placement: ad.placement };
    });
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=30, stale-while-revalidate=300');
  return res.status(200).json({ games, ads, popups: data.popups, team: data.team, site: data.site });
}

// Admin: every file under updates/, with the update it belongs to.
async function mediaRoute({ req, res, method }) {
  if (method !== 'GET') return methodNotAllowed(res, 'GET');
  assertAdmin(req);
  const [files, data] = await Promise.all([storage.listFiles('updates/'), loadDevlog()]);
  const usedBy = new Map();
  for (const game of data.games) {
    for (const update of game.updates) {
      for (const path of new Set((update.media || []).map(item => storage.mediaPath(item.src)))) {
        usedBy.set(path, (usedBy.get(path) || 0) + 1);
      }
    }
  }
  const out = [];
  for (const file of files) {
    const parts = file.fileName.split('/');
    if (parts.length !== 5 && parts.length !== 4) continue;
    out.push({
      name: parts[parts.length - 1],
      path: file.fileName,
      game: parts[1],
      version: parts[2],
      code: parts.length === 5 ? parts[3] : null,
      size: file.contentLength,
      type: file.contentType,
      uploadedAt: file.uploadTimestamp,
      url: storage.signedUrl(file.fileName),
      usedBy: usedBy.get(file.fileName) || 0,
    });
  }
  return res.status(200).json({ files: out });
}

async function activityRoute({ req, res, method }) {
  if (method !== 'GET') return methodNotAllowed(res, 'GET');
  assertAdmin(req);
  const data = await loadDevlog();
  return res.status(200).json({ activity: data.activity });
}

// ----- Games -----

const slugify = name => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'game';

function uniqueSlug(games, name) {
  const base = slugify(name);
  let slug = base;
  for (let n = 2; games.some(g => g.slug === slug); n += 1) slug = `${base}-${n}`;
  return slug;
}

function cleanPlatform(value, label) {
  const source = value || {};
  return {
    available: Boolean(source.available),
    url: cleanUrl(source.url, `${label} link`),
    version: cleanText(source.version, `${label} version`, 20, { required: false }),
  };
}

const BANNER_KINDS = { png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', mp4: 'video', webm: 'video' };

function cleanBanner(value, gameId) {
  if (value === null) return null;
  if (!value || typeof value !== 'object') throw new HttpError(400, 'Banner is invalid');
  if (!isOwnedPath(value.path, `games/${gameId}/`)) throw new HttpError(400, 'Banner must be uploaded for this game');
  const kind = BANNER_KINDS[extensionOf(value.path)];
  if (!kind) throw new HttpError(415, 'Banner must be a PNG, JPG, WEBP, GIF, MP4 or WEBM file');
  return { path: value.path, type: kind };
}

function cleanGameMedia(value, gameId) {
  if (!Array.isArray(value) || value.length > 20) throw new HttpError(400, 'Media must be a list of up to 20 items');
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || !isOwnedPath(item.path, `games/${gameId}/`)) throw new HttpError(400, 'Every media item must be uploaded for this game');
    const type = BANNER_KINDS[extensionOf(item.path)];
    if (!type || (item.type && item.type !== type)) throw new HttpError(415, 'Media must be a PNG, JPG, WEBP, GIF, MP4 or WEBM file');
    const out = { path: item.path, type, alt: cleanText(item.alt, 'Alt text', 180, { required: false }) };
    if (item.poster) {
      if (!isOwnedPath(item.poster, `games/${gameId}/`) || !['png','jpg','jpeg','webp','gif'].includes(extensionOf(item.poster))) throw new HttpError(400, 'Video poster must be an uploaded image for this game');
      out.poster = item.poster;
    }
    return out;
  });
}

function cleanRelease(value) {
  if (!value || typeof value !== 'object') throw new HttpError(400, 'Release details are invalid');
  const type = value.type || 'tba';
  if (!['confirmed', 'estimated', 'tba', 'custom'].includes(type)) throw new HttpError(400, 'Release type must be confirmed, estimated, tba or custom');
  if (type === 'tba') return { type: 'tba' };
  if (type === 'custom') return { type, label: cleanText(value.label, 'Release label', 80) };
  const validDate = input => {
    if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return false;
    const parsed = new Date(input + 'T00:00:00Z');
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === input;
  };
  if (type === 'confirmed') {
    if (!validDate(value.date)) throw new HttpError(400, 'Confirmed releases need a valid exact date');
    return { type, date: value.date };
  }
  if (value.date) {
    if (!validDate(value.date)) throw new HttpError(400, 'Estimated release date must be a valid exact date');
    return { type, date: value.date };
  }
  if (value.start || value.end) {
    if (!validDate(value.start) || !validDate(value.end) || value.end < value.start) throw new HttpError(400, 'Release window needs valid start and end dates');
    return { type, start: value.start, end: value.end };
  }
  const year = Number(value.year);
  if (!Number.isInteger(year) || year < 2020 || year > 2100) throw new HttpError(400, 'Estimated releases need a year between 2020 and 2100');
  if (value.quarter != null && value.quarter !== '') {
    const quarter = Number(value.quarter);
    if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4) throw new HttpError(400, 'Quarter must be between 1 and 4');
    return { type, quarter, year };
  }
  return { type, year };
}

async function gamesRoute({ req, res, method, query, body }) {
  assertCan(req, 'games.edit');
  if (method === 'POST') {
    const data = await loadDevlog();
    const name = cleanText(body.name, 'Name', 80);
    let id = randomDigits(12);
    while (data.games.some(g => g.id === id)) id = randomDigits(12);
    const game = {
      id,
      slug: uniqueSlug(data.games, name),
      name,
      description: cleanText(body.description, 'Description', 300, { required: false }),
      status: cleanStatus(body.status || 'released'),
      platforms: {
        windows: cleanPlatform(body.platforms && body.platforms.windows, 'Windows'),
        android: cleanPlatform(body.platforms && body.platforms.android, 'Android'),
        web: cleanPlatform(body.platforms && body.platforms.web, 'Web'),
      },
      ageRating: cleanAgeRating(body.ageRating),
      banner: null,
      media: [],
      release: body.release !== undefined ? cleanRelease(body.release) : { type: 'tba' },
      editions: cleanEditions(body.editions),
      launcher: cleanLauncher(body.launcher),
      updates: [],
    };
    data.games.push(game);
    logActivity(data, 'game.created', `${game.name} (${game.id})`);
    await saveDevlog(data);
    return res.status(201).json(game);
  }
  if (method === 'PATCH') {
    const id = requireGameId(query.id);
    const data = await loadDevlog();
    const game = data.games.find(g => g.id === id);
    if (!game) throw new HttpError(404, 'Game not found');
    const obsoleteMedia = new Set();
    if (body.name !== undefined) game.name = cleanText(body.name, 'Name', 80);
    if (body.description !== undefined) game.description = cleanText(body.description, 'Description', 300, { required: false });
    if (body.status !== undefined) game.status = cleanStatus(body.status);
    if (body.ageRating !== undefined) game.ageRating = cleanAgeRating(body.ageRating);
    if (body.release !== undefined) game.release = cleanRelease(body.release);
    if (body.editions !== undefined) game.editions = cleanEditions(body.editions);
    if (body.launcher !== undefined) game.launcher = cleanLauncher(body.launcher);
    if (body.platforms !== undefined) {
      game.platforms = {
        windows: cleanPlatform(body.platforms.windows, 'Windows'),
        android: cleanPlatform(body.platforms.android, 'Android'),
        web: cleanPlatform(body.platforms.web, 'Web'),
      };
    }
    if (body.media !== undefined) {
      const previous = [...new Set([...(game.media || []).flatMap(item => [item.path, item.poster].filter(Boolean)), game.banner && game.banner.path].filter(Boolean))];
      game.media = cleanGameMedia(body.media, id);
      const primary = game.media[0] || null;
      game.banner = primary ? { path: primary.path, type: primary.type } : null;
      const retained = new Set(game.media.flatMap(item => [item.path, item.poster].filter(Boolean)));
      for (const path of previous) if (!retained.has(path)) obsoleteMedia.add(path);
    }
    if (body.banner !== undefined && body.media === undefined) {
      const previous = [...new Set([...(game.media || []).flatMap(item => [item.path, item.poster].filter(Boolean)), game.banner && game.banner.path].filter(Boolean))];
      game.banner = cleanBanner(body.banner, id);
      game.media = game.banner ? [{ ...game.banner, alt: game.name + ' banner' }] : [];
      const retained = new Set(game.media.map(item => item.path));
      for (const path of previous) if (!retained.has(path)) obsoleteMedia.add(path);
    }
    logActivity(data, 'game.updated', `${game.name} (${game.id})`);
    await saveDevlog(data);
    for (const path of obsoleteMedia) await storage.deleteFile(path);
    return res.status(200).json(game);
  }
  if (method === 'DELETE') {
    const id = requireGameId(query.id);
    const data = await loadDevlog();
    const game = data.games.find(g => g.id === id);
    if (!game) throw new HttpError(404, 'Game not found');
    data.games = data.games.filter(g => g.id !== id);
    logActivity(data, 'game.deleted', `${game.name} (${game.id}) with ${game.updates.length} update(s)`);
    await saveDevlog(data);
    let removed = 0;
    for (const prefix of [`games/${id}/`, ...game.updates.map(update => `${update.folder}/`)]) {
      for (const file of await storage.listFiles(prefix)) {
        await storage.deleteFile(file);
        removed += 1;
      }
    }
    return res.status(200).json({ deleted: removed });
  }
  return methodNotAllowed(res, 'POST, PATCH, DELETE');
}

// ----- Ads and popups -----

const PLACEMENTS = ['top', 'games'];
const FREQUENCIES = ['session', 'day'];
const AD_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif'];

function cleanAdImage(value) {
  if (!value || !isOwnedPath(value.path, 'ads/') || !AD_IMAGE_EXTENSIONS.includes(extensionOf(value.path))) {
    throw new HttpError(400, 'Ads need an image (PNG, JPG, WEBP or GIF) uploaded from the admin');
  }
  return { path: value.path, type: 'image' };
}

// An image file belongs to one ad only. Sharing it would let deleting one ad delete another's file.
function assertImageFree(ads, ad) {
  if (ads.some(other => other.id !== ad.id && other.image.path === ad.image.path)) {
    throw new HttpError(409, 'That image is already used by another ad');
  }
}

// Ads are images with a link, or popups with an image. There is no HTML input, so nothing can inject scripts.
function cleanAd(body, current) {
  const pick = (key, fallback) => (body[key] !== undefined ? body[key] : (current ? current[key] : fallback));
  const kind = body.kind !== undefined ? body.kind : (current && current.kind);
  if (kind !== 'banner' && kind !== 'popup') throw new HttpError(400, 'Kind must be banner or popup');
  const ad = {
    kind,
    title: cleanText(pick('title'), 'Title', 120),
    link: cleanUrl(pick('link', ''), 'Link'),
    image: cleanAdImage(pick('image')),
    starts: cleanDay(pick('starts', null), 'Start date'),
    ends: cleanDay(pick('ends', null), 'End date'),
    enabled: body.enabled !== undefined ? Boolean(body.enabled) : (current ? current.enabled : true),
  };
  if (ad.starts && ad.ends && ad.ends < ad.starts) throw new HttpError(400, 'End date is before the start date');
  if (kind === 'banner') {
    const placement = pick('placement', 'games');
    if (!PLACEMENTS.includes(placement)) throw new HttpError(400, 'Placement must be top or games');
    ad.placement = placement;
  } else {
    const delay = Number(pick('delaySeconds', 3));
    if (!Number.isInteger(delay) || delay < 0 || delay > 120) throw new HttpError(400, 'Delay must be between 0 and 120 seconds');
    const frequency = pick('frequency', 'session');
    if (!FREQUENCIES.includes(frequency)) throw new HttpError(400, 'Frequency must be session or day');
    ad.delaySeconds = delay;
    ad.frequency = frequency;
  }
  return ad;
}

async function adsRoute({ req, res, method, query, body }) {
  assertAdmin(req);
  if (method === 'GET') {
    const data = await loadDevlog();
    return res.status(200).json({ ads: data.ads.map(ad => ({ ...ad, image: { ...ad.image, src: storage.signedUrl(ad.image.path) } })) });
  }
  if (method === 'POST') {
    const data = await loadDevlog();
    let id = randomDigits(12);
    while (data.ads.some(ad => ad.id === id)) id = randomDigits(12);
    const ad = { id, ...cleanAd(body) };
    assertImageFree(data.ads, ad);
    data.ads.push(ad);
    logActivity(data, 'ad.created', `${ad.kind}: ${ad.title} (${ad.id})`);
    await saveDevlog(data);
    return res.status(201).json(ad);
  }
  if (method === 'PATCH') {
    const id = query.id;
    const data = await loadDevlog();
    const index = data.ads.findIndex(ad => ad.id === id);
    if (index === -1) throw new HttpError(404, 'Ad not found');
    const current = data.ads[index];
    const next = { id, ...cleanAd({ ...body, kind: current.kind }, current) };
    assertImageFree(data.ads, next);
    data.ads[index] = next;
    logActivity(data, 'ad.updated', `${next.kind}: ${next.title} (${next.id})`);
    await saveDevlog(data);
    // Remove the old image only after the ad points at the new one, so a failed save never leaves a broken ad.
    if (next.image.path !== current.image.path) await storage.deleteFile(current.image.path);
    return res.status(200).json(next);
  }
  if (method === 'DELETE') {
    const data = await loadDevlog();
    const ad = data.ads.find(item => item.id === query.id);
    if (!ad) throw new HttpError(404, 'Ad not found');
    data.ads = data.ads.filter(item => item.id !== ad.id);
    logActivity(data, 'ad.deleted', `${ad.kind}: ${ad.title} (${ad.id})`);
    await saveDevlog(data);
    await storage.deleteFile(ad.image.path);
    return res.status(200).json({ deleted: true });
  }
  return methodNotAllowed(res, 'GET, POST, PATCH, DELETE');
}

// ----- Updates (a version can hold many updates; each has its own 12-character code) -----

async function createUpdate(res, body) {
  const { game, version, id, title, date, media } = body;
  if (!isGameId(game)) throw new HttpError(400, 'Unknown game');
  safeSegment(version, 'Version');
  if (!isUpdateId(id)) throw new HttpError(400, 'Update code is missing or invalid');
  const cleanTitle = cleanText(title, 'Title', 120);
  const cleanDay = cleanDate(date);
  const paragraphs = cleanParagraphs(body.body);
  const files = Array.isArray(media) ? media : [];
  if (files.length > 30) throw new HttpError(400, 'Up to 30 files per update');
  const folder = `updates/${game}/${version}/${id}`;
  const items = files.map(file => {
    const name = safeMediaName(file && file.name);
    return { type: mediaType(name), src: `${folder}/${name}`, alt: cleanTitle };
  });
  const data = await loadDevlog();
  const entry = data.games.find(g => g.id === game);
  if (!entry) throw new HttpError(404, 'Game not found');
  if (entry.updates.some(u => u.id === id)) throw new HttpError(409, 'That update code is already used');
  const update = { id, version, folder, date: cleanDay, title: cleanTitle, paragraphs, media: items };
  entry.updates.push(update);
  entry.updates.sort(NEWEST_FIRST);
  logActivity(data, 'update.published', `${entry.name} ${version} (${id}): ${cleanTitle}`);
  await saveDevlog(data);
  return res.status(201).json(update);
}

async function editUpdate(res, query, changes) {
  if (!isGameId(query.game)) throw new HttpError(400, 'Unknown game');
  safeId(query.id);
  const data = await loadDevlog();
  const entry = data.games.find(g => g.id === query.game);
  if (!entry) throw new HttpError(404, 'Game not found');
  const update = entry.updates.find(u => u.id === query.id);
  if (!update) throw new HttpError(404, 'Update not found');
  if (changes.version !== undefined) update.version = safeSegment(changes.version, 'Version');
  if (changes.title !== undefined) update.title = cleanText(changes.title, 'Title', 120);
  if (changes.date !== undefined) update.date = cleanDate(changes.date);
  if (changes.body !== undefined) update.paragraphs = cleanParagraphs(changes.body);
  entry.updates.sort(NEWEST_FIRST);
  logActivity(data, 'update.edited', `${entry.name} ${update.version} (${update.id})`);
  await saveDevlog(data);
  return res.status(200).json(update);
}

async function deleteUpdate(res, query) {
  if (!isGameId(query.game)) throw new HttpError(400, 'Unknown game');
  safeId(query.id);
  const data = await loadDevlog();
  const entry = data.games.find(g => g.id === query.game);
  if (!entry) throw new HttpError(404, 'Game not found');
  const update = entry.updates.find(u => u.id === query.id);
  if (!update) throw new HttpError(404, 'Update not found');
  entry.updates = entry.updates.filter(u => u.id !== query.id);
  logActivity(data, 'update.deleted', `${entry.name} ${update.version} (${update.id})`);
  await saveDevlog(data);
  const files = await storage.listFiles(`${update.folder}/`);
  for (const file of files) await storage.deleteFile(file);
  return res.status(200).json({ deleted: files.length });
}

async function updatesRoute({ req, res, method, query, body }) {
  assertAdmin(req);
  if (method === 'POST') return createUpdate(res, body);
  if (method === 'PATCH') return editUpdate(res, query, body);
  if (method === 'DELETE') return deleteUpdate(res, query);
  return methodNotAllowed(res, 'POST, PATCH, DELETE');
}

// ----- Uploads -----

async function uploadUrlRoute({ req, res, method, body }) {
  if (method !== 'POST') return methodNotAllowed(res, 'POST');
  assertAdmin(req);
  const { key, type, maxBytes } = plan(body.purpose || 'update', body);
  return res.status(200).json({ uploadUrl: storage.presignUpload(key), method: 'PUT', fileName: key, contentType: type, maxBytes });
}

// Fallback for when the browser cannot reach storage directly (usually a CORS rule problem). The file passes through here.
async function uploadFileRoute({ req, res, method, query, rawBody }) {
  if (method !== 'POST') return methodNotAllowed(res, 'POST');
  assertCan(req, 'media.manage');
  const { key, type, maxBytes } = plan(query.purpose || 'update', query);
  const declaredType = String(req.headers['content-type'] || '').split(';')[0].trim();
  if (declaredType !== type) throw new HttpError(415, 'The file type does not match its name');
  if (rawBody.length > Math.min(SERVER_UPLOAD_MAX, maxBytes)) {
    throw new HttpError(413, 'This file is too large for the server fallback (4 MB). Use the direct upload instead.');
  }
  if (!rawBody.length) throw new HttpError(400, 'The file is empty');
  if (!matchesType(rawBody, type)) throw new HttpError(415, 'The file content does not match its type');
  await storage.uploadBytes(key, rawBody, type);
  return res.status(200).json({ ok: true, fileName: key });
}

// ----- Studio telemetry API -----
// GET /api/studio
// A compact, public, cacheable summary for the interactive site surface.
// It exposes only already-public devlog facts, never storage paths or admin data.
function publicMediaCount(game) {
  return Array.isArray(game.media) ? game.media.length : (game.banner ? 1 : 0);
}

async function studioRoute({ res, method }) {
  if (method !== 'GET') return methodNotAllowed(res, 'GET');
  const data = await loadDevlog();
  const games = data.games.map(game => ({
    slug: game.slug,
    name: game.name,
    status: game.status,
    release: game.release || { type: 'tba' },
    mediaCount: publicMediaCount(game),
    updateCount: game.updates.length,
  }));
  const updates = data.games.flatMap(game => game.updates.map(update => ({
    game: game.name,
    slug: game.slug,
    id: update.id,
    version: update.version,
    date: update.date,
    title: update.title,
  }))).sort((a, b) => b.date.localeCompare(a.date) || b.version.localeCompare(a.version, undefined, { numeric: true }));
  const releases = games.filter(game => game.release && game.release.type !== 'tba');
  const payload = {
    studio: 'Monocross Studios',
    schema: 'studio.v1',
    generatedAt: new Date().toISOString(),
    metrics: {
      games: games.length,
      inDevelopment: games.filter(game => game.status === 'in_development').length,
      updates: updates.length,
      media: games.reduce((sum, game) => sum + game.mediaCount, 0),
      releases: releases.length,
    },
    games,
    latestUpdate: updates[0] || null,
    nextRelease: releases[0] || null,
  };
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify({ games, updates })).digest('hex').slice(0, 16);
  const etag = `"${fingerprint}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  if (res.req && res.req.headers && res.req.headers['if-none-match'] === etag) return res.status(304).end();
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
  return res.status(200).json({ ...payload, fingerprint });
}

// ----- Embed API: ad creatives for other websites -----
// GET /api/embed?kind=banner|popup&size=small|medium|big
// Returns the campaigns live today, then the released games that have an image and a download link.
// Public and read-only. The embed script (embed.js) draws the result; no HTML is ever sent.

const EMBED_KINDS = ['banner', 'popup'];
const EMBED_SIZES = ['small', 'medium', 'big'];
const EMBED_LIMIT = 20;

// Defense in depth: links are checked again when they leave the server, not only when they are saved.
function httpsOnly(value) {
  try {
    return new URL(String(value || '')).protocol === 'https:' ? new URL(String(value)).href : '';
  } catch (err) {
    return '';
  }
}

const isAvailableGame = game => game.status === 'released' && Object.values(game.platforms).some(platform => platform.available && platform.url);

function gamePromo(game, kind) {
  const media = (game.media && game.media[0]) || game.banner;
  const platform = Object.values(game.platforms).find(item => item.available && item.url);
  if (!media || media.type !== 'image' || !platform) return null;
  return {
    id: `game-${game.id}`,
    kind,
    label: 'Available now',
    title: game.name,
    description: game.description || '',
    cta: 'Download',
    link: httpsOnly(platform.url),
    image: storage.signedUrl(media.path),
  };
}

async function embedRoute({ res, method, query }) {
  if (method !== 'GET') return methodNotAllowed(res, 'GET');
  const kind = String(query.kind || '');
  const size = String(query.size || 'medium');
  if (!EMBED_KINDS.includes(kind)) throw new HttpError(400, 'kind must be banner or popup');
  if (!EMBED_SIZES.includes(size)) throw new HttpError(400, 'size must be small, medium or big');
  const data = await loadDevlog();
  const today = new Date().toISOString().slice(0, 10);
  const campaigns = data.ads
    .filter(ad => ad.enabled && ad.kind === kind && (!ad.starts || ad.starts <= today) && (!ad.ends || ad.ends >= today))
    .map(ad => ({
      id: `ad-${ad.id}`,
      kind,
      label: 'Advertisement',
      title: ad.title,
      description: '',
      cta: 'Learn more',
      link: httpsOnly(ad.link),
      image: storage.signedUrl(ad.image.path),
      delaySeconds: ad.delaySeconds,
      frequency: ad.frequency,
    }));
  const promos = data.games.filter(isAvailableGame).map(game => gamePromo(game, kind)).filter(Boolean);
  const items = [...campaigns, ...promos].slice(0, EMBED_LIMIT);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
  return res.status(200).json({ kind, size, items });
}

// ---------- Studio applications ----------
// These lists are the source of truth. The form loads them from GET /api/apply, and POST checks every answer against them.
const TERMS_VERSION = '2026-11-v1';
const APPLY_OPTIONS = {
  roles: [
    { group: 'Programming / Engineering', items: ['Gameplay Programmer', 'Generalist Programmer', 'Engine Programmer', 'Tools Programmer', 'Graphics Programmer', 'Network / Multiplayer Programmer', 'Backend Developer', 'Web Developer', 'Mobile Developer', 'Technical Programmer'] },
    { group: 'Art / 3D', items: ['3D Modeler', 'Character Artist', 'Environment Artist', 'Prop Artist', 'Hard-Surface Artist', 'Texture Artist', 'Material Artist', 'VFX Artist', 'Technical Artist', 'Concept Artist', '2D Artist', 'Illustrator', 'Pixel Artist', 'UI Artist'] },
    { group: 'Animation', items: ['Animator', '3D Animator', '2D Animator', 'Character Animator', 'Technical Animator', 'Rigging Artist', 'Motion Designer', 'Video Editor'] },
    { group: 'Design', items: ['Game Designer', 'Level Designer', 'Systems Designer', 'UX Designer', 'UI Designer', 'Narrative Designer', 'Technical Designer'] },
    { group: 'Audio', items: ['Sound Designer', 'Music Composer', 'Audio Programmer', 'Voice / Dialogue Editor', 'Voice Actor'] },
    { group: 'Production / Management', items: ['Producer', 'Project Manager', 'Community Manager', 'Social Media Manager', 'Marketing', 'QA Tester', 'QA Lead', 'Content Creator'] },
    { group: 'AI-assisted', items: ['Claude Code Guy', 'GPT Astra Guy'] },
    { group: 'Other', items: ['Localization', 'Writer', 'Build / Release Manager', 'DevOps', 'Other / Custom Role'] },
  ],
  languages: [
    { group: null, items: ['🇧🇷 Português (Brasil) — Portuguese (Brazil)', '🇵🇹 Português (Portugal) — Portuguese (Portugal)', '🇪🇸 Español — Spanish', '🇺🇸 English'] },
  ],
  tools: [
    { group: 'Game engines', items: ['Godot Engine', 'Unity', 'Unreal Engine', 'GameMaker', 'Construct', 'RPG Maker', "Ren'Py", 'Defold', 'Roblox Studio', 'GDevelop', 'Cocos Creator', 'Phaser', 'LÖVE', 'MonoGame', 'Bevy'] },
    { group: '3D', items: ['Blender', '3ds Max', 'Maya', 'Cinema 4D', 'ZBrush', 'Nomad Sculpt', 'Substance 3D Painter', 'Substance 3D Designer', 'Houdini', 'Marvelous Designer', 'Marmoset Toolbag', 'Quixel Mixer', 'Mixamo', 'SketchUp', 'Spline', 'RizomUV'] },
    { group: '2D art / Design', items: ['Photoshop', 'Illustrator', 'Krita', 'GIMP', 'Aseprite', 'LibreSprite', 'Clip Studio Paint', 'Inkscape', 'Figma', 'Affinity Designer', 'Affinity Photo', 'Photopea', 'Canva', 'Pixilart'] },
    { group: 'Mobile creative apps', items: ['Ibis Paint X', 'Alight Motion', 'CapCut', 'PicsArt', 'Procreate', 'MediBang Paint', 'FlipaClip', 'Rough Animator', 'Pixel Studio', 'KineMaster', 'InShot', 'PowerDirector', 'VN Video Editor', 'Autodesk Sketchbook', 'Infinite Painter', 'Adobe Fresco', 'Snapseed'] },
    { group: 'Video / Motion', items: ['After Effects', 'Premiere Pro', 'DaVinci Resolve', 'Kdenlive', 'Vegas Pro', 'Filmora', 'Adobe Animate', 'Toon Boom Harmony', 'Spine', 'Live2D', 'Rive', 'OBS Studio'] },
    { group: 'Programming / Development', items: ['Visual Studio', 'VS Code', 'JetBrains Rider', 'CLion', 'Android Studio', 'Xcode', 'Git', 'GitHub', 'GitLab', 'Docker', 'Node.js', 'TypeScript', 'C', 'C++', 'C#', 'JavaScript', 'Python', 'Rust', 'Lua', 'Luau', 'GDScript', 'Java', 'Kotlin', 'Swift', 'Go', 'PHP', 'SQL', 'HTML / CSS', 'Bash', 'Termux', 'Replit'] },
    { group: 'Audio', items: ['FL Studio', 'Ableton Live', 'Reaper', 'Audacity', 'LMMS', 'Cubase', 'Logic Pro', 'Bitwig Studio', 'Studio One', 'Cakewalk', 'BandLab', 'GarageBand', 'Furnace Tracker', 'Bosca Ceoil', 'FMOD', 'Wwise'] },
    { group: 'Other', items: ['Substance tools', 'Perforce', 'Jira', 'Trello', 'Notion', 'ClickUp', 'Miro', 'Slack', 'Google Drive', 'Obsidian', 'Discord', 'Other / Custom'] },
  ],
};
const optionSet = key => new Set(APPLY_OPTIONS[key].flatMap(group => group.items));
const APPLY_SETS = { roles: optionSet('roles'), languages: optionSet('languages'), tools: optionSet('tools') };
const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

function cleanChoices(value, key, label, { min = 0, max = 30 } = {}) {
  if (value != null && !Array.isArray(value)) throw new HttpError(400, `${label} must be a list`);
  const picked = [...new Set(value || [])];
  if (picked.length < min) throw new HttpError(400, `Pick at least ${min} in ${label.toLowerCase()}`);
  if (picked.length > max) throw new HttpError(400, `Pick up to ${max} in ${label.toLowerCase()}`);
  if (picked.some(item => typeof item !== 'string' || !APPLY_SETS[key].has(item))) throw new HttpError(400, `${label} has an unknown option`);
  return picked;
}

function cleanApplication(body) {
  // Honeypot: the field is hidden from people, so only bots fill it in.
  if (body.website) throw new HttpError(400, 'Invalid submission');
  const email = cleanText(body.email, 'Email', 120).toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new HttpError(400, 'Email must be a valid address');
  // The acceptance is checked here, not only in the browser. It must match the terms version this server publishes.
  const terms = body.terms || {};
  if (terms.accepted !== true || terms.version !== TERMS_VERSION) throw new HttpError(400, 'Accept the current application terms to submit');
  return {
    name: cleanText(body.name, 'Name', 80),
    email,
    roles: cleanChoices(body.roles, 'roles', 'Roles', { min: 1, max: 8 }),
    languages: cleanChoices(body.languages, 'languages', 'Languages', { min: 1, max: 4 }),
    tools: cleanChoices(body.tools, 'tools', 'Tools', { max: 40 }),
    otherTools: cleanText(body.otherTools, 'Other tools', 120, { required: false }),
    portfolio: cleanUrl(body.portfolio, 'Portfolio'),
    experience: cleanText(body.experience, 'Experience', 1500, { required: false }),
    availability: cleanText(body.availability, 'Availability', 200),
    notes: cleanText(body.notes, 'Notes', 1000, { required: false }),
    terms: { version: TERMS_VERSION, accepted: true, acceptedAt: new Date().toISOString() },
  };
}

// Applications are stored in the private bucket. They are never listed or signed for the public site.
async function applyRoute({ req, res, method, body, query }) {
  if (method === 'GET') {
    // Public status of a past submission (id only). Used when the applicant revisits /form.
    const statusId = String((query && query.statusId) || '').trim();
    if (statusId) {
      if (!DIGITS_12.test(statusId)) throw new HttpError(400, 'Application ID must be 12 digits');
      const record = await storage.readJson(`applications/${statusId}.json`);
      if (!record) throw new HttpError(404, 'Application not found');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({
        id: record.id,
        status: record.status || 'pending',
        submittedAt: record.submittedAt || null,
        reviewedAt: record.reviewedAt || null,
        reviewNote: record.reviewNote || '',
        name: record.name || '',
        roles: Array.isArray(record.roles) ? record.roles : [],
      });
    }
    res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600');
    return res.status(200).json({ termsVersion: TERMS_VERSION, options: APPLY_OPTIONS, limits: { roles: 8, languages: 4, tools: 40 } });
  }
  if (method !== 'POST') return methodNotAllowed(res, 'GET, POST');
  if (!applyAllowed(req)) throw new HttpError(429, 'Too many applications. Try again in a few minutes.');
  const application = cleanApplication(body || {});
  const id = randomDigits(12);
  const record = {
    id,
    submittedAt: new Date().toISOString(),
    status: 'pending',
    reviewedAt: null,
    reviewNote: '',
    memberId: null,
    ...application,
  };
  await storage.uploadBytes(`applications/${id}.json`, JSON.stringify(record, null, 2), 'application/json');
  return res.status(201).json({ ok: true, id, status: 'pending' });
}

// ---------- Editions, launcher data, applications (admin) ----------
const EDITION_LIMIT = 5;
const LAUNCHER_PLATFORMS = ['pc-native', 'pc-compatibility', 'android', 'ios', 'web', 'other'];

// An edition is one selectable option on a game card, such as Story Mode or Multiplayer.
// Its id comes from its name, so it stays the same across saves.
function cleanEditions(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new HttpError(400, 'Editions must be a list');
  if (value.length > EDITION_LIMIT) throw new HttpError(400, `A game can have up to ${EDITION_LIMIT} editions`);
  const ids = new Set();
  return value.map(item => {
    const source = item && typeof item === 'object' ? item : {};
    const label = cleanText(source.label, 'Edition name', 60);
    const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'edition';
    if (ids.has(id)) throw new HttpError(400, 'Edition names must be different');
    ids.add(id);
    return {
      id,
      label,
      description: cleanText(source.description, 'Edition description', 200, { required: false }),
      cta: cleanText(source.cta, 'Button label', 30, { required: false }) || 'Download',
      url: cleanUrl(source.url, `${label} link`),
    };
  });
}

// Launcher-ready metadata. The future launcher reads these fields. Nothing here changes the public page.
function cleanLauncher(value) {
  const source = value && typeof value === 'object' ? value : {};
  const platforms = source.platforms == null ? [] : source.platforms;
  if (!Array.isArray(platforms) || platforms.some(item => !LAUNCHER_PLATFORMS.includes(item))) {
    throw new HttpError(400, 'Launcher platforms must come from the allowed list');
  }
  const megabytes = (input, label) => {
    if (input == null || input === '') return null;
    const number = Number(input);
    if (!Number.isInteger(number) || number < 0 || number > 500000) throw new HttpError(400, `${label} must be a whole number of MB`);
    return number;
  };
  return {
    supported: Boolean(source.supported),
    platforms: [...new Set(platforms)],
    minimumRequirements: cleanText(source.minimumRequirements, 'Minimum requirements', 300, { required: false }),
    installSizeMb: megabytes(source.installSizeMb, 'Install size'),
    downloadSizeMb: megabytes(source.downloadSizeMb, 'Download size'),
    manifestUrl: cleanUrl(source.manifestUrl, 'Manifest link'),
  };
}

// Applications: up to 5 submissions per client every 10 minutes. Best effort, like the sign-in limit.
const APPLY_WINDOW_MS = 10 * 60 * 1000;
const APPLY_MAX = 5;
const applyAttempts = new Map();
function applyAllowed(req) {
  const key = clientKey(req);
  const now = Date.now();
  const recent = (applyAttempts.get(key) || []).filter(time => now - time < APPLY_WINDOW_MS);
  const allowed = recent.length < APPLY_MAX;
  if (allowed) recent.push(now);
  applyAttempts.set(key, recent);
  if (applyAttempts.size > 5000) applyAttempts.clear();
  return allowed;
}

// Admin only: list, accept/reject, or delete applications.
async function applicationsRoute({ req, res, method, query, body }) {
  assertCan(req, 'content.edit');
  if (method === 'GET') {
    const files = (await storage.listFiles('applications/')).filter(file => file.fileName.endsWith('.json'));
    files.sort((a, b) => b.uploadTimestamp - a.uploadTimestamp);
    const records = await Promise.all(files.slice(0, 100).map(file => storage.readJson(file.fileName)));
    const applications = records.filter(Boolean).map(app => ({
      ...app,
      status: app.status || 'pending',
      reviewedAt: app.reviewedAt || null,
      reviewNote: app.reviewNote || '',
      memberId: app.memberId || null,
    }));
    return res.status(200).json({ applications, total: files.length });
  }
  if (method === 'PATCH') {
    const id = String(query.id || '');
    if (!DIGITS_12.test(id)) throw new HttpError(400, 'Application ID must be 12 digits');
    const record = await storage.readJson(`applications/${id}.json`);
    if (!record) throw new HttpError(404, 'Application not found');
    const input = body && typeof body === 'object' ? body : {};
    const nextStatus = String(input.status || '').toLowerCase();
    if (nextStatus !== 'accepted' && nextStatus !== 'rejected' && nextStatus !== 'pending') {
      throw new HttpError(400, 'Status must be pending, accepted or rejected');
    }
    const note = cleanText(input.note, 'Review note', 500, { required: false });
    record.status = nextStatus;
    record.reviewedAt = new Date().toISOString();
    record.reviewNote = note;
    let member = null;
    if (nextStatus === 'accepted' && !record.memberId) {
      const data = await loadDevlog();
      const team = data.team;
      if (team.length >= TEAM_LIMIT) throw new HttpError(400, `The team can have up to ${TEAM_LIMIT} members`);
      const memberId = newMemberId(team);
      const roleText = Array.isArray(record.roles) && record.roles.length ? record.roles[0] : 'Team member';
      member = cleanMember({
        name: record.name,
        role: roleText,
        description: cleanText(record.experience || record.notes || '', 'Description', 240, { required: false }) || 'Joined via application.',
        folder: input.folder || folderFromRoleText(roleText),
      }, memberId);
      team.push(member);
      record.memberId = memberId;
      logActivity(data, 'team.updated', 'application accepted');
      await saveDevlog(data);
    }
    if (nextStatus !== 'accepted') {
      // Keep memberId if it was accepted before; only clear when explicitly re-pending without member.
      if (nextStatus === 'pending') record.memberId = record.memberId || null;
    }
    await storage.uploadBytes(`applications/${id}.json`, JSON.stringify(record, null, 2), 'application/json');
    return res.status(200).json({ application: record, member });
  }
  if (method === 'DELETE') {
    const id = String(query.id || '');
    if (!DIGITS_12.test(id)) throw new HttpError(400, 'Application ID must be 12 digits');
    await storage.deleteFile(`applications/${id}.json`);
    return res.status(200).json({ deleted: id });
  }
  return methodNotAllowed(res, 'GET, PATCH, DELETE');
}

// ---------- Home popups (admin sets timing, the site runs the queue) ----------
const POPUP_FREQUENCIES = ['session', 'day'];
const DEFAULT_POPUPS = {
  gapSeconds: 90,
  social: { enabled: true, delaySeconds: 90, frequency: 'day' },
  apply: { enabled: false, delaySeconds: 120, frequency: 'day' },
};
function popupsOrDefault(saved) {
  const source = saved && typeof saved === 'object' ? saved : {};
  return {
    gapSeconds: Number.isInteger(source.gapSeconds) ? source.gapSeconds : DEFAULT_POPUPS.gapSeconds,
    social: { ...DEFAULT_POPUPS.social, ...(source.social || {}) },
    apply: { ...DEFAULT_POPUPS.apply, ...(source.apply || {}) },
  };
}
function cleanPopupStep(value, label) {
  const source = value && typeof value === 'object' ? value : {};
  if (typeof source.enabled !== 'boolean') throw new HttpError(400, `${label}: enabled must be true or false`);
  const delay = Number(source.delaySeconds);
  if (!Number.isInteger(delay) || delay < 0 || delay > 300) throw new HttpError(400, `${label}: the wait must be 0 to 300 seconds`);
  if (!POPUP_FREQUENCIES.includes(source.frequency)) throw new HttpError(400, `${label}: frequency must be once per visit or once per day`);
  return { enabled: source.enabled, delaySeconds: delay, frequency: source.frequency };
}
function cleanPopups(body) {
  const gap = Number(body.gapSeconds);
  if (!Number.isInteger(gap) || gap < 0 || gap > 180) throw new HttpError(400, 'The gap must be 0 to 180 seconds');
  return { gapSeconds: gap, social: cleanPopupStep(body.social, 'Discord and TikTok'), apply: cleanPopupStep(body.apply, 'Application') };
}
// Admin only: saves the timing of the Discord/TikTok and application popups and the gap between popups.
async function popupsRoute({ req, res, method, body }) {
  assertCan(req, 'content.edit');
  if (method !== 'PATCH') return methodNotAllowed(res, 'PATCH');
  const data = await loadDevlog();
  data.popups = cleanPopups(body || {});
  logActivity(data, 'popups.updated', `gap ${data.popups.gapSeconds}s`);
  await saveDevlog(data);
  return res.status(200).json(data.popups);
}

// ---------- Team and site text (admin edits, the home page shows) ----------
const TEAM_LIMIT = 24;
const DEFAULT_SITE = {
  heroLine1: 'Mono', heroLine2: 'cross',
  heroLead: 'Small, rough games made by a team of five.',
  discordUrl: 'https://discord.gg/kGgzurahuG', tiktokUrl: 'https://www.tiktok.com/@monocross_studios',
  footerTagline: 'Independent game studio making small, fast games.',
};
// Folder tree for the team is built from form role groups (plus a Leaders bucket).
// Example: leaders/ranger, artists/2d/averypngz, programming/deky
const TEAM_FOLDER_ROOTS = [
  { id: 'leaders', label: 'Leaders' },
  { id: 'programming', label: 'Programming / Engineering' },
  { id: 'artists', label: 'Artists' },
  { id: 'animation', label: 'Animation' },
  { id: 'design', label: 'Design' },
  { id: 'audio', label: 'Audio' },
  { id: 'production', label: 'Production / Management' },
  { id: 'ai-assisted', label: 'AI-assisted' },
  { id: 'other', label: 'Other' },
];
const ROLE_TO_FOLDER = {
  // Leaders (studio ownership / leadership titles)
  'Owner': 'leaders', 'Co-Owner': 'leaders', 'Owner · Voice Actor': 'leaders',
  // Programming
  'Gameplay Programmer': 'programming', 'Generalist Programmer': 'programming', 'Engine Programmer': 'programming',
  'Tools Programmer': 'programming', 'Graphics Programmer': 'programming', 'Network / Multiplayer Programmer': 'programming',
  'Backend Developer': 'programming', 'Web Developer': 'programming', 'Mobile Developer': 'programming',
  'Technical Programmer': 'programming', 'Programmer': 'programming',
  // Artists — with 2d / 3d / vfx subfolders
  '2D Artist': 'artists/2d', 'Illustrator': 'artists/2d', 'Pixel Artist': 'artists/2d', 'Concept Artist': 'artists/2d', 'UI Artist': 'artists/2d',
  '3D Modeler': 'artists/3d', 'Character Artist': 'artists/3d', 'Environment Artist': 'artists/3d', 'Prop Artist': 'artists/3d',
  'Hard-Surface Artist': 'artists/3d', 'Texture Artist': 'artists/3d', 'Material Artist': 'artists/3d',
  'VFX Artist': 'artists/vfx', 'Technical Artist': 'artists/vfx',
  'Artist': 'artists',
  // Animation
  'Animator': 'animation', '3D Animator': 'animation', '2D Animator': 'animation', 'Character Animator': 'animation',
  'Technical Animator': 'animation', 'Rigging Artist': 'animation', 'Motion Designer': 'animation', 'Video Editor': 'animation',
  // Design
  'Game Designer': 'design', 'Level Designer': 'design', 'Systems Designer': 'design', 'UX Designer': 'design',
  'UI Designer': 'design', 'Narrative Designer': 'design', 'Technical Designer': 'design', 'Designer & Tester': 'design',
  // Audio
  'Sound Designer': 'audio', 'Music Composer': 'audio', 'Audio Programmer': 'audio',
  'Voice / Dialogue Editor': 'audio', 'Voice Actor': 'audio',
  // Production
  'Producer': 'production', 'Project Manager': 'production', 'Community Manager': 'production',
  'Social Media Manager': 'production', 'Marketing': 'production', 'QA Tester': 'production',
  'QA Lead': 'production', 'Content Creator': 'production',
  // AI
  'Claude Code Guy': 'ai-assisted', 'GPT Astra Guy': 'ai-assisted',
  // Other
  'Localization': 'other', 'Writer': 'other', 'Build / Release Manager': 'other', 'DevOps': 'other', 'Other / Custom Role': 'other',
};
const FOLDER_PATH = /^[a-z0-9]+(?:\/[a-z0-9-]+)*$/;

function slugFolderSegment(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'other';
}

function folderFromRoleText(roleText) {
  const raw = String(roleText || '').trim();
  if (!raw) return 'other';
  if (ROLE_TO_FOLDER[raw]) return ROLE_TO_FOLDER[raw];
  // Multi-part roles like "Owner · Voice Actor" — prefer Leaders if any part is leadership.
  const parts = raw.split(/\s*[·|,/]\s*/).map(p => p.trim()).filter(Boolean);
  for (const part of parts) {
    if (/^(owner|co-owner|coowner|leader|lead)$/i.test(part) || ROLE_TO_FOLDER[part] === 'leaders') return 'leaders';
  }
  for (const part of parts) {
    if (ROLE_TO_FOLDER[part]) return ROLE_TO_FOLDER[part];
  }
  // Fuzzy match against known role keys
  const lower = raw.toLowerCase();
  for (const [key, folder] of Object.entries(ROLE_TO_FOLDER)) {
    if (lower.includes(key.toLowerCase())) return folder;
  }
  if (/owner|leader|lead\b/i.test(raw)) return 'leaders';
  if (/program|developer|engineer|code/i.test(raw)) return 'programming';
  if (/2d|pixel|illustrat|concept|ui art/i.test(raw)) return 'artists/2d';
  if (/3d|model|character art|environment|texture|material/i.test(raw)) return 'artists/3d';
  if (/vfx|technical art/i.test(raw)) return 'artists/vfx';
  if (/art/i.test(raw)) return 'artists';
  if (/animat|rigger|motion|video edit/i.test(raw)) return 'animation';
  if (/design/i.test(raw)) return 'design';
  if (/sound|music|audio|voice|composer/i.test(raw)) return 'audio';
  if (/produc|manager|market|qa |community|content creator/i.test(raw)) return 'production';
  if (/claude|gpt|astra|ai-/i.test(raw)) return 'ai-assisted';
  return 'other';
}

function cleanFolderPath(value, roleFallback) {
  if (value == null || value === '') return folderFromRoleText(roleFallback);
  const path = String(value).trim().toLowerCase().replace(/\\+/g, '/').replace(/^\/+|\/+$/g, '');
  if (!FOLDER_PATH.test(path)) throw new HttpError(400, 'Folder must look like leaders or artists/2d');
  if (path.split('/').length > 4) throw new HttpError(400, 'Folder path is too deep');
  return path;
}

const DEFAULT_TEAM = [
  { id: 'ranger', name: 'Ranger', role: 'Owner · Voice Actor', description: 'Sets the direction and voices the games.', folder: 'leaders' },
  { id: 'tiago', name: 'Tiago', role: 'Co-Owner', description: 'Shares decisions and day-to-day planning.', folder: 'leaders' },
  { id: 'deky', name: 'Deky', role: 'Programmer', description: 'Turns ideas into working systems.', folder: 'programming' },
  { id: 'matt', name: 'Matt', role: 'Designer & Tester', description: 'Designs and tests the games.', folder: 'design' },
  { id: 'averypngz', name: 'averypngz', role: 'Artist', description: 'Draws the art behind our games.', folder: 'artists/2d' },
];
const teamOrDefault = saved => {
  if (!Array.isArray(saved)) return DEFAULT_TEAM;
  return saved.map(member => {
    if (!member || typeof member !== 'object') return member;
    const folder = member.folder || folderFromRoleText(member.role);
    const { parentId, ...rest } = member;
    return { ...rest, folder };
  });
};
const siteOrDefault = saved => ({ ...DEFAULT_SITE, ...(saved && typeof saved === 'object' ? saved : {}) });
const MEMBER_ID = /^[a-z0-9-]{2,24}$/;

function cleanMember(value, id) {
  const source = value && typeof value === 'object' ? value : {};
  const role = cleanText(source.role, 'Role', 80, { required: false });
  return {
    id,
    name: cleanText(source.name, 'Name', 60),
    role,
    description: cleanText(source.description, 'Description', 240, { required: false }),
    folder: cleanFolderPath(source.folder, role),
  };
}
function newMemberId(team) {
  let id;
  do { id = 'm' + randomDigits(8); } while (team.some(member => member.id === id));
  return id;
}

// An employee's ID is generated once and can never be changed. Name, role and
// department may change; the ID stays the permanent identifier.
function cleanEmployee(value, id) {
  const source = value && typeof value === 'object' ? value : {};
  const hireDate = cleanDay(source.hireDate, 'Hire date');
  return {
    id,
    name: cleanText(source.name, 'Name', 80),
    role: cleanText(source.role, 'Role', 80, { required: false }),
    department: cleanText(source.department, 'Department', 80, { required: false }),
    email: cleanText(source.email, 'Email', 120, { required: false }),
    phone: cleanText(source.phone, 'Phone', 40, { required: false }),
    hireDate,
    status: source.status === 'inactive' ? 'inactive' : 'active',
    folder: `employees/${id}/`,
    photo: source.photo && isOwnedEmployeePath(source.photo, id) ? source.photo : null,
    permissions: Array.isArray(source.permissions) ? source.permissions.filter(p => typeof p === 'string') : [],
    createdAt: source.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}
function employeesOrDefault(saved) {
  if (!Array.isArray(saved)) return [];
  return saved.map(employee => {
    if (!employee || typeof employee !== 'object') return employee;
    if (!isEmployeeId(employee.id)) return null;
    if (!employee.folder || !employee.folder.startsWith(`employees/${employee.id}/`)) {
      employee.folder = `employees/${employee.id}/`;
    }
    return employee;
  }).filter(Boolean);
}

function cleanSite(value) {
  const source = value && typeof value === 'object' ? value : {};
  return {
    heroLine1: cleanText(source.heroLine1, 'First hero line', 20),
    heroLine2: cleanText(source.heroLine2, 'Second hero line', 20),
    heroLead: cleanText(source.heroLead, 'Hero text', 160),
    discordUrl: cleanUrl(source.discordUrl, 'Discord link'),
    tiktokUrl: cleanUrl(source.tiktokUrl, 'TikTok link'),
    footerTagline: cleanText(source.footerTagline, 'Footer text', 160),
  };
}

// Admin only. POST adds a member, PATCH ?id= edits one, DELETE ?id= removes one, PUT {order} reorders.
async function teamRoute({ req, res, method, body, query }) {
  assertCan(req, 'content.edit');
  const data = await loadDevlog();
  const team = data.team;
  if (method === 'POST') {
    if (team.length >= TEAM_LIMIT) throw new HttpError(400, `The team can have up to ${TEAM_LIMIT} members`);
    const member = cleanMember(body, newMemberId(team));
    team.push(member);
  } else if (method === 'PATCH') {
    const index = team.findIndex(member => member.id === String(query.id || ''));
    if (index === -1) throw new HttpError(404, 'Member not found');
    team[index] = cleanMember(body, team[index].id);
  } else if (method === 'DELETE') {
    const index = team.findIndex(member => member.id === String(query.id || ''));
    if (index === -1) throw new HttpError(404, 'Member not found');
    team.splice(index, 1);
  } else if (method === 'PUT') {
    const order = Array.isArray(body && body.order) ? body.order : null;
    if (!order || order.length !== team.length || new Set(order).size !== team.length || order.some(id => !team.some(m => m.id === id))) {
      throw new HttpError(400, 'The new order must list every member once');
    }
    data.team = order.map(id => team.find(member => member.id === id));
  } else {
    return methodNotAllowed(res, 'POST, PATCH, DELETE, PUT');
  }
  logActivity(data, 'team.updated', method);
  await saveDevlog(data);
  return res.status(200).json({ team: data.team });
}

// Admin only: the hero text, the Discord and TikTok links, and the footer text.
async function siteRoute({ req, res, method, body }) {
  assertCan(req, 'content.edit');
  if (method !== 'PATCH') return methodNotAllowed(res, 'PATCH');
  const data = await loadDevlog();
  data.site = cleanSite(body);
  logActivity(data, 'site.updated', 'site text');
  await saveDevlog(data);
  return res.status(200).json(data.site);
}

// ---------- Employees: permanent 12-character IDs, per-employee folder tree, scoped file access ----------

async function employeesRoute({ req, res, method, query, body }) {
  assertCan(req, 'employees.view');
  const data = await loadDevlog();
  const employees = data.employees || [];
  if (method === 'GET') {
    return res.status(200).json({ employees });
  }
  if (method === 'POST') {
    assertCan(req, 'employees.manage');
    if (employees.length >= 200) throw new HttpError(400, 'The employee directory is full');
    const id = uniqueEmployeeId(employees);
    const employee = cleanEmployee(body, id);
    employees.push(employee);
    logActivity(data, 'employee.created', `${employee.name} (${employee.id})`);
    await saveDevlog(data);
    return res.status(201).json(employee);
  }
  return methodNotAllowed(res, 'GET, POST');
}

async function employeeRoute({ req, res, method, query, body }) {
  const id = requireEmployeeId(query.id);
  const data = await loadDevlog();
  const employees = data.employees || [];
  const index = employees.findIndex(e => e.id === id);
  if (index === -1) throw new HttpError(404, 'Employee not found');
  const employee = employees[index];
  if (method === 'GET') {
    assertCan(req, 'employees.view');
    return res.status(200).json(employee);
  }
  if (method === 'PATCH') {
    assertCan(req, 'employees.manage');
    const next = cleanEmployee(body, id);
    next.createdAt = employee.createdAt;
    employees[index] = next;
    logActivity(data, 'employee.updated', `${next.name} (${next.id})`);
    await saveDevlog(data);
    return res.status(200).json(next);
  }
  if (method === 'DELETE') {
    assertCan(req, 'employees.manage');
    employees.splice(index, 1);
    logActivity(data, 'employee.deleted', `${employee.name} (${employee.id})`);
    await saveDevlog(data);
    // Remove the employee's files from storage so nothing private is left behind.
    try {
      for (const file of await storage.listFiles(`employees/${id}/`)) {
        await storage.deleteFile(file).catch(() => {});
      }
    } catch (err) { /* best effort; surface the employee deletion regardless */ }
    return res.status(200).json({ deleted: id });
  }
  return methodNotAllowed(res, 'GET, PATCH, DELETE');
}

// List the files that belong to one employee, folder by folder. Paths are strictly
// scoped to employees/<id>/ so one employee can never see another's files.
async function employeeFilesRoute({ req, res, method, query }) {
  assertCan(req, 'employees.view');
  const id = requireEmployeeId(query.id);
  const folder = String(query.folder || '');
  if (folder && !EMPLOYEE_FOLDER_IDS.has(folder)) throw new HttpError(400, 'Unknown employee folder');
  const prefix = folder ? employeeFolderPath(id, folder) : employeeRoot(id);
  const data = await loadDevlog();
  const employee = (data.employees || []).find(e => e.id === id);
  if (!employee) throw new HttpError(404, 'Employee not found');
  if (method !== 'GET') return methodNotAllowed(res, 'GET');
  const files = await storage.listFiles(prefix).catch(() => []);
  return res.status(200).json({
    employee: { id: employee.id, name: employee.name, folder: employee.folder },
    folder,
    files: files.map(file => {
      const parts = file.fileName.slice(prefix.length).split('/');
      return {
        name: parts.pop(),
        path: file.fileName,
        size: file.contentLength,
        type: file.contentType,
        uploadedAt: file.uploadTimestamp,
        url: storage.signedUrl(file.fileName),
      };
    }),
  });
}

// Mint a short-lived, path-scoped upload URL for one employee's folder.
async function employeeFileUrlRoute({ req, res, method, body }) {
  if (method !== 'POST') return methodNotAllowed(res, 'POST');
  assertCan(req, 'employees.manage');
  const id = requireEmployeeId(body && body.id);
  const folder = String(body && body.folder || 'admin');
  if (!EMPLOYEE_FOLDER_IDS.has(folder)) throw new HttpError(400, 'Unknown employee folder');
  const name = safeMediaName(body && body.name);
  const type = IMAGES[extensionOf(name)] || 'application/octet-stream';
  const key = employeeFolderPath(id, folder) + `${Date.now()}-${randomDigits(6)}.${extensionOf(name)}`;
  const data = await loadDevlog();
  if (!(data.employees || []).some(e => e.id === id)) throw new HttpError(404, 'Employee not found');
  return res.status(200).json({ uploadUrl: storage.presignUpload(key), method: 'PUT', fileName: key, contentType: type, maxBytes: 20 * MB });
}

// Delete one employee file. The path must live inside the employee's own prefix.
async function employeeFileDeleteRoute({ req, res, method, query }) {
  if (method !== 'DELETE') return methodNotAllowed(res, 'DELETE');
  assertCan(req, 'employees.manage');
  const id = requireEmployeeId(query.id);
  const path = String(query.path || '');
  if (!isOwnedEmployeePath(path, id)) throw new HttpError(400, 'The file is outside this employee\'s folder');
  const data = await loadDevlog();
  if (!(data.employees || []).some(e => e.id === id)) throw new HttpError(404, 'Employee not found');
  await storage.deleteFile(path);
  return res.status(200).json({ deleted: path });
}

// ---------- Storage failures wrapper ----------
for (const name of Object.keys(storage)) {
  const original = storage[name];
  if (typeof original !== 'function' || original.constructor.name !== 'AsyncFunction') continue;
  storage[name] = async (...args) => {
    try {
      return await original.apply(storage, args);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (/^Missing /.test(String(err.message))) throw new HttpError(503, err.message);
      console.error(`Storage ${name} failed`, err);
      throw new HttpError(502, 'The storage service did not answer correctly. Open the Soundtrack tab in the admin to see the reason.');
    }
  };
}

// ---------- Supabase: sign-in, staff roles and game connections ----------
// Tests replace these hooks. In production they stay null and the real Supabase APIs are used.
const SUPABASE_HOOKS = { rest: null, keys: null };
const SCOPES = { 'account.link': 'Link your website account to this game' };
const OAUTH_CODE_SECONDS = 60;
const GAME_TOKEN_SECONDS = 900;
const JWKS_CACHE_MS = 10 * 60 * 1000;
let jwksCache = { keys: null, at: 0 };

function b64url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

function supabaseBase() {
  return envValue('SUPABASE_URL').replace(/\/$/, '');
}

function requireSupabase() {
  const missing = ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY'].filter(name => !envValue(name));
  if (missing.length) throw new HttpError(503, 'Sign-in is being set up. Please try again later.');
}

// Public signing keys from Supabase Auth (RS256 or ES256). Cached for a few minutes.
async function supabaseKeys() {
  if (SUPABASE_HOOKS.keys) return SUPABASE_HOOKS.keys;
  if (jwksCache.keys && Date.now() - jwksCache.at < JWKS_CACHE_MS) return jwksCache.keys;
  const response = await fetch(`${supabaseBase()}/auth/v1/.well-known/jwks.json`);
  if (!response.ok) throw new Error(`Could not load Supabase signing keys (${response.status})`);
  const body = await response.json();
  jwksCache = { keys: Array.isArray(body.keys) ? body.keys : [], at: Date.now() };
  return jwksCache.keys;
}

// Verifies a Supabase access token. Returns its claims, or null. Only RS256, ES256 and the legacy HS256 are accepted.
async function verifySupabaseToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch (err) {
    return null;
  }
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], 'base64url');
  // Only the canonical encoding of the signature is accepted (the last character of base64url can carry unused bits).
  if (signature.toString('base64url') !== parts[2]) return null;
  let valid = false;
  if (header.alg === 'HS256') {
    const secret = envValue('SUPABASE_JWT_SECRET');
    if (!secret) return null;
    const expected = crypto.createHmac('sha256', secret).update(signed).digest();
    valid = expected.length === signature.length && crypto.timingSafeEqual(expected, signature);
  } else if (header.alg === 'RS256' || header.alg === 'ES256') {
    const jwk = (await supabaseKeys()).find(key => key.kid === header.kid);
    if (!jwk || (header.alg === 'RS256' && jwk.kty !== 'RSA') || (header.alg === 'ES256' && jwk.kty !== 'EC')) return null;
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    valid = header.alg === 'RS256'
      ? crypto.verify('RSA-SHA256', signed, key, signature)
      : crypto.verify('sha256', signed, { key, dsaEncoding: 'ieee-p1363' }, signature);
  } else {
    return null; // "none" and any other algorithm are refused
  }
  if (!valid) return null;
  if (!payload.exp || payload.exp * 1000 < Date.now()) return null;
  if (payload.iss !== `${supabaseBase()}/auth/v1`) return null;
  if (payload.aud !== 'authenticated' || !payload.sub) return null;
  return payload;
}

// Staff role from the user's app_metadata, which only the project's administrators can set.
function staffRoleFrom(payload) {
  const meta = payload.app_metadata || {};
  const claims = [].concat(meta.role || [], meta.roles || []);
  return claims.find(role => Object.prototype.hasOwnProperty.call(ROLES, role)) || null;
}

function bearerOf(req) {
  const header = String(req.headers.authorization || '');
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}

/** Member routes: valid Supabase access token required. Never trust client-supplied user ids. */
async function requireMember(req) {
  const payload = await verifySupabaseToken(bearerOf(req));
  if (!payload || !payload.sub) throw new HttpError(401, 'Sign in required');
  return {
    id: payload.sub,
    email: payload.email || null,
    displayName: (payload.user_metadata && (payload.user_metadata.full_name || payload.user_metadata.name)) || null,
    roles: [].concat((payload.app_metadata && payload.app_metadata.roles) || []),
    createdAt: payload.created_at || null,
    staffRole: staffRoleFrom(payload),
  };
}

// Tables are reached with the server key only. Row level security is on and has no public policies.
async function supabaseRest(table, { method = 'GET', query = '', body, prefer } = {}) {
  if (SUPABASE_HOOKS.rest) return SUPABASE_HOOKS.rest(table, { method, query, body, prefer });
  const key = envValue('SUPABASE_SERVICE_ROLE_KEY');
  if (!key) throw new HttpError(503, 'The server key for Supabase is not configured');
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  if (prefer) headers.Prefer = prefer;
  const url = `${supabaseBase()}/rest/v1/${table}${query ? '?' + query : ''}`;
  const response = await fetch(url, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
  if (!response.ok) throw new Error(`Supabase ${table} failed (${response.status})`);
  return response.status === 204 ? null : response.json();
}

// Redirect addresses must be https, or http on this machine for development. No fragments, no credentials.
function validRedirectUri(text) {
  let url;
  try { url = new URL(String(text)); } catch (err) { return false; }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}

const isChallenge = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const isVerifier = value => typeof value === 'string' && /^[A-Za-z0-9._~-]{43,128}$/.test(value);
const isState = value => typeof value === 'string' && value.length >= 8 && value.length <= 256;

async function loadGameClient(clientId) {
  if (!CLIENT_ID_PATTERN.test(String(clientId || ''))) return null;
  const rows = await supabaseRest('game_clients', { query: `client_id=eq.${encodeURIComponent(clientId)}&select=client_id,name,redirect_uris` });
  return (rows && rows[0]) || null;
}

// Every step of the connection checks the same things: a registered game, an exact redirect address from its list,
// PKCE with S256, a state value, and a known scope.
async function checkAuthorizeRequest(params) {
  const client = await loadGameClient(params.client_id);
  if (!client) throw new HttpError(400, 'Unknown game');
  if (!validRedirectUri(params.redirect_uri) || !(client.redirect_uris || []).includes(params.redirect_uri)) {
    throw new HttpError(400, 'This redirect address is not registered for this game');
  }
  if (params.code_challenge_method !== 'S256' || !isChallenge(params.code_challenge)) throw new HttpError(400, 'PKCE with S256 is required');
  if (!isState(params.state)) throw new HttpError(400, 'A state value of 8 to 256 characters is required');
  const scope = params.scope || 'account.link';
  if (!SCOPES[scope]) throw new HttpError(400, 'Unknown scope');
  return { client, scope };
}

// Game access tokens: short-lived, signed with the server secret, and they name the game they were issued to.
function issueGameToken(claims) {
  const body = b64url(JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + GAME_TOKEN_SECONDS }));
  return `${body}.${crypto.createHmac('sha256', envValue('ADMIN_SESSION_SECRET')).update('game|' + body).digest('base64url')}`;
}

function readGameToken(token) {
  const [body, signature] = String(token || '').split('.');
  if (!body || !signature) return null;
  const expected = crypto.createHmac('sha256', envValue('ADMIN_SESSION_SECRET')).update('game|' + body).digest('base64url');
  if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return claims.exp > Math.floor(Date.now() / 1000) ? claims : null;
  } catch (err) {
    return null;
  }
}

// ---------- Account: the player's Studio account, for the official app ----------
// The official app signs the player in with Supabase and calls these routes with that access token.
async function accountApi({ req, res, method, parts }) {
  const payload = await verifySupabaseToken(bearerOf(req));
  if (!payload) throw new HttpError(401, 'Sign in to see your account');
  const userId = encodeURIComponent(payload.sub);

  if (parts.length === 1) {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    return res.status(200).json({ id: payload.sub, email: payload.email || null });
  }
  if (parts[1] === 'connections' && parts.length === 2) {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    const rows = await supabaseRest('game_links', {
      query: `user_id=eq.${userId}&select=client_id,created_at,game_clients(name)&order=created_at.desc`,
    }) || [];
    return res.status(200).json({
      connections: rows.map(row => ({
        clientId: row.client_id,
        name: row.game_clients ? row.game_clients.name : row.client_id,
        connectedAt: row.created_at,
      })),
    });
  }
  if (parts[1] === 'connections' && parts.length === 3) {
    if (method !== 'DELETE') return methodNotAllowed(res, 'DELETE');
    const clientId = String(parts[2]);
    if (!CLIENT_ID_PATTERN.test(clientId)) throw new HttpError(400, 'Invalid game ID');
    await supabaseRest('game_links', {
      method: 'DELETE', prefer: 'return=minimal',
      query: `user_id=eq.${userId}&client_id=eq.${encodeURIComponent(clientId)}`,
    });
    return res.status(200).json({ clientId, disconnected: true });
  }
  throw new HttpError(404, 'Not found');
}

// ---------- Soundtrack: folders, tracks and artwork per game ----------
const AUDIO = { mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', m4a: 'audio/mp4' };
const SOUNDTRACK_UPLOADS = {
  track: { types: AUDIO, maxBytes: 60 * MB, folder: 'tracks' },
  artwork: { types: IMAGES, maxBytes: 4 * MB, folder: 'artwork' },
};
const MAX_FOLDER_DEPTH = 4;
const CLIENT_ID_PATTERN = /^[a-z0-9-]{3,64}$/;
const MAX_FOLDERS = 100;
const MAX_TRACKS = 500;
const UPLOAD_LINK_SECONDS = 600;
const STREAM_LINK_SECONDS = 300;
const UPLOAD_TOKEN_SECONDS = 900;
const V1_CODES = { 429: 'rate_limited', 502: 'storage_error', 503: 'unavailable', 400: 'invalid_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 405: 'method_not_allowed', 409: 'conflict', 413: 'payload_too_large', 415: 'unsupported_media_type', 500: 'internal_error' };

// The real type of a file, from its first bytes. A renamed file cannot pass as audio.
// An Ogg file is audio only when its first pages name an audio codec (Opus, Vorbis, Speex or FLAC). Ogg video (Theora) is refused.
function oggCodec(buf) {
  const head = buf.subarray(0, 96).toString('latin1');
  return /OpusHead|\x01vorbis|Speex {3}|\x7fFLAC/.test(head) ? 'audio/ogg' : null;
}

function sniffType(buf) {
  if (!buf || buf.length < 12) return null;
  const ascii = (from, to) => buf.subarray(from, to).toString('latin1');
  // AAC in ADTS frames: the layer bits must be 00, which keeps MP3 (layer III) from matching here.
  if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return 'audio/aac';
  if (ascii(0, 4) === 'OggS') return oggCodec(buf);
  if (ascii(0, 4) === 'fLaC') return 'audio/flac';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
  if (ascii(0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (ascii(4, 8) === 'ftyp' && /^(M4A|mp42|isom|M4B)/.test(ascii(8, 12))) return 'audio/mp4';
  if (buf[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif';
  return null;
}

// Images are checked by their first bytes, videos by their container header. Used by the server fallback upload.
function matchesType(buf, type) {
  if (type.startsWith('image/')) return sniffType(buf) === type;
  if (type === 'video/mp4') return buf.length >= 12 && buf.subarray(4, 8).toString('latin1') === 'ftyp';
  if (type === 'video/webm') return buf.length >= 4 && buf.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  return false;
}

// Upload claims travel in a signed, expiring token, so the finish step cannot be aimed at another game or file.
function issueUploadToken(claims) {
  const body = Buffer.from(JSON.stringify({ ...claims, exp: Date.now() + UPLOAD_TOKEN_SECONDS * 1000 })).toString('base64url');
  return `${body}.${crypto.createHmac('sha256', envValue('ADMIN_SESSION_SECRET')).update('upload|' + body).digest('base64url')}`;
}

function readUploadToken(token) {
  const invalid = () => new HttpError(400, 'The upload is missing or invalid. Start it again.');
  const [body, signature] = String(token || '').split('.');
  if (!body || !signature) throw invalid();
  const expected = crypto.createHmac('sha256', envValue('ADMIN_SESSION_SECRET')).update('upload|' + body).digest('base64url');
  if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw invalid();
  let claims;
  try { claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (err) { throw invalid(); }
  if (!claims || !claims.exp || claims.exp < Date.now()) throw new HttpError(400, 'The upload link expired. Start the upload again.');
  return claims;
}

function newId(prefix) {
  return prefix + crypto.randomBytes(5).toString('hex');
}

function soundtrackOf(game) {
  if (!game.soundtrack || typeof game.soundtrack !== 'object') game.soundtrack = { folders: [], tracks: [] };
  game.soundtrack.folders = Array.isArray(game.soundtrack.folders) ? game.soundtrack.folders : [];
  game.soundtrack.tracks = Array.isArray(game.soundtrack.tracks) ? game.soundtrack.tracks : [];
  return game.soundtrack;
}

function publicTrack(track) {
  return {
    id: track.id, folderId: track.folderId || null, title: track.title, artist: track.artist || '', composer: track.composer || '',
    album: track.album || '', trackNumber: track.trackNumber ?? null, description: track.description || '',
    durationSeconds: track.durationSeconds ?? null, mimeType: track.mimeType, size: track.size, hasArtwork: Boolean(track.artworkKey), order: track.order || 0,
  };
}

function publicSoundtrack(game) {
  const st = soundtrackOf(game);
  return {
    folders: st.folders.map(folder => ({ id: folder.id, name: folder.name, parentId: folder.parentId || null, hasArtwork: Boolean(folder.artworkKey) })),
    tracks: st.tracks.slice().sort((a, b) => (a.order || 0) - (b.order || 0)).map(publicTrack),
  };
}

function findGame(data, ref) {
  const game = data.games.find(item => item.id === ref || item.slug === ref);
  if (!game) throw new HttpError(404, 'Game not found');
  return game;
}

function requireFolder(st, id) {
  const folder = st.folders.find(item => item.id === id);
  if (!folder) throw new HttpError(404, 'Folder not found');
  return folder;
}

function findTrack(st, id) {
  const track = st.tracks.find(item => item.id === id);
  if (!track) throw new HttpError(404, 'Track not found');
  return track;
}

// Folder ids from the root down to this folder, inclusive.
function ancestorsOf(st, folderId) {
  const chain = [];
  let id = folderId;
  while (id && chain.length <= MAX_FOLDER_DEPTH + 1) {
    const folder = st.folders.find(item => item.id === id);
    if (!folder) break;
    chain.unshift(folder.id);
    id = folder.parentId;
  }
  return chain;
}

function subtreeDepth(st, folderId) {
  const children = st.folders.filter(item => item.parentId === folderId);
  return 1 + (children.length ? Math.max(...children.map(child => subtreeDepth(st, child.id))) : 0);
}

function assertUniqueName(st, parentId, name, selfId) {
  const clash = st.folders.some(item => item.parentId === parentId && item.id !== selfId && item.name.toLowerCase() === name.toLowerCase());
  if (clash) throw new HttpError(409, 'A folder with this name already exists here');
}

function cleanTrackMeta(body, current) {
  const pick = (key, label, max, required = false) => (body[key] !== undefined ? cleanText(body[key], label, max, { required: false }) : (current[key] || ''));
  const title = body.title !== undefined ? cleanText(body.title, 'Title', 120) : (current.title || cleanText(null, 'Title', 120));
  let trackNumber = current.trackNumber ?? null;
  if (body.trackNumber !== undefined) {
    if (body.trackNumber === null || body.trackNumber === '') trackNumber = null;
    else {
      trackNumber = Number(body.trackNumber);
      if (!Number.isInteger(trackNumber) || trackNumber < 0 || trackNumber > 999) throw new HttpError(400, 'Track number must be 0 to 999');
    }
  }
  let durationSeconds = current.durationSeconds ?? null;
  if (body.durationSeconds !== undefined) {
    if (body.durationSeconds === null || body.durationSeconds === '') durationSeconds = null;
    else {
      durationSeconds = Number(body.durationSeconds);
      if (!Number.isFinite(durationSeconds) || durationSeconds < 0 || durationSeconds > 86400) throw new HttpError(400, 'Duration must be 0 to 86400 seconds');
    }
  }
  return {
    title, artist: pick('artist', 'Artist', 120), composer: pick('composer', 'Composer', 120), album: pick('album', 'Album', 120),
    description: pick('description', 'Description', 500), trackNumber, durationSeconds,
  };
}

// Checks what the browser actually sent: the stored size, and the real type from the first bytes.
async function verifyUploadedFile(claims, expectedKind) {
  if (!claims || claims.kind !== expectedKind) throw new HttpError(400, 'This upload is for a different kind of file');
  // Track audio lives on DBByte; artwork and everything else on Backblaze.
  const backend = expectedKind === 'track' ? audioStorage : storage;
  const head = await backend.headObject(claims.k);
  if (!head) throw new HttpError(409, 'The file was not uploaded yet. Try again.');
  if (head.contentLength && claims.s && head.contentLength !== claims.s) {
    // DBByte list sizes can lag; only enforce strict size on Backblaze.
    if (expectedKind !== 'track') {
      await backend.deleteFile(claims.k).catch(() => {});
      throw new HttpError(400, 'The uploaded file size does not match the declared size');
    }
  }
  if (expectedKind !== 'track') {
    const real = sniffType(await storage.readRange(claims.k, 96));
    if (real !== claims.t) {
      await storage.deleteFile(claims.k).catch(() => {});
      throw new HttpError(415, 'The file content does not match its type');
    }
  }
  return { key: claims.k, mimeType: claims.t, size: claims.s };
}

async function soundtrackApi({ req, res, method, body, gameRef, tail }) {
  const data = await loadDevlog();
  const game = findGame(data, gameRef);
  const st = soundtrackOf(game);
  const [kind, id, action] = tail;

  if (method === 'GET') {
    if (!kind) return res.status(200).json(publicSoundtrack(game));
    if (kind === 'folders' && id && action === 'artwork') {
      const folder = requireFolder(st, id);
      if (!folder.artworkKey) throw new HttpError(404, 'This folder has no cover');
      return res.status(200).json({ url: storage.presignGet(folder.artworkKey, STREAM_LINK_SECONDS), expiresIn: STREAM_LINK_SECONDS });
    }
    if (kind === 'tracks' && id && action === 'artwork') {
      const track = findTrack(st, id);
      if (!track.artworkKey) throw new HttpError(404, 'This track has no artwork');
      return res.status(200).json({ url: storage.presignGet(track.artworkKey, STREAM_LINK_SECONDS), expiresIn: STREAM_LINK_SECONDS });
    }
    if (kind === 'tracks' && id && action === 'stream') {
      const track = findTrack(st, id);
      // Same-origin proxy so <audio> is not blocked by DBByte CORS.
      const exp = Math.floor(Date.now() / 1000) + STREAM_LINK_SECONDS;
      const sig = crypto.createHmac('sha256', envValue('ADMIN_SESSION_SECRET'))
        .update(`audio|${track.key}|${exp}`).digest('base64url');
      const url = `/api/v1/audio-stream?name=${encodeURIComponent(track.key)}&exp=${exp}&sig=${sig}`;
      return res.status(200).json({
        url,
        expiresIn: STREAM_LINK_SECONDS,
        title: track.title,
        mimeType: track.mimeType || 'audio/mpeg',
        provider: 'dbbyte-proxy',
      });
    }
    throw new HttpError(404, 'Not found');
  }

  // Every change below needs the soundtrack permission.
  assertCan(req, 'soundtrack.manage');
  const save = async (action, detail) => {
    logActivity(data, action, detail);
    await saveDevlog(data);
  };

  if (kind === 'folders' && !id && method === 'POST') {
    if (st.folders.length >= MAX_FOLDERS) throw new HttpError(400, `A game can have up to ${MAX_FOLDERS} folders`);
    const name = cleanText(body.name, 'Folder name', 60);
    const parentId = body.parentId ? requireFolder(st, body.parentId).id : null;
    if ((parentId ? ancestorsOf(st, parentId).length : 0) + 1 > MAX_FOLDER_DEPTH) throw new HttpError(400, `Folders can be nested up to ${MAX_FOLDER_DEPTH} levels deep`);
    assertUniqueName(st, parentId, name, null);
    const folder = { id: newId('f'), name, parentId };
    st.folders.push(folder);
    await save('soundtrack.folder_created', `${game.name}: ${name}`);
    return res.status(201).json({ id: folder.id, name: folder.name, parentId });
  }

  if (kind === 'folders' && id && method === 'PATCH') {
    const folder = requireFolder(st, id);
    const name = body.name !== undefined ? cleanText(body.name, 'Folder name', 60) : folder.name;
    const parentId = body.parentId !== undefined ? (body.parentId || null) : folder.parentId;
    if (parentId) {
      requireFolder(st, parentId);
      if (ancestorsOf(st, parentId).includes(folder.id)) throw new HttpError(400, 'A folder cannot be moved inside itself');
    }
    if ((parentId ? ancestorsOf(st, parentId).length : 0) + subtreeDepth(st, folder.id) > MAX_FOLDER_DEPTH) {
      throw new HttpError(400, `Folders can be nested up to ${MAX_FOLDER_DEPTH} levels deep`);
    }
    assertUniqueName(st, parentId, name, folder.id);
    Object.assign(folder, { name, parentId });
    await save('soundtrack.folder_updated', `${game.name}: ${name}`);
    return res.status(200).json({ id: folder.id, name: folder.name, parentId: folder.parentId });
  }

  if (kind === 'folders' && id && action === 'artwork' && method === 'POST') {
    const folder = requireFolder(st, id);
    const claims = readUploadToken(body.uploadToken);
    if (claims.g !== game.id || claims.fid !== folder.id) throw new HttpError(400, 'This upload is for a different folder');
    const file = await verifyUploadedFile(claims, 'artwork');
    const previous = folder.artworkKey;
    folder.artworkKey = file.key;
    await save('soundtrack.folder_cover_set', `${game.name}: ${folder.name}`);
    if (previous) await storage.deleteFile(previous).catch(err => console.error('Could not remove old folder cover', err));
    return res.status(200).json({ id: folder.id, hasArtwork: true });
  }
  if (kind === 'folders' && id && method === 'DELETE') {
    const removed = requireFolder(st, id);
    if (st.folders.some(item => item.parentId === id) || st.tracks.some(item => item.folderId === id)) {
      throw new HttpError(409, 'Move or delete the tracks and subfolders first');
    }
    st.folders = st.folders.filter(item => item.id !== id);
    if (removed.artworkKey) await storage.deleteFile(removed.artworkKey).catch(err => console.error('Could not remove folder cover', err));
    await save('soundtrack.folder_deleted', game.name);
    return res.status(200).json({ deleted: id });
  }

  if (kind === 'uploads' && !id && method === 'POST') {
    const rule = SOUNDTRACK_UPLOADS[body.kind];
    if (!rule) throw new HttpError(400, 'Upload kind must be track or artwork');
    const name = safeMediaName(body.name);
    const ext = extensionOf(name);
    if (!rule.types[ext] || body.contentType !== rule.types[ext]) throw new HttpError(415, 'This file type is not allowed here');
    const size = Number(body.size);
    if (!Number.isInteger(size) || size < 1 || size > rule.maxBytes) throw new HttpError(413, 'This file is empty or too large');
    const key = `games/${game.id}/soundtrack/${rule.folder}/${crypto.randomUUID()}.${ext}`;
    const token = issueUploadToken({ g: game.id, k: key, kind: body.kind, t: body.contentType, s: size, tid: body.trackId || null, fid: body.folderId || null });
    // Both kinds go through this server, so the browser never calls storage directly and no bucket CORS rule is needed.
    // Track audio goes to DBByte, artwork to Backblaze. Each link is signed for this one key and size.
    const isTrack = body.kind === 'track';
    const proxy = isTrack ? 'dbbyte-put' : 'artwork-put';
    const prefix = isTrack ? 'dbput' : 'artput';
    const exp = Math.floor(Date.now() / 1000) + UPLOAD_LINK_SECONDS;
    const sig = crypto.createHmac('sha256', envValue('ADMIN_SESSION_SECRET')).update(`${prefix}|${key}|${size}|${exp}`).digest('base64url');
    return res.status(201).json({
      uploadUrl: `/api/v1/${proxy}?name=${encodeURIComponent(key)}&size=${size}&exp=${exp}&sig=${sig}`,
      method: 'PUT',
      headers: { 'Content-Type': body.contentType },
      uploadToken: token,
      expiresIn: UPLOAD_LINK_SECONDS,
      provider: isTrack ? 'dbbyte' : 'backblaze',
    });
  }

  if (kind === 'tracks' && !id && method === 'POST') {
    if (st.tracks.length >= MAX_TRACKS) throw new HttpError(400, `A game can have up to ${MAX_TRACKS} tracks`);
    const meta = cleanTrackMeta(body, {});
    const folderId = body.folderId ? requireFolder(st, body.folderId).id : null;
    const claims = readUploadToken(body.uploadToken);
    if (claims.g !== game.id) throw new HttpError(400, 'This upload belongs to another game');
    const file = await verifyUploadedFile(claims, 'track');
    const track = {
      id: newId('t'), folderId, ...meta, key: file.key, mimeType: file.mimeType, size: file.size, artworkKey: null,
      order: st.tracks.filter(item => (item.folderId || null) === folderId).length,
    };
    st.tracks.push(track);
    await save('soundtrack.track_added', `${game.name}: ${track.title}`);
    return res.status(201).json(publicTrack(track));
  }

  if (kind === 'tracks' && id === 'reorder' && method === 'POST') {
    const folderId = body.folderId ? requireFolder(st, body.folderId).id : null;
    const inFolder = st.tracks.filter(item => (item.folderId || null) === folderId);
    const order = Array.isArray(body.order) ? body.order : null;
    if (!order || order.length !== inFolder.length || new Set(order).size !== order.length || !order.every(tid => inFolder.some(item => item.id === tid))) {
      throw new HttpError(400, 'The new order must list every track in this folder exactly once');
    }
    order.forEach((tid, index) => { findTrack(st, tid).order = index; });
    await save('soundtrack.reordered', game.name);
    return res.status(200).json(publicSoundtrack(game).tracks);
  }

  if (kind === 'tracks' && id && action === 'replace' && method === 'POST') {
    const track = findTrack(st, id);
    const claims = readUploadToken(body.uploadToken);
    if (claims.g !== game.id || claims.tid !== track.id) throw new HttpError(400, 'This upload is for a different track');
    const file = await verifyUploadedFile(claims, 'track');
    const previous = track.key;
    Object.assign(track, { key: file.key, mimeType: file.mimeType, size: file.size, durationSeconds: cleanTrackMeta(body, track).durationSeconds });
    await save('soundtrack.track_replaced', `${game.name}: ${track.title}`);
    await audioStorage.deleteFile(previous).catch(err => console.error('Could not remove replaced audio file', err));
    return res.status(200).json(publicTrack(track));
  }

  if (kind === 'tracks' && id && action === 'artwork' && method === 'POST') {
    const track = findTrack(st, id);
    const claims = readUploadToken(body.uploadToken);
    if (claims.g !== game.id || claims.tid !== track.id) throw new HttpError(400, 'This upload is for a different track');
    const file = await verifyUploadedFile(claims, 'artwork');
    const previous = track.artworkKey;
    track.artworkKey = file.key;
    await save('soundtrack.artwork_set', `${game.name}: ${track.title}`);
    if (previous) await storage.deleteFile(previous).catch(err => console.error('Could not remove old artwork', err));
    return res.status(200).json(publicTrack(track));
  }

  if (kind === 'tracks' && id && !action && method === 'PATCH') {
    const track = findTrack(st, id);
    const meta = cleanTrackMeta(body, track);
    if (body.folderId !== undefined) {
      const target = body.folderId ? requireFolder(st, body.folderId).id : null;
      if (target !== (track.folderId || null)) {
        track.order = st.tracks.filter(item => (item.folderId || null) === target).length;
        track.folderId = target;
      }
    }
    Object.assign(track, meta);
    await save('soundtrack.track_updated', `${game.name}: ${track.title}`);
    return res.status(200).json(publicTrack(track));
  }

  if (kind === 'tracks' && id && !action && method === 'DELETE') {
    const track = findTrack(st, id);
    st.tracks = st.tracks.filter(item => item.id !== id);
    await save('soundtrack.track_deleted', `${game.name}: ${track.title}`);
    await audioStorage.deleteFile(track.key).catch(err => console.error('Could not remove track file', err));
    if (track.artworkKey) await storage.deleteFile(track.artworkKey).catch(err => console.error('Could not remove artwork', err));
    return res.status(200).json({ deleted: id });
  }

  if (method !== 'GET' && !['POST', 'PATCH', 'DELETE'].includes(method)) return methodNotAllowed(res, 'GET, POST, PATCH, DELETE');
  throw new HttpError(404, 'Not found');
}

// ---------- Versioned API: /api/v1/... (see vercel.json rewrite) ----------
async function v1Route({ req, res, method, query, body, rawBody }) {
  const parts = String(query.path || '').split('/').filter(Boolean);
  const input = body && typeof body === 'object' ? body : {};
  try {
    if (parts.length === 1 && parts[0] === 'health') {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      return res.status(200).json({ status: 'ok', api: 'v1', time: new Date().toISOString() });
    }
    // ----- Member namespace: Bearer identity, ownership enforced server-side -----
    if (parts[0] === 'member') {
      const memberUser = await requireMember(req);
      if (parts.length === 2 && parts[1] === 'me') {
        if (method !== 'GET') return methodNotAllowed(res, 'GET');
        return res.status(200).json({
          id: memberUser.id,
          email: memberUser.email || null,
          displayName: memberUser.displayName || null,
          roles: memberUser.roles || [],
          createdAt: memberUser.createdAt || null,
        });
      }
      if (parts.length === 2 && parts[1] === 'applications') {
        if (method !== 'GET') return methodNotAllowed(res, 'GET');
        const data = await loadDevlog();
        const apps = (data.applications || []).filter(app => app.memberId === memberUser.id || app.userId === memberUser.id || app.email === memberUser.email);
        return res.status(200).json({
          applications: apps.map(app => ({
            id: app.id,
            status: app.status,
            createdAt: app.createdAt || app.at || null,
            updatedAt: app.updatedAt || null,
          })),
        });
      }
      if (parts.length === 3 && parts[1] === 'applications') {
        if (method !== 'GET') return methodNotAllowed(res, 'GET');
        const data = await loadDevlog();
        const app = (data.applications || []).find(a => a.id === parts[2]);
        if (!app) throw new HttpError(404, 'Application not found');
        const owns = app.memberId === memberUser.id || app.userId === memberUser.id || app.email === memberUser.email;
        if (!owns) throw new HttpError(403, 'Not allowed');
        return res.status(200).json({
          id: app.id,
          status: app.status,
          createdAt: app.createdAt || app.at || null,
          updatedAt: app.updatedAt || null,
          roles: app.roles || [],
        });
      }
      throw new HttpError(404, 'Not found');
    }
    // ----- Admin namespace: session or staff token + permission -----
    if (parts[0] === 'admin' && parts.length === 2 && parts[1] === 'me') {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      const user = auth.user(req);
      if (!user) throw new HttpError(401, 'Sign in required');
      return res.status(200).json({ role: user.role, permissions: user.permissions });
    }
    if (parts.length === 1 && parts[0] === 'stats') {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      const data = await loadDevlog();
      const summary = await statsSummary();
      res.setHeader('Cache-Control', 'public, max-age=30');
      return res.status(200).json({ ...summary, teamSize: Array.isArray(data.team) ? data.team.length : 0 });
    }
    if (parts.length === 1 && parts[0] === 'me') {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      const user = auth.user(req);
      return res.status(200).json(user ? { role: user.role, permissions: user.permissions } : { role: null, permissions: [] });
    }
    if (parts[0] === 'admin' && parts.length === 2 && parts[1] === 'roles') {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      assertCan(req, 'users.manage');
      return res.status(200).json({ roles: ROLES });
    }
    if (parts[0] === 'admin' && parts.length === 2 && parts[1] === 'audit') {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      assertCan(req, 'logs.view');
      const data = await loadDevlog();
      return res.status(200).json({ entries: (data.activity || []).slice(0, 100) });
    }
    if (parts.length === 1 && parts[0] === 'games') {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      const data = await loadDevlog();
      return res.status(200).json({
        games: data.games.map(game => {
          const sound = publicSoundtrack(game);
          return { id: game.id, slug: game.slug, name: game.name, status: game.status, release: game.release || null,
            soundtrack: { folders: sound.folders.length, tracks: sound.tracks.length } };
        }),
      });
    }
    if (parts[0] === 'admin' && parts[1] === 'storage' && parts.length === 2) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      assertCan(req, 'media.manage');
      const [b2, db] = await Promise.all([
        storage.checkAccess(req.headers.host ? `https://${req.headers.host}` : ''),
        audioStorage.checkAccess(),
      ]);
      return res.status(200).json({
        ok: Boolean(b2.ok),
        backblaze: b2,
        dbbyte: db,
        message: b2.ok
          ? (db.ok ? 'Backblaze (site data) and DBByte (soundtrack audio) are connected.' : 'Backblaze is connected. DBByte soundtrack bucket: ' + (db.message || 'not ready'))
          : (b2.message || 'Backblaze is not connected.'),
        config: b2.config,
      });
    }
    // Proxy PUT of soundtrack audio into DBByte. Client never holds DBBYTE_API_KEY.
    if (parts.length === 1 && (parts[0] === 'dbbyte-put' || parts[0] === 'artwork-put')) {
      if (method !== 'PUT' && method !== 'POST') return methodNotAllowed(res, 'PUT, POST');
      assertCan(req, 'soundtrack.manage');
      const name = String(query.name || '');
      const size = Number(query.size || 0);
      const exp = Number(query.exp || 0);
      const sig = String(query.sig || '');
      const expected = crypto.createHmac('sha256', envValue('ADMIN_SESSION_SECRET'))
        .update(`${parts[0] === 'artwork-put' ? 'artput' : 'dbput'}|${name}|${size}|${exp}`).digest('base64url');
      if (!name || !exp || exp * 1000 < Date.now() || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
        throw new HttpError(403, 'Upload link is invalid or expired');
      }
      const raw = rawBody || req.rawBody || body;
      const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw || []);
      if (!buffer.length) throw new HttpError(400, 'Empty upload body');
      if (size && buffer.length !== size) throw new HttpError(400, 'Uploaded size does not match');
      const type = req.headers['content-type'] || 'application/octet-stream';
      const allowedTypes = parts[0] === 'artwork-put' ? IMAGES : AUDIO;
      if (allowedTypes[extensionOf(name)] !== type) throw new HttpError(415, 'This file type is not allowed for this upload');
      if (parts[0] === 'artwork-put') {
        await storage.uploadBytes(name, buffer, type);
        return res.status(200).json({ ok: true, key: name, size: buffer.length, provider: 'backblaze' });
      }
      await audioStorage.uploadNamed(name, buffer, type);
      return res.status(200).json({ ok: true, key: name, size: buffer.length, provider: 'dbbyte' });
    }
    // Public audio stream proxy (signed). Avoids browser CORS issues with api.dbbyte.com.
    if (parts.length === 1 && parts[0] === 'audio-stream') {
      if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, 'GET, HEAD');
      const name = String(query.name || '');
      const exp = Number(query.exp || 0);
      const sig = String(query.sig || '');
      const expected = crypto.createHmac('sha256', envValue('ADMIN_SESSION_SECRET'))
        .update(`audio|${name}|${exp}`).digest('base64url');
      if (!name || !exp || exp * 1000 < Date.now() || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
        throw new HttpError(403, 'Stream link is invalid or expired');
      }
      const range = req.headers.range || req.headers.Range;
      // Prefer DBByte (new soundtrack audio). Fall back to Backblaze for tracks uploaded before the split.
      let upstream = null;
      let from = 'dbbyte';
      try {
        if (dbbyteKey()) {
          upstream = await dbbyteCall('GET', dbbyteObjectPath('download', name), {
            headers: range ? { Range: range } : {},
          });
        }
      } catch (err) {
        console.error('DBByte stream network error', err);
      }
      if (!upstream || upstream.status === 404 || (!upstream.ok && upstream.status !== 206)) {
        from = 'backblaze';
        try {
          upstream = await s3Request('GET', name, range ? { range } : {});
        } catch (err) {
          console.error('B2 stream error', err);
          throw new HttpError(502, 'Could not read the track from storage');
        }
      }
      if (!upstream || (upstream.status === 404)) throw new HttpError(404, 'Track file not found');
      if (!upstream.ok && upstream.status !== 206) {
        console.error('Stream failed', from, upstream.status);
        throw new HttpError(502, 'Could not read the track from storage');
      }
      // The type comes from the file name, never from what the uploader sent, so this proxy only ever serves audio.
      const contentType = AUDIO[extensionOf(name)] || 'audio/mpeg';
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'private, max-age=120');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('X-Audio-Source', from);
      const len = upstream.headers.get('content-length');
      if (len) res.setHeader('Content-Length', len);
      const cr = upstream.headers.get('content-range');
      if (cr) res.setHeader('Content-Range', cr);
      res.status(upstream.status === 206 ? 206 : 200);
      if (method === 'HEAD') return res.end();
      const buf = Buffer.from(await upstream.arrayBuffer());
      return res.end(buf);
    }
    if (parts[0] === 'config' && parts.length === 1) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      requireSupabase();
      return res.status(200).json({ supabaseUrl: supabaseBase(), publishableKey: envValue('SUPABASE_PUBLISHABLE_KEY'), providers: ['email', 'google', 'discord'] });
    }
    if (parts[0] === 'auth' && parts[1] === 'session' && parts.length === 2) {
      if (method === 'DELETE') {
        clearSessionCookie(res);
        return res.status(200).json({ signedIn: false });
      }
      if (method !== 'POST') return methodNotAllowed(res, 'POST, DELETE');
      requireSupabase();
      if (tooManyAttempts(req)) throw new HttpError(429, 'Too many attempts. Please wait 15 minutes and try again.');
      const payload = await verifySupabaseToken(input.accessToken);
      if (!payload) {
        recordFailure(req);
        throw new HttpError(401, 'Sign in again');
      }
      await recordAccount(payload.sub).catch(err => console.error('account count failed', err));
      const role = staffRoleFrom(payload);
      if (!role) return res.status(200).json({ signedIn: true, staff: false });
      setSessionCookie(res, role);
      return res.status(200).json({ signedIn: true, staff: true, role, permissions: ROLES[role] });
    }
    if (parts[0] === 'oauth' && parts[1] === 'request' && parts.length === 2) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      requireSupabase();
      const { client, scope } = await checkAuthorizeRequest(query);
      return res.status(200).json({ client: { id: client.client_id, name: client.name }, scope, scopeLabel: SCOPES[scope] });
    }
    if (parts[0] === 'oauth' && parts[1] === 'consent' && parts.length === 2) {
      if (method !== 'POST') return methodNotAllowed(res, 'POST');
      requireSupabase();
      const payload = await verifySupabaseToken(input.accessToken);
      if (!payload) throw new HttpError(401, 'Sign in to link your account');
      await recordAccount(payload.sub).catch(err => console.error('account count failed', err));
      const params = {
        client_id: input.client_id, redirect_uri: input.redirect_uri, state: input.state,
        code_challenge: input.code_challenge, code_challenge_method: input.code_challenge_method, scope: input.scope,
      };
      const { client, scope } = await checkAuthorizeRequest(params);
      const back = new URL(params.redirect_uri);
      if (input.approve !== true) {
        back.searchParams.set('error', 'access_denied');
        back.searchParams.set('state', params.state);
        return res.status(200).json({ redirect: back.toString() });
      }
      const code = b64url(crypto.randomBytes(32));
      await supabaseRest('oauth_codes', {
        method: 'POST', prefer: 'return=minimal',
        body: {
          code_hash: sha256(code), client_id: client.client_id, user_id: payload.sub, redirect_uri: params.redirect_uri,
          code_challenge: params.code_challenge, scope, used: false,
          expires_at: new Date(Date.now() + OAUTH_CODE_SECONDS * 1000).toISOString(),
        },
      });
      await supabaseRest('game_links', {
        method: 'POST', query: 'on_conflict=user_id,client_id', prefer: 'resolution=merge-duplicates,return=minimal',
        body: { user_id: payload.sub, client_id: client.client_id },
      });
      back.searchParams.set('code', code);
      back.searchParams.set('state', params.state);
      return res.status(200).json({ redirect: back.toString() });
    }
    if (parts[0] === 'oauth' && parts[1] === 'token' && parts.length === 2) {
      if (method !== 'POST') return methodNotAllowed(res, 'POST');
      requireSupabase();
      if (tooManyAttempts(req)) throw new HttpError(429, 'Too many attempts. Please wait 15 minutes and try again.');
      if (input.grant_type !== 'authorization_code' || typeof input.code !== 'string' || !isVerifier(input.code_verifier)) {
        throw new HttpError(400, 'Invalid token request');
      }
      // Consumed in one step: the row is updated only while it is unused and not expired, so a code works once.
      const rows = await supabaseRest('oauth_codes', {
        method: 'PATCH', prefer: 'return=representation', body: { used: true },
        query: `code_hash=eq.${sha256(input.code)}&used=eq.false&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=*`,
      });
      const row = rows && rows[0];
      const challenge = b64url(crypto.createHash('sha256').update(String(input.code_verifier)).digest());
      const pkceOk = Boolean(row) && challenge.length === row.code_challenge.length
        && crypto.timingSafeEqual(Buffer.from(challenge), Buffer.from(row.code_challenge));
      if (!row || row.client_id !== input.client_id || row.redirect_uri !== input.redirect_uri || !pkceOk) {
        recordFailure(req);
        return res.status(400).json({ error: { code: 'invalid_grant', message: 'The authorization code is invalid or has expired' } });
      }
      const token = issueGameToken({ sub: row.user_id, client: row.client_id, scope: row.scope });
      return res.status(200).json({ access_token: token, token_type: 'Bearer', expires_in: GAME_TOKEN_SECONDS, scope: row.scope });
    }
    if (parts[0] === 'oauth' && parts[1] === 'me' && parts.length === 2) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      const claims = readGameToken(bearerOf(req));
      if (!claims) throw new HttpError(401, 'Connect the account again');
      const link = await supabaseRest('game_links', { query: `user_id=eq.${encodeURIComponent(claims.sub)}&client_id=eq.${encodeURIComponent(claims.client)}&select=client_id` });
      if (!Array.isArray(link) || !link.length) throw new HttpError(401, 'Connect the account again');
      return res.status(200).json({ sub: claims.sub, client: claims.client, scope: claims.scope, linked: true });
    }
    if (parts[0] === 'admin' && parts[1] === 'game-clients' && parts.length === 2) {
      if (method !== 'POST') return methodNotAllowed(res, 'POST');
      assertCan(req, 'users.manage');
      const clientId = String(input.client_id || '');
      if (!CLIENT_ID_PATTERN.test(clientId)) throw new HttpError(400, 'Client ID: 3 to 64 lowercase letters, numbers or dashes');
      const name = cleanText(input.name, 'Game name', 80);
      const uris = Array.isArray(input.redirect_uris) ? [...new Set(input.redirect_uris.map(String))] : [];
      if (!uris.length || uris.length > 5 || !uris.every(validRedirectUri)) {
        throw new HttpError(400, 'Redirect addresses must be https (or http on localhost), with no fragment, up to 5');
      }
      await supabaseRest('game_clients', { method: 'POST', prefer: 'return=minimal', body: { client_id: clientId, name, redirect_uris: uris } });
      return res.status(201).json({ client_id: clientId, name, redirect_uris: uris });
    }
    if (parts[0] === 'games' && parts.length === 3 && parts[2] === 'archive') {
      if (method !== 'POST') return methodNotAllowed(res, 'POST');
      assertCan(req, 'games.edit');
      const data = await loadDevlog();
      const game = findGame(data, parts[1]);
      game.archived = input.archived === true;
      game.archiveNote = game.archived ? cleanText(input.note || 'Development paused', 'Note', 200, { required: false }) : '';
      logActivity(data, game.archived ? 'game.archived' : 'game.restored', game.name);
      await saveDevlog(data);
      return res.status(200).json({ id: game.id, archived: game.archived, archiveNote: game.archiveNote });
    }
    if (parts[0] === 'games' && parts[2] === 'soundtrack' && parts.length >= 3) {
      return await soundtrackApi({ req, res, method, body, gameRef: parts[1], tail: parts.slice(3) });
    }
    if (parts[0] === 'account') return await accountApi({ req, res, method, parts });
    throw new HttpError(404, 'Not found');
  } catch (err) {
    if (!(err instanceof HttpError)) console.error(err);
    const missing = !(err instanceof HttpError) && /^Missing /.test(String(err.message));
    const status = err instanceof HttpError ? err.status : (missing ? 503 : 500);
    return res.status(status).json({ error: { code: V1_CODES[status] || 'internal_error', message: err instanceof HttpError || missing ? err.message : 'Something went wrong' } });
  }
}

// Public counters live in data/stats.json on Backblaze, separate from the main site database.
const VISIT_WINDOW_MS = 5 * 60 * 1000;
const visitAttempts = new Map();
function visitAllowed(req) {
  const key = clientKey(req);
  const now = Date.now();
  const last = visitAttempts.get(key) || 0;
  if (now - last < VISIT_WINDOW_MS) return false;
  visitAttempts.set(key, now);
  if (visitAttempts.size > 20000) visitAttempts.clear();
  return true;
}
const STATS_FILE = 'data/stats.json';
const VISIT_BOT = /bot|crawl|spider|slurp|preview|monitor|curl|wget|python|headless|lighthouse|facebookexternalhit/i;
async function readStats() {
  const stored = (await storage.readJson(STATS_FILE)) || {};
  return {
    since: stored.since || new Date().toISOString(),
    visits: Number(stored.visits) || 0,
    accounts: Number(stored.accounts) || 0,
    days: stored.days && typeof stored.days === 'object' ? stored.days : {},
    accountIds: Array.isArray(stored.accountIds) ? stored.accountIds : [],
  };
}
async function statsSummary() {
  const stats = await readStats();
  const dateOf = offset => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
  const days = Array.from({ length: 30 }, (_, index) => { const date = dateOf(29 - index); return { date, visits: stats.days[date] || 0 }; });
  const sum = count => days.slice(-count).reduce((total, day) => total + day.visits, 0);
  return { visits: stats.visits, accounts: stats.accounts, today: days[29].visits, last7Days: sum(7), last30Days: sum(30), days, since: stats.since };
}
async function recordAccount(userId) {
  if (!userId) return;
  const stats = await readStats();
  const id = sha256('account|' + String(userId));
  if (stats.accountIds.includes(id)) return;
  stats.accountIds.push(id);
  stats.accounts += 1;
  stats.accountIds = stats.accountIds.slice(-100000);
  await storage.uploadBytes(STATS_FILE, JSON.stringify(stats), 'application/json');
}
async function visitRoute({ req, res, method }) {
  res.setHeader('Cache-Control', 'no-store');
  if (method === 'GET') return res.status(200).json(await statsSummary());
  if (method !== 'POST') return methodNotAllowed(res, 'GET, POST');
  const agent = String(req.headers['user-agent'] || '');
  const day = new Date().toISOString().slice(0, 10);
  // One counted visit per client per calendar day (bots skipped).
  const dayKey = clientKey(req) + '|' + day;
  let counted = false;
  if (agent && !VISIT_BOT.test(agent) && !visitAttempts.has(dayKey)) {
    visitAttempts.set(dayKey, Date.now());
    if (visitAttempts.size > 30000) {
      // drop oldest-ish by clearing when huge
      visitAttempts.clear();
      visitAttempts.set(dayKey, Date.now());
    }
    try {
      const stats = await readStats();
      stats.visits += 1;
      stats.days[day] = (stats.days[day] || 0) + 1;
      stats.days = Object.fromEntries(Object.entries(stats.days).sort().slice(-400));
      if (!stats.since) stats.since = new Date().toISOString();
      await storage.uploadBytes(STATS_FILE, JSON.stringify(stats), 'application/json');
      counted = true;
    } catch (err) {
      visitAttempts.delete(dayKey);
      console.error('visit write failed', err);
    }
  }
  return res.status(200).json({ ok: true, counted, ...(await statsSummary()) });
}

// Public health / status endpoint. No secrets, useful for uptime monitors and the site itself.
async function statusRoute({ res, method }) {
  if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, 'GET, HEAD');
  const started = Date.now();
  let storageOk = false;
  let storageLatency = null;
  try {
    // Lightweight existence check — does not list or download large data.
    // Null = object missing (fine for fresh bucket); throw = real storage failure.
    let head = await storage.headObject(FILE);
    if (head === null) head = await storage.headObject(LEGACY_FILE);
    storageOk = true;
    storageLatency = Date.now() - started;
  } catch (err) {
    storageLatency = Date.now() - started;
  }
  const configOk = !configError();
  const body = {
    ok: configOk && storageOk,
    service: 'monocross-studios',
    version: '1.0',
    time: new Date().toISOString(),
    uptime: typeof process.uptime === 'function' ? Math.floor(process.uptime()) : null,
    checks: {
      config: configOk ? 'ok' : 'missing_env',
      storage: storageOk ? 'ok' : 'error',
      storageLatencyMs: storageLatency,
    },
  };
  res.setHeader('Cache-Control', 'public, max-age=15, s-maxage=30');
  return res.status(body.ok ? 200 : 503).json(body);
}

const ROUTES = {
  session: sessionRoute,
  devlog: devlogRoute,
  embed: embedRoute,
  studio: studioRoute,
  apply: applyRoute,
  applications: applicationsRoute,
  popups: popupsRoute,
  team: teamRoute,
  status: statusRoute,
  site: siteRoute,
  visit: visitRoute,
  v1: v1Route,
  media: mediaRoute,
  activity: activityRoute,
  games: gamesRoute,
  ads: adsRoute,
  updates: updatesRoute,
  'upload-url': uploadUrlRoute,
  'upload-file': uploadFileRoute,
  employees: employeesRoute,
  employee: employeeRoute,
  'employee-files': employeeFilesRoute,
  'employee-file-url': employeeFileUrlRoute,
  'employee-file-delete': employeeFileDeleteRoute,
};

async function handler(req, res) {
  const route = String((req.query && req.query.route) || '');
  const run = ROUTES[route];
  if (!run) return res.status(404).json({ error: 'Not found' });
  // Defence in depth against cross-site writes: a browser sends Origin on writes, and it must be this site.
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin) {
    let sameSite = false;
    try { sameSite = new URL(req.headers.origin).host === req.headers.host; } catch (err) { sameSite = false; }
    if (!sameSite) return res.status(403).json({ error: 'Cross-site request refused' });
  }
  if (!PUBLIC_ROUTES.has(route)) res.setHeader('Cache-Control', 'no-store');
  try {
    const isUpload = route === 'upload-file' || (route === 'v1' && ['dbbyte-put', 'artwork-put'].includes(String((req.query || {}).path || '')));
    const buffer = await readBody(req, isUpload ? SERVER_UPLOAD_MAX + 1 : JSON_MAX);
    const body = isUpload ? {} : parseJson(buffer);
    return await run({ req, res, method: req.method, query: req.query || {}, body, rawBody: buffer });
  } catch (err) {
    if (!(err instanceof HttpError)) console.error(err);
    if (!(err instanceof HttpError) && /^Missing /.test(String(err.message))) return res.status(503).json({ error: err.message });
    return res.status(err.status || 500).json({ error: err instanceof HttpError ? err.message : 'Something went wrong' });
  }
}

module.exports = handler;
// Vercel must not parse bodies: the handler reads them itself (raw bytes for uploads, JSON otherwise).
module.exports.config = { api: { bodyParser: false } };
// Used by the tests to swap in a fake bucket and admin check.
module.exports.__storage = storage;
module.exports.__auth = auth;
module.exports.__sniffType = sniffType;
module.exports.__matchesType = matchesType;
module.exports.__supabase = SUPABASE_HOOKS;
module.exports.__verifyForTest = verifySupabaseToken;
module.exports.__sigv4 = sigv4;
