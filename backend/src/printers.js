'use strict';
// Liste der Drucker, die direkt über IPP angesprochen werden. Jeder Drucker hat seine eigene
// Adresse, sein Papierformat und seinen eigenen Zähler. Genau einer ist der aktive Fotobox-Drucker.

const crypto = require('crypto');
const settings = require('./settings');
const ipp = require('./ipp');

const MAX = 8;
const MEDIA_RE = /^[A-Za-z0-9._-]{1,80}$/;
const SCALING = ['', 'auto', 'auto-fit', 'fit', 'fill', 'none'];
const FP_RE = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/;

const int = (v, def, max = 100000) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 && n <= max ? n : def;
};

function clean(p) {
  return {
    id: String(p.id), name: String(p.name || 'Drucker').slice(0, 40), uri: String(p.uri || ''),
    media: MEDIA_RE.test(p.media || '') ? p.media : '', scaling: SCALING.includes(p.scaling) ? p.scaling : '',
    setCapacity: int(p.setCapacity, 0), cassetteCapacity: int(p.cassetteCapacity, 0),
    setUsed: int(p.setUsed, 0), cassetteUsed: int(p.cassetteUsed, 0),
    // Fingerabdruck des Zertifikats, das dieser Drucker beim ersten verschlüsselten Kontakt gezeigt hat
    tlsFingerprint: FP_RE.test(p.tlsFingerprint || '') ? p.tlsFingerprint : '',
  };
}

function save(list, activeId) {
  settings.setInternal('printers', list.map(clean));
  if (activeId !== undefined) settings.setInternal('activePrinterId', activeId);
}

// Liefert die Drucker. Beim ersten Aufruf nach einem Update wird der bisherige einzelne Drucker übernommen.
function list() {
  const s = settings.getAll();
  let l = Array.isArray(s.printers) ? s.printers.filter((p) => p && p.id && p.uri).map(clean) : [];
  if (!l.length && s.printerHost) {
    const uri = ipp.normalizeUri(s.printerHost);
    if (uri) {
      l = [clean({ id: 'p1', name: 'SELPHY', uri, setCapacity: s.setCapacity, cassetteCapacity: s.cassetteCapacity, setUsed: s.setUsed, cassetteUsed: s.cassetteUsed })];
      save(l, 'p1');
    }
  }
  return l;
}

const activeId = () => {
  const l = list();
  const id = settings.get('activePrinterId');
  return l.some((p) => p.id === id) ? id : '';
};
const get = (id) => list().find((p) => p.id === id) || null;
const active = () => get(activeId());

function validate(input, { partial = false } = {}) {
  const out = {};
  if (!partial || input.host !== undefined || input.uri !== undefined) {
    const uri = ipp.normalizeUri(input.host !== undefined ? input.host : input.uri);
    if (!uri) throw new Error('Bitte die IP-Adresse des Druckers eingeben, zum Beispiel 192.168.1.50');
    out.uri = uri;
  }
  if (input.name !== undefined) {
    const name = String(input.name).trim().slice(0, 40);
    if (!name) throw new Error('Bitte einen Namen für den Drucker eingeben');
    out.name = name;
  }
  if (input.media !== undefined) {
    const media = String(input.media || '').trim();
    if (media && !MEDIA_RE.test(media)) throw new Error('Ungültiges Papierformat');
    out.media = media;
  }
  if (input.scaling !== undefined) {
    if (!SCALING.includes(String(input.scaling || ''))) throw new Error('Ungültige Skalierung');
    out.scaling = String(input.scaling || '');
  }
  for (const k of ['setCapacity', 'cassetteCapacity']) {
    if (input[k] === undefined || input[k] === '') continue;
    const n = int(input[k], -1);
    if (n < 0) throw new Error('Die Kapazität muss eine Zahl ab 0 sein');
    out[k] = n;
  }
  return out;
}

function add(input) {
  const l = list();
  if (l.length >= MAX) throw new Error(`Es können höchstens ${MAX} Drucker angelegt werden`);
  const v = validate(input);
  if (l.some((p) => ipp.sameDevice(p.uri, v.uri))) throw new Error('Ein Drucker mit dieser Adresse ist schon angelegt');
  const p = clean({ id: crypto.randomBytes(4).toString('hex'), name: v.name || `Drucker ${l.length + 1}`, setCapacity: 0, cassetteCapacity: 0, ...v });
  save([...l, p]);
  return p;
}

function update(id, input) {
  const l = list();
  const i = l.findIndex((p) => p.id === id);
  if (i < 0) throw new Error('Drucker nicht gefunden');
  const v = validate(input, { partial: true });
  if (v.uri && l.some((p) => ipp.sameDevice(p.uri, v.uri) && p.id !== id)) throw new Error('Ein anderer Drucker hat schon diese Adresse');
  // Neue Adresse oder ausdrücklicher Wunsch: das gemerkte Zertifikat verwerfen, das nächste wird übernommen
  const forget = (v.uri && v.uri !== l[i].uri) || input.repin === true;
  l[i] = clean({ ...l[i], ...v, ...(forget ? { tlsFingerprint: '' } : {}) });
  save(l);
  return l[i];
}

