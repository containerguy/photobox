'use strict';
// Designs, Format und Ausschnitt des Abzugs, dazu die Frist für IP-Adressen im Protokoll
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FOTOBOX_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fotobox-designs-'));
const designs = require('../src/designs');
const images = require('../src/images'); // richtet die Schriften ein, deshalb vor sharp
const sharp = require('sharp');
const { db, now } = require('../src/db');
const { shortenIps, shorten } = require('../src/retention');

const ID = 'ab'.repeat(12);
// Testbild: links rot, rechts blau, oben ein grüner Streifen
const source = (w, h) => sharp({ create: { width: w, height: h, channels: 3, background: '#ff0000' } })
  .composite([{ input: { create: { width: w / 2, height: h, channels: 3, background: '#0000ff' } }, left: w / 2, top: 0 },
    { input: { create: { width: w, height: 40, channels: 3, background: '#00ff00' } }, left: 0, top: 0 }])
  .jpeg({ quality: 95 }).toBuffer();
const pixel = async (file, x, y) => {
  const { data } = await sharp(file).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
  return [...data];
};
const near = (px, rgb, tol = 40) => px.every((v, i) => Math.abs(v - rgb[i]) <= tol);

test('jedes Design lässt sich in beiden Formaten erzeugen', async () => {
  const buf = await source(1600, 1200);
  for (const d of designs.DESIGNS) for (const o of designs.ORIENTATIONS) {
    const svg = designs.overlaySvg(d.id, o, 'Party <&> "Test"  ·  29.11.2026');
    assert.ok(!svg.includes('<&>'), 'Text wird maskiert');
    const r = await images.processUpload(ID, buf, { design: d.id, orientation: o }, 'Party  ·  29.11.2026');
    assert.deepStrictEqual([r.layout.design, r.layout.orientation], [d.id, o]);
    const m = await sharp(images.filePath(ID, 'print')).metadata();
    assert.deepStrictEqual([m.width, m.height], [designs.SIZES[o].w, designs.SIZES[o].h], `${d.id} ${o}`);
    // Der Drucker bekommt immer das Querformat
    const pm = await sharp(images.printFile(ID)).metadata();
    assert.deepStrictEqual([pm.width, pm.height], [1872, 1248], `${d.id} ${o} Druckdatei`);
    const rect = d.rect(o);
    assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= designs.SIZES[o].w && rect.y + rect.h <= designs.SIZES[o].h);
  }
  images.removeFiles(ID);
  assert.ok(!fs.existsSync(images.filePath(ID, 'druck')));
});

test('ohne Angabe entscheidet das Seitenverhältnis über das Format', async () => {
  assert.strictEqual((await images.processUpload(ID, await source(1200, 1600), { design: 'ohne' }, '')).layout.orientation, 'hoch');
  assert.strictEqual((await images.processUpload(ID, await source(1600, 1200), { design: 'ohne' }, '')).layout.orientation, 'quer');
});

test('Ausschnitt: Mitte ist Standard, verschieben und zoomen wirken', async () => {
  const buf = await source(1600, 1200);
  const file = images.filePath(ID, 'print');
  await images.processUpload(ID, buf, { design: 'ohne', orientation: 'quer' }, '');
  assert.ok(near(await pixel(file, 200, 600), [255, 0, 0]), 'links rot');
  assert.ok(near(await pixel(file, 1700, 600), [0, 0, 255]), 'rechts blau');
  // 4:3 auf 3:2 schneidet oben und unten je 66 von 1200 Zeilen ab: vom grünen Streifen (40 Zeilen) bleibt nichts
  assert.ok(!near(await pixel(file, 200, 3), [0, 255, 0]), 'Streifen in der Mitte abgeschnitten');
  await images.renderPrint(ID, { design: 'ohne', orientation: 'quer', cx: 0.5, cy: 0, zoom: 1 }, '');
  assert.ok(near(await pixel(file, 200, 3), [0, 255, 0]), 'nach oben geschoben ist der Streifen da');
  await images.renderPrint(ID, { design: 'ohne', orientation: 'quer', cx: 1, cy: 0.5, zoom: 2 }, '');
  assert.ok(near(await pixel(file, 30, 600), [0, 0, 255]), 'gezoomt nach rechts: alles blau');
});

