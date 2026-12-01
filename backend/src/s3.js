'use strict';
// Backup storage S3: AWS S3 or any compatible storage (MinIO, Garage, Ceph, Backblaze B2, Wasabi, Hetzner, Cloudflare R2, ...).
// Requests are signed with AWS Signature Version 4; no SDK needed. The queue is in backup.js.
// The secret key is stored encrypted in the database or comes from PHOTOBOX_S3_SECRET_KEY. It is never returned.

const crypto = require('crypto');
const fs = require('fs');
const settings = require('./settings');
const backup = require('./backup');
const box = require('./secretbox');
const { filePath } = require('./images');

const TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 120_000;
const PURPOSE = 'photobox-s3';
const DEFAULTS = { endpoint: '', region: 'us-east-1', bucket: '', prefix: '', accessKeyId: '', secretAccessKey: '', pathStyle: true, dayFolders: true };

// ---------- Settings ----------
const raw = () => ({ ...DEFAULTS, ...(settings.get('s3') || {}) });
const envSecret = () => process.env.PHOTOBOX_S3_SECRET_KEY || '';
// nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
const secret = (c = raw()) => envSecret() || box.open(c.secretAccessKey, PURPOSE);

function view() {
  const c = raw();
  const b = backup.conf();
  return {
    enabled: b.enabled && b.provider === 's3', endpoint: c.endpoint, region: c.region, bucket: c.bucket, prefix: c.prefix, accessKeyId: c.accessKeyId,
    pathStyle: c.pathStyle !== false, dayFolders: c.dayFolders !== false, secretSet: !!secret(c), secretFromEnv: !!envSecret(),
  };
}

function cleanEndpoint(v) {
  const t = String(v || '').trim();
  if (!t) return '';
  let u;
  try { u = new URL(t); } catch { throw new Error('That is not a valid address. Example: https://s3.eu-central-1.amazonaws.com'); }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The S3 storage must be reachable via https://.');
  if (u.username || u.password || u.search || u.hash) throw new Error('Please enter only the address, without credentials or parameters.');
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

function cleanPrefix(v) {
  const parts = String(v || '').split('/').map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (p === '.' || p === '..' || /[\\\u0000-\u001f]/.test(p) || p.length > 200) throw new Error('Invalid folder name.');
  }
  if (parts.length > 12) throw new Error('The folder path is too deep.');
  return parts.join('/');
}

function save(patch) {
  const b = patch || {};
  const next = { ...raw() };
  if (b.endpoint !== undefined) next.endpoint = cleanEndpoint(b.endpoint);
  if (b.region !== undefined) {
    next.region = String(b.region).trim().toLowerCase() || DEFAULTS.region;
    if (!/^[a-z0-9-]{1,40}$/.test(next.region)) throw new Error('Invalid region. Example: eu-central-1');
  }
  if (b.bucket !== undefined) {
    next.bucket = String(b.bucket).trim();
    if (next.bucket && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(next.bucket)) throw new Error('Invalid bucket name (3 to 63 characters: lowercase letters, digits, dots, hyphens).');
  }
  if (b.prefix !== undefined) next.prefix = cleanPrefix(b.prefix);
  if (b.accessKeyId !== undefined) {
    next.accessKeyId = String(b.accessKeyId).trim();
    if (next.accessKeyId && !/^[\x21-\x7e]{1,128}$/.test(next.accessKeyId)) throw new Error('Invalid access key.');
  }
  if (b.pathStyle !== undefined) next.pathStyle = !!b.pathStyle;
  if (b.dayFolders !== undefined) next.dayFolders = !!b.dayFolders;
  // Empty field = unchanged. Removing works explicitly via clearSecret.
  // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
  // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
  const newSecret = typeof b.secretAccessKey === 'string' ? b.secretAccessKey.trim() : '';
  // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
  if (newSecret) next.secretAccessKey = box.seal(newSecret.slice(0, 300), PURPOSE);
  if (b.clearSecret) next.secretAccessKey = '';
  settings.setInternal('s3', next);
  if (b.enabled === true) backup.setConf({ enabled: true, provider: 's3' });
  else if (b.enabled === false && backup.conf().provider === 's3') backup.setConf({ enabled: false });
  return view();
}

const ready = (c = raw()) => !!(c.endpoint && c.bucket && c.accessKeyId && secret(c));

// ---------- Signature Version 4 ----------
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
// S3 encodes everything except unreserved characters; "/" stays in the path
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encKey = (key) => key.split('/').map(enc).join('/');

