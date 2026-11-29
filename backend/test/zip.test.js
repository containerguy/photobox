'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { writeZip } = require('../src/zip');

test('ZIP lässt sich entpacken und enthält die Dateien unverändert', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbzip-'));
  const a = path.join(dir, 'a.jpg'); const b = path.join(dir, 'b.jpg');
  fs.writeFileSync(a, Buffer.from('erstes foto'.repeat(1000)));
  fs.writeFileSync(b, require('crypto').randomBytes(70000));
  const zip = path.join(dir, 'out.zip');
  const out = fs.createWriteStream(zip);
  const n = await writeZip(out, [{ name: 'foto-0001.jpg', path: a }, { name: 'fehlt.jpg', path: path.join(dir, 'gibt-es-nicht') }, { name: '../böse/foto-0002.jpg', path: b }]);
  await new Promise((r) => out.end(r));
  assert.strictEqual(n, 2);
  let unzip = true;
  try { execFileSync('unzip', ['-v'], { stdio: 'ignore' }); } catch { unzip = false; }
  if (unzip) {
    assert.match(execFileSync('unzip', ['-t', zip]).toString(), /No errors detected/);
    execFileSync('unzip', ['-q', zip, '-d', path.join(dir, 'x')]);
    assert.deepStrictEqual(fs.readFileSync(path.join(dir, 'x', 'foto-0001.jpg')), fs.readFileSync(a));
    assert.ok(fs.readdirSync(path.join(dir, 'x')).every((f) => !f.includes('/') && !f.startsWith('..')));
  } else {
    execFileSync('python3', ['-c', 'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert len(z.namelist())==2', zip]);
  }
});