test('cropRect bleibt im Bild und hält das Seitenverhältnis', () => {
  for (const [iw, ih] of [[3000, 2000], [1200, 1600], [640, 480], [100, 3000]]) {
    for (const l of [{ cx: 0, cy: 0, zoom: 1 }, { cx: 1, cy: 1, zoom: 4 }, { cx: 0.3, cy: 0.9, zoom: 1.7 }]) {
      const t = { w: 1872, h: 1098 };
      const r = images.cropRect(iw, ih, t, l);
      assert.ok(r.left >= 0 && r.top >= 0 && r.left + r.width <= iw && r.top + r.height <= ih, JSON.stringify({ iw, ih, l, r }));
      assert.ok(r.width >= 1 && r.height >= 1);
      assert.ok(Math.abs(r.width / r.height - t.w / t.h) < 0.05 * (t.w / t.h) || r.width < 40 || r.height < 40);
    }
  }
});

test('normLayout lässt nur erlaubte Werte durch', () => {
  assert.deepStrictEqual(images.normLayout({ design: '../x', orientation: 'schräg', cx: 'a', cy: -3, zoom: 99 }),
    { design: 'klassisch', orientation: 'quer', cx: 0.5, cy: 0, zoom: images.MAX_ZOOM, text: 'party' });
  assert.deepStrictEqual(images.normLayout({ design: null, orientation: null, cx: null, cy: null, zoom: null }),
    { design: 'klassisch', orientation: 'quer', cx: 0.5, cy: 0.5, zoom: 1, text: 'party' });
  assert.strictEqual(images.normLayout({ text: 'datum' }).text, 'datum');
  assert.strictEqual(images.normLayout({ text: '<x>' }).text, 'party');
});

test('Einstellungen: erlaubte Designs, Voreinstellung, festes Format', () => {
  let r = designs.resolve({ designs: [], defaultDesign: '', overlay: true, orientation: 'wahl', defaultOrientation: 'hoch' });
  assert.strictEqual(r.ids.length, designs.DESIGNS.length);
  assert.deepStrictEqual([r.defaultDesign, r.orientation, r.defaultOrientation], ['klassisch', 'wahl', 'hoch']);
  r = designs.resolve({ designs: [], defaultDesign: '', overlay: false });
  assert.strictEqual(r.defaultDesign, 'ohne', 'alte Einstellung "Leiste aus" gilt weiter');
  r = designs.resolve({ designs: ['halloween', 'gibtsnicht', 'dunkel'], defaultDesign: 'klassisch', orientation: 'hoch', defaultOrientation: 'quer' });
  assert.deepStrictEqual(r.ids, ['dunkel', 'halloween']);
  assert.deepStrictEqual([r.defaultDesign, r.orientation, r.defaultOrientation], ['dunkel', 'hoch', 'hoch']);
});

test('Bannertext aus der Vorlage', () => {
  const party = { name: 'Zoës 40.', date_label: '12.12.2026' };
  assert.strictEqual(designs.bannerText('{party}  ·  {datum}', party), 'Zoës 40.  ·  12.12.2026');
  assert.strictEqual(designs.bannerText('Prost! {PARTY}', party), 'Prost! Zoës 40.');
  assert.strictEqual(designs.bannerText('', party), 'Zoës 40.  ·  12.12.2026');
  assert.strictEqual(designs.bannerText('x'.repeat(200), party).length, 80);
  assert.strictEqual(designs.bannerText('{party}', null), '');
  assert.strictEqual(designs.bannerText('{party}  ·  {datum}', party, 'datum'), '12.12.2026', 'nur Datum');
});

test('Textwahl: Voreinstellung des Admins, Wunsch der Gäste nur wenn erlaubt', () => {
  assert.deepStrictEqual(designs.resolveText({}, undefined), { mode: 'party', default: 'party', choice: true });
  assert.strictEqual(designs.resolveText({ bannerMode: 'datum', bannerChoice: true }, 'party').mode, 'party');
  assert.strictEqual(designs.resolveText({ bannerMode: 'datum', bannerChoice: false }, 'party').mode, 'datum');
  assert.strictEqual(designs.resolveText({ bannerMode: 'unsinn', bannerChoice: true }, 'unsinn').mode, 'party');
});