// Nach dem ersten verschlüsselten Kontakt: Adresse (ipps://) und Fingerabdruck festhalten
function setTls(id, uri, fingerprint) {
  const l = list();
  const p = l.find((x) => x.id === id);
  if (!p) return null;
  const wasActive = activeId() === id;
  p.uri = ipp.normalizeUri(uri) || p.uri;
  p.tlsFingerprint = fingerprint || '';
  save(l);
  if (wasActive) settings.update({ printerHost: p.uri });
  return get(id);
}

function remove(id) {
  const l = list();
  if (!l.some((p) => p.id === id)) throw new Error('Drucker nicht gefunden');
  if (activeId() === id) throw new Error('Der aktive Drucker kann nicht entfernt werden. Erst einen anderen Drucker aktivieren.');
  save(l.filter((p) => p.id !== id));
}

// Merkt sich den aktiven Drucker. Die Adresse steht zusätzlich in "printerHost", daraus liest der Druck.
function setActive(id) {
  const p = get(id);
  if (!p) throw new Error('Drucker nicht gefunden');
  settings.setInternal('activePrinterId', id);
  settings.update({ printerHost: p.uri });
  return p;
}

function supplies(p) {
  const warnAt = settings.get('supplyWarnAt');
  if (!p) return { set: false, cassette: false, setCapacity: 0, setLeft: 0, cassetteCapacity: 0, cassetteLeft: 0, warnAt, setWarn: false, cassetteWarn: false };
  const setLeft = Math.max(0, p.setCapacity - p.setUsed);
  const cassetteLeft = Math.max(0, p.cassetteCapacity - p.cassetteUsed);
  return {
    set: p.setCapacity > 0, cassette: p.cassetteCapacity > 0,
    setCapacity: p.setCapacity, setLeft, cassetteCapacity: p.cassetteCapacity, cassetteLeft, warnAt,
    setWarn: p.setCapacity > 0 && setLeft <= warnAt, cassetteWarn: p.cassetteCapacity > 0 && cassetteLeft <= warnAt,
  };
}

function count(id, n) {
  const l = list();
  const p = l.find((x) => x.id === id);
  if (!p) return;
  if (p.setCapacity > 0) p.setUsed += n;
  if (p.cassetteCapacity > 0) p.cassetteUsed += n;
  save(l);
}

function reset(id, what) {
  const l = list();
  const p = l.find((x) => x.id === id);
  if (!p) throw new Error('Drucker nicht gefunden');
  if (what === 'set') { p.setUsed = 0; p.cassetteUsed = 0; }
  if (what === 'kassette') p.cassetteUsed = 0;
  save(l);
  return supplies(p);
}

// Beim Start: Adresse aus der Umgebung als Drucker anlegen. Aktiv wird er nur, wenn noch keiner gewählt ist.
function ensureFromEnv(uri) {
  // ipp:// und ipps:// mit gleichem Host und Pfad sind derselbe Drucker (nach dem Wechsel auf TLS steht er als ipps da)
  let p = list().find((x) => ipp.sameDevice(x.uri, uri));
  if (!p) p = add({ uri, name: 'Drucker', setCapacity: settings.get('setCapacity'), cassetteCapacity: settings.get('cassetteCapacity') });
  if (!activeId()) setActive(p.id);
  return p;
}

// Räumt Doppelte auf, die ein früherer Stand beim Start aus der Umgebung angelegt hat: derselbe Drucker wie der
// aktive, selbst nie benutzt und mit dem automatisch vergebenen Namen. Alles andere bleibt unangetastet.
function removeEnvDuplicates() {
  const act = active();
  if (!act) return 0;
  const l = list();
  const keep = l.filter((p) => p.id === act.id || !(ipp.sameDevice(p.uri, act.uri) && p.name === 'Drucker' && !p.setUsed && !p.cassetteUsed && !p.tlsFingerprint));
  if (keep.length !== l.length) save(keep);
  return l.length - keep.length;
}

// Hält "printerHost" passend zum aktiven Drucker (zum Beispiel nach einer geänderten Adresse)
function sync() {
  removeEnvDuplicates();
  const p = active();
  if (p && settings.get('printerHost') !== p.uri) settings.update({ printerHost: p.uri });
  return p;
}

// Der IPP-Client fragt hier nach, welches Zertifikat er für eine Adresse erwarten soll
ipp.setPinLookup((uri) => { const p = list().find((x) => x.uri === uri); return p && p.tlsFingerprint ? p.tlsFingerprint : null; });

module.exports = { list, get, active, activeId, add, update, remove, setActive, setTls, supplies, count, reset, ensureFromEnv, sync, MAX };