// Returns the headers for a signed request. `url` is a URL object, `body` a Buffer or string.
function signRequest({ method, url, region, accessKeyId, secretAccessKey, headers = {}, body = '', date = new Date() }) {
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256(body);
  const all = { ...headers, host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const names = Object.keys(all).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const query = [...url.searchParams.entries()].map(([k, v]) => [enc(k), enc(v)]).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const canonical = [method, url.pathname || '/', query, names.map((n) => `${n}:${lower[n]}\n`).join(''), names.join(';'), payloadHash].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
  const key = hmac(hmac(hmac(hmac('AWS4' + secretAccessKey, day), region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  const out = { ...headers, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  out.Authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
  return out;
}

// Address of an object: path style (endpoint/bucket/key) or virtual host (bucket.endpoint/key)
function objectUrl(c, key) {
  const u = new URL(c.endpoint);
  const base = u.pathname.replace(/\/+$/, '');
  if (c.pathStyle !== false) return new URL(`${u.origin}${base}/${enc(c.bucket)}/${encKey(key)}`);
  return new URL(`${u.protocol}//${c.bucket}.${u.host}${base}/${encKey(key)}`);
}

function target(c = raw()) {
  if (!c.endpoint || !c.bucket) throw new Error('Please enter address and bucket.');
  if (!c.accessKeyId || !secret(c)) throw new Error('Please enter access key and secret key.');
  return { c, secretAccessKey: secret(c) };
}

// S3 errors come as XML with a code
function explain(status, text) {
  const code = (/<Code>([^<]{1,80})<\/Code>/.exec(String(text || '')) || [])[1] || '';
  if (code === 'NoSuchBucket') return 'Bucket not found.';
  if (code === 'InvalidAccessKeyId') return 'Unknown access key.';
  if (code === 'SignatureDoesNotMatch') return 'Sign-in refused. Check the secret key.';
  if (code === 'AuthorizationHeaderMalformed' || code === 'PermanentRedirect' || status === 301) return 'Wrong region or address for this bucket.';
  if (code === 'AccessDenied' || status === 403) return 'Access denied. Check the permissions of the access key for this bucket.';
  if (code === 'RequestTimeTooSkewed') return 'The clock of the Photobox is off. Check the time on the server.';
  if (status === 404) return 'Bucket not found.';
  if (status >= 300 && status < 400) return 'The S3 storage redirects. Check the address and "path style".';
  if (status === 429 || code === 'SlowDown') return 'The S3 storage is throttling because of too many requests. Try again later.';
  return `The S3 storage reports an error (${code || status}).`;
}

async function put(t, key, body, type, timeout = TIMEOUT_MS) {
  const url = objectUrl(t.c, key);
  const headers = signRequest({ method: 'PUT', url, region: t.c.region, accessKeyId: t.c.accessKeyId, secretAccessKey: t.secretAccessKey, body, headers: { 'Content-Type': type } });
  let res;
  try {
    res = await fetch(url, { method: 'PUT', body, redirect: 'manual', signal: AbortSignal.timeout(timeout), headers: { ...headers, 'User-Agent': 'Photobox' } });
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') throw new Error('The S3 storage does not answer (timeout).');
    throw new Error('The S3 storage is not reachable. Check the address and the internet connection.');
  }
  if (res.status !== 200 && res.status !== 201 && res.status !== 204) throw new Error(explain(res.status, await res.text().catch(() => '')));
  return url;
}

// Test: write a small file into the folder (upload-only keys may not list or read)
async function test() {
  const t = target();
  const key = [t.c.prefix, '.photobox-check'].filter(Boolean).join('/');
  await put(t, key, `Photobox write test ${new Date().toISOString()}\n`, 'text/plain');
  return { ok: true, text: `Upload works: bucket ${t.c.bucket}.` };
}

async function upload(t, photo, party) {
  const src = filePath(photo.id, 'orig');
  if (!fs.existsSync(src)) throw Object.assign(new Error('The file is missing on the Photobox.'), { permanent: true });
  const { dir, file } = backup.remotePath({ folder: t.c.prefix, dayFolders: t.c.dayFolders }, photo, party);
  const key = dir ? `${dir}/${file}` : file;
  await put(t, key, await fs.promises.readFile(src), 'image/jpeg', UPLOAD_TIMEOUT_MS);
  return key;
}

backup.register({ id: 's3', label: 'S3 storage', ready: () => ready(), target: () => target(), upload });

module.exports = { view, save, test, ready, raw, signRequest, objectUrl, cleanEndpoint, cleanPrefix, explain };
