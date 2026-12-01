'use strict';
// Backup to S3: signature (AWS test vectors), settings, upload through the shared queue, switching storage.
// A small S3 server inside the test checks the signature; nothing goes to the internet.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const sharp = require('sharp');

process.env.PHOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'photobox-s3-'));
delete process.env.PHOTOBOX_S3_SECRET_KEY;
const settings = require('../src/settings');
const s3 = require('../src/s3');
const nc = require('../src/nextcloud');
const backup = require('../src/backup');
const features = require('../src/features');
const legal = require('../src/legal');
const images = require('../src/images');
const { db, now, newId, activeParty } = require('../src/db');

// Keys only for this run
const KEY_ID = 'PBTEST' + crypto.randomBytes(6).toString('hex').toUpperCase();
const SECRET = crypto.randomBytes(24).toString('base64url');
const store = { objects: new Map(), fail: 0, bad: 0 };

// Check the signature like S3 does: compute it again from the received request
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    const send = (code, xml = '') => { res.writeHead(code, { 'Content-Type': 'application/xml' }); res.end(xml); };
    const err = (code, c) => send(code, `<?xml version="1.0"?><Error><Code>${c}</Code><Message>x</Message></Error>`);
    const auth = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(req.headers.authorization || '');
    if (!auth) return err(403, 'AccessDenied');
    if (auth[1] !== KEY_ID) return err(403, 'InvalidAccessKeyId');
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (crypto.createHash('sha256').update(body).digest('hex') !== req.headers['x-amz-content-sha256']) return err(400, 'XAmzContentSHA256Mismatch');
    const signed = {};
    for (const h of auth[4].split(';')) signed[h] = req.headers[h];
    delete signed.host;
    delete signed['x-amz-content-sha256'];
    delete signed['x-amz-date'];
    const date = new Date(req.headers['x-amz-date'].replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
    const want = s3.signRequest({ method: req.method, url, region: auth[3], accessKeyId: KEY_ID, secretAccessKey: SECRET, headers: signed, body, date });
    if (want.Authorization !== req.headers.authorization) return err(403, 'SignatureDoesNotMatch');
    if (auth[3] !== 'eu-central-1') return err(400, 'AuthorizationHeaderMalformed');
    const [, bucket, ...rest] = url.pathname.split('/');
    if (bucket !== 'party-photos') return err(404, 'NoSuchBucket');
    if (req.method !== 'PUT') return err(405, 'MethodNotAllowed');
    if (store.fail > 0) { store.fail--; return err(503, 'SlowDown'); }
    store.objects.set(rest.map(decodeURIComponent).join('/'), { body, type: req.headers['content-type'] });
    send(200);
  });
});
let base;
test.before(() => new Promise((resolve) => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); })));
test.after(() => new Promise((resolve) => server.close(resolve)));