test('jede Schrift der Designs ist wirklich vorhanden (kein stiller Ersatz)', async () => {
  const fonts = require('../src/fonts');
  assert.ok(fonts.configFile && fs.existsSync(fonts.configFile));
  const render = (family, weight) => sharp(Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="120"><rect width="100%" height="100%" fill="#fff"/><text x="10" y="80" font-family="${family}" font-weight="${weight}" font-size="60">Zoës Größe 29.11.2026</text></svg>`)).raw().toBuffer();
  for (const [key, f] of Object.entries(designs.FONTS)) {
    const name = f.family.split(',')[0];
    assert.ok(fs.readdirSync(fonts.FONT_DIR).some((x) => x.toLowerCase().startsWith(name.replace(/ /g, '').toLowerCase())), `Datei für ${name}`);
    // Nacheinander, wie im Betrieb (images.textSerial): gleichzeitiges Schrift-Rendern hat den Prozess schon abstürzen lassen
    const mit = await images.textSerial(() => render(f.family, f.weight));
    const ohne = await images.textSerial(() => render(f.family.split(',').slice(1).join(','), f.weight));
    assert.ok(!mit.equals(ohne), `${key}: ${name} wird nicht gefunden, es erscheint die Ersatzschrift`);
  }
});

test('Vorschau-Ebene als PNG, je Textart verschieden', async () => {
  const a = await images.overlayPng('halloween', 'quer', 'Party  ·  29.11.2026');
  const b = await images.overlayPng('halloween', 'quer', '29.11.2026');
  const m = await sharp(a).metadata();
  assert.deepStrictEqual([m.format, m.width, m.height, m.hasAlpha], ['png', 936, 624, true]);
  assert.ok(!a.equals(b));
  assert.strictEqual(await images.overlayPng('halloween', 'quer', '29.11.2026'), b, 'zweiter Abruf kommt aus dem Zwischenspeicher');
});

test('IP-Adressen werden nach der Frist gekürzt, vorher nicht', () => {
  assert.strictEqual(shorten('203.0.113.77'), '203.0.113.x');
  assert.strictEqual(shorten('2001:db8::1'), 'gekürzt');
  const old = now() - 10 * 86400_000;
  db.prepare('INSERT INTO events (at,actor,ip,action) VALUES (?,?,?,?)').run(old, 'Test', '203.0.113.77', 'hochgeladen');
  db.prepare('INSERT INTO events (at,actor,ip,action) VALUES (?,?,?,?)').run(now(), 'Test', '203.0.113.78', 'hochgeladen');
  db.prepare('INSERT INTO photos (id,no,source,ip,created_at) VALUES (?,?,?,?,?)').run('cd'.repeat(12), 1, 'gast', '2001:db8::1', old);
  db.prepare("INSERT INTO devices (id,token_hash,kind,name,created_at,last_seen,last_ip) VALUES ('d1','x','gast','Gast',?,?,?)").run(old, old, '198.51.100.9');
  assert.strictEqual(shortenIps(0), 0, '0 = nie kürzen');
  assert.strictEqual(shortenIps(7), 3);
  assert.deepStrictEqual(db.prepare('SELECT ip FROM events ORDER BY id').all().map((r) => r.ip).slice(-2), ['203.0.113.x', '203.0.113.78']);
  assert.strictEqual(db.prepare('SELECT ip FROM photos WHERE id = ?').get('cd'.repeat(12)).ip, 'gekürzt');
  assert.strictEqual(db.prepare("SELECT last_ip FROM devices WHERE id = 'd1'").get().last_ip, '198.51.100.x');
  assert.strictEqual(shortenIps(7), 0, 'zweiter Lauf ändert nichts mehr');
});

test('Schrift-Rendern läuft nacheinander, auch wenn mehrere Aufrufe gleichzeitig kommen oder einer scheitert', async () => {
  let active = 0;
  let most = 0;
  const job = (fail) => images.textSerial(async () => {
    active += 1; most = Math.max(most, active);
    await new Promise((r) => setTimeout(r, 15));
    active -= 1;
    if (fail) throw new Error('kaputt');
    return 'ok';
  });
  const r = await Promise.allSettled([job(), job(true), job(), job()]);
  assert.deepStrictEqual(r.map((x) => x.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  assert.strictEqual(most, 1);
  // Gleichzeitige Vorschau-Ebenen mit verschiedenen Texten laufen durch
  const pngs = await Promise.all(['a', 'b', 'c', 'd'].map((t) => images.overlayPng('halloween', 'quer', `Test ${t}`)));
  assert.strictEqual(pngs.length, 4);
  assert.ok(pngs.every((p) => p.length > 500 && p[1] === 0x50), 'vier PNG-Dateien');
  assert.strictEqual(new Set(pngs.map((p) => p.toString('base64'))).size, 4, 'jede mit eigenem Text');
});