async function addPhoto(no, at) {
  const id = newId();
  const jpg = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#3b82f6' } }).jpeg().toBuffer();
  const dims = await images.processUpload(id, jpg, { design: 'klassisch', orientation: 'quer' }, 'Test');
  db.prepare('INSERT INTO photos (id,no,party_id,device_id,source,ip,width,height,created_at,design,orientation,crop_cx,crop_cy,crop_zoom,banner_mode) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, no, activeParty().id, null, 'box', '127.0.0.1', dims.width, dims.height, at, 'klassisch', 'quer', 0.5, 0.5, 1, 'party');
  return id;
}
async function drain() {
  for (let i = 0; i < 50 && backup.status().waiting; i++) { await backup.tick(); await new Promise((r) => setTimeout(r, 20)); }
}

test('installations from before S3 keep their Nextcloud backup', () => {
  settings.setInternal('nextcloud', { enabled: true, url: 'https://cloud.example.org', user: 'u' });
  assert.deepStrictEqual(backup.conf(), { enabled: true, provider: 'nextcloud' });
  assert.match(legal.templates(settings.getAll(), 'en').datenschutz, /to a Nextcloud of the host/);
  settings.setInternal('nextcloud', {});
  assert.deepStrictEqual(backup.conf(), { enabled: false, provider: 'nextcloud' });
});

test('signature: the public examples from the AWS documentation', () => {
  // Example keys from the AWS documentation ("Signature Calculations for the Authorization Header"), not real ones
  const ex = { region: 'us-east-1', accessKeyId: 'AKIAIOSFODNN7' + 'EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCY' + 'EXAMPLEKEY', date: new Date('2013-05-24T00:00:00Z') };
  const get = s3.signRequest({ ...ex, method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'), headers: { Range: 'bytes=0-9' } });
  assert.match(get.Authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
  const url = s3.objectUrl({ endpoint: 'https://s3.amazonaws.com', bucket: 'examplebucket', pathStyle: false }, 'test$file.text');
  assert.strictEqual(url.href, 'https://examplebucket.s3.amazonaws.com/test%24file.text');
  const put = s3.signRequest({ ...ex, method: 'PUT', url, body: 'Welcome to Amazon S3.', headers: { Date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' } });
  assert.match(put.Authorization, /Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd$/);
  assert.strictEqual(s3.objectUrl({ endpoint: 'https://minio.example.org/s3', bucket: 'b-1', pathStyle: true }, 'a b/ü.jpg').href, 'https://minio.example.org/s3/b-1/a%20b/%C3%BC.jpg');
});

test('settings are validated, the secret key is stored encrypted and never shown', () => {
  assert.throws(() => s3.save({ endpoint: 'http://s3.example.org' }), /https/);
  assert.throws(() => s3.save({ endpoint: 'https://k:s@s3.example.org' }), /without credentials/);
  assert.throws(() => s3.save({ bucket: 'Party_Photos' }), /bucket name/);
  assert.throws(() => s3.save({ region: 'EU Central' }), /region/);
  assert.throws(() => s3.save({ prefix: 'a/../b' }), /folder/);
  const v = s3.save({ endpoint: `${base}/`, region: 'eu-central-1', bucket: 'party-photos', prefix: '/Photobox/2026/', accessKeyId: KEY_ID, secretAccessKey: SECRET });
  assert.deepStrictEqual([v.endpoint, v.prefix, v.secretSet, v.enabled], [base, 'Photobox/2026', true, false]);
  assert.ok(!JSON.stringify(v).includes(SECRET));
  assert.ok(!db.prepare("SELECT value FROM settings WHERE key = 's3'").get().value.includes(SECRET));
  assert.ok(!JSON.stringify(settings.publicView()).includes(SECRET));
  s3.save({ secretAccessKey: '' });
  assert.strictEqual(s3.view().secretSet, true, 'an empty field keeps the key');
});

test('test upload, then photos go through the queue into the day folder', async () => {
  const t = await s3.test();
  assert.match(t.text, /Upload works/);
  assert.ok(store.objects.has('Photobox/2026/.photobox-check'));
  // Choosing S3 as storage and switching on
  assert.strictEqual(backup.conf().provider, 'nextcloud', 'Nextcloud stays the default');
  s3.save({ enabled: true });
  assert.deepStrictEqual(backup.conf(), { enabled: true, provider: 's3' });
  assert.strictEqual(nc.view().enabled, false, 'the Nextcloud is not used at the same time');
  const cloud = features.list().find((x) => x.id === 'cloud');
  assert.deepStrictEqual([cloud.on, cloud.ready, cloud.provider], [true, true, 's3']);
  const a = await addPhoto(1, Date.parse('2026-12-05T21:00:00+01:00'));
  backup.enqueue(a);
  await drain();
  const key = `Photobox/2026/2026-12-05 Party/photobox-0001-${a.slice(0, 8)}.jpg`;
  assert.ok(store.objects.has(key), [...store.objects.keys()].join('\n'));
  assert.strictEqual(store.objects.get(key).type, 'image/jpeg');
  assert.ok(store.objects.get(key).body.equals(fs.readFileSync(images.filePath(a, 'orig'))));
  assert.deepStrictEqual([backup.status().done, backup.status().provider], [1, 's3']);
  assert.match(legal.templates(settings.getAll(), 'en').datenschutz, /cloud storage \(S3\)/);
});

test('errors are explained, the photo stays queued and arrives later', async () => {
  store.fail = 1;
  const b = await addPhoto(2, now());
  backup.enqueue(b);
  await backup.tick();
  assert.strictEqual(backup.status().waiting, 1);
  assert.match(backup.status().lastError, /throttling/);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS c FROM events WHERE action = 's3' AND detail LIKE 'Uploading to the S3 storage fails%'").get().c, 1);
  backup.retry();
  await drain();
  assert.deepStrictEqual([backup.status().done, backup.status().waiting], [2, 0]);
  s3.save({ secretAccessKey: 'wrong-' + crypto.randomBytes(8).toString('hex') });
  await assert.rejects(s3.test(), /secret key/);
  s3.save({ secretAccessKey: SECRET, region: 'us-east-1' });
  await assert.rejects(s3.test(), /region/);
  s3.save({ region: 'eu-central-1', bucket: 'other-bucket' });
  await assert.rejects(s3.test(), /Bucket not found/);
  s3.save({ bucket: 'party-photos' });
  assert.match(s3.explain(403, '<Error><Code>AccessDenied</Code></Error>'), /Access denied/);
});

test('switching the storage starts over, backfill fills the new one; switching off stops uploads', async () => {
  backup.setConf({ provider: 'nextcloud' });
  assert.deepStrictEqual([backup.status().done, backup.status().provider], [0, 'nextcloud']);
  backup.setConf({ provider: 's3' });
  const before = store.objects.size;
  assert.strictEqual(backup.backfill(), 2);
  await drain();
  assert.strictEqual(backup.status().done, 2);
  assert.strictEqual(store.objects.size, before, 'the same keys again, nothing new');
  await features.set('cloud', false);
  const c = await addPhoto(3, now());
  backup.enqueue(c);
  assert.strictEqual(backup.status().waiting, 0);
  assert.throws(() => backup.setConf({ provider: 'ftp' }), /Unknown storage/);
});

test('an upload batch still running for the old storage does not count for the new one', async () => {
  let release;
  const uploads = [];
  backup.register({ id: 'slow', label: 'slow test storage', ready: () => true, target: () => ({}), upload: (t, photo) => { uploads.push(photo.id); return new Promise((r) => { release = r; }); } });
  backup.setConf({ enabled: true, provider: 'slow' });
  backup.backfill();
  const running = backup.tick();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(uploads.length, 1, 'the slow storage is uploading');
  // Switch to S3 and queue everything again while the slow upload still runs
  backup.setConf({ provider: 's3' });
  const queued = backup.backfill();
  release('slow/path');
  await running;
  assert.strictEqual(uploads.length, 1, 'the old batch stops after the switch');
  assert.strictEqual(backup.status().done, 0, 'nothing counts as backed up to S3 yet');
  assert.strictEqual(backup.status().waiting, queued);
  await drain();
  assert.deepStrictEqual([backup.status().done, backup.status().provider], [queued, 's3']);
  delete backup.providers.slow;
});
