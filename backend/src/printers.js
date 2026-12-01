'use strict';
// List of printers addressed directly via IPP. Each printer has its own
// address, paper size and counter. Exactly one is the active Photobox printer.

const crypto = require('crypto');
const settings = require('./settings');
const ipp = require('./ipp');

const MAX = 8;
const MEDIA_RE = /^[A-Za-z0-9._-]{1,80}$/;
const SCALING = ['', 'auto', 'auto-fit', 'fit', 'fill', 'none'];
// Default name of printers added automatically. Older versions used 'Drucker'.
const AUTO_NAMES = ['Printer', 'Drucker'];
const FP_RE = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/;

const int = (v, def, max = 100000) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 && n <= max ? n : def;
};

function clean(p) {
  return {
    id: String(p.id), name: String(p.name || 'Printer').slice(0, 40), uri: String(p.uri || ''),
    media: MEDIA_RE.test(p.media || '') ? p.media : '', scaling: SCALING.includes(p.scaling) ? p.scaling : '',
    setCapacity: int(p.setCapacity, 0), cassetteCapacity: int(p.cassetteCapacity, 0),
    setUsed: int(p.setUsed, 0), cassetteUsed: int(p.cassetteUsed, 0),
    // Fingerprint of the certificate this printer showed at the first encrypted contact
    tlsFingerprint: FP_RE.test(p.tlsFingerprint || '') ? p.tlsFingerprint : '',
  };
}

function save(list, activeId) {
  settings.setInternal('printers', list.map(clean));
  if (activeId !== undefined) settings.setInternal('activePrinterId', activeId);
}

// Returns the printers. The first call after an update takes over the former single printer.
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
    if (!uri) throw new Error('Please enter the IP address of the printer, for example 192.168.1.50');
    out.uri = uri;
  }
  if (input.name !== undefined) {
    const name = String(input.name).trim().slice(0, 40);
    if (!name) throw new Error('Please enter a name for the printer');
    out.name = name;
  }
  if (input.media !== undefined) {
    const media = String(input.media || '').trim();
    if (media && !MEDIA_RE.test(media)) throw new Error('Invalid paper size');
    out.media = media;
  }
  if (input.scaling !== undefined) {
    if (!SCALING.includes(String(input.scaling || ''))) throw new Error('Invalid scaling');
    out.scaling = String(input.scaling || '');
  }
  for (const k of ['setCapacity', 'cassetteCapacity']) {
    if (input[k] === undefined || input[k] === '') continue;
    const n = int(input[k], -1);
    if (n < 0) throw new Error('The capacity must be a number from 0');
    out[k] = n;
  }
  return out;
}

function add(input) {
  const l = list();
  if (l.length >= MAX) throw new Error(`At most ${MAX} printers can be added`);
  const v = validate(input);
  if (l.some((p) => ipp.sameDevice(p.uri, v.uri))) throw new Error('A printer with this address already exists');
  const p = clean({ id: crypto.randomBytes(4).toString('hex'), name: v.name || `Printer ${l.length + 1}`, setCapacity: 0, cassetteCapacity: 0, ...v });
  save([...l, p]);
  return p;
}

function update(id, input) {
  const l = list();
  const i = l.findIndex((p) => p.id === id);
  if (i < 0) throw new Error('Printer not found');
  const v = validate(input, { partial: true });
  if (v.uri && l.some((p) => ipp.sameDevice(p.uri, v.uri) && p.id !== id)) throw new Error('Another printer already has this address');
  // New address or explicit wish: drop the remembered certificate, the next one is taken over
  const forget = (v.uri && v.uri !== l[i].uri) || input.repin === true;
  l[i] = clean({ ...l[i], ...v, ...(forget ? { tlsFingerprint: '' } : {}) });
  save(l);
  return l[i];
}

// After the first encrypted contact: keep the address (ipps://) and the fingerprint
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
  if (!l.some((p) => p.id === id)) throw new Error('Printer not found');
  if (activeId() === id) throw new Error('The active printer cannot be removed. Activate another printer first.');
  save(l.filter((p) => p.id !== id));
}

// Remembers the active printer. The address is also kept in "printerHost", which printing reads.
function setActive(id) {
  const p = get(id);
  if (!p) throw new Error('Printer not found');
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

// Manual correction, e.g. for prints sent straight from a phone. Positive = more used, negative = fewer.
// Like count() it moves set and cassette together; both stay between 0 and their capacity.
function adjust(id, delta) {
  const l = list();
  const p = l.find((x) => x.id === id);
  if (!p) throw new Error('Printer not found');
  const clamp = (v, cap) => Math.min(cap, Math.max(0, v));
  if (p.setCapacity > 0) p.setUsed = clamp(p.setUsed + delta, p.setCapacity);
  if (p.cassetteCapacity > 0) p.cassetteUsed = clamp(p.cassetteUsed + delta, p.cassetteCapacity);
  save(l);
  return supplies(p);
}

function reset(id, what) {
  const l = list();
  const p = l.find((x) => x.id === id);
  if (!p) throw new Error('Printer not found');
  if (what === 'set') { p.setUsed = 0; p.cassetteUsed = 0; }
  if (what === 'kassette') p.cassetteUsed = 0;
  save(l);
  return supplies(p);
}

// At start: add the address from the environment as a printer. It becomes active only if none is chosen yet.
function ensureFromEnv(uri) {
  // ipp:// and ipps:// with the same host and path are the same printer (after switching to TLS it is listed as ipps)
  let p = list().find((x) => ipp.sameDevice(x.uri, uri));
  if (!p) p = add({ uri, name: AUTO_NAMES[0], setCapacity: settings.get('setCapacity'), cassetteCapacity: settings.get('cassetteCapacity') });
  if (!activeId()) setActive(p.id);
  return p;
}

// Cleans up duplicates an earlier version created at start from the environment: the same printer as the
// active one, never used itself and with the automatic name. Everything else is left alone.
function removeEnvDuplicates() {
  const act = active();
  if (!act) return 0;
  const l = list();
  const keep = l.filter((p) => p.id === act.id || !(ipp.sameDevice(p.uri, act.uri) && AUTO_NAMES.includes(p.name) && !p.setUsed && !p.cassetteUsed && !p.tlsFingerprint));
  if (keep.length !== l.length) save(keep);
  return l.length - keep.length;
}

// Keeps "printerHost" in line with the active printer (for example after a changed address)
function sync() {
  removeEnvDuplicates();
  const p = active();
  if (p && settings.get('printerHost') !== p.uri) settings.update({ printerHost: p.uri });
  return p;
}

// The IPP client asks here which certificate to expect for an address
ipp.setPinLookup((uri) => { const p = list().find((x) => x.uri === uri); return p && p.tlsFingerprint ? p.tlsFingerprint : null; });

module.exports = { list, get, active, activeId, add, update, remove, setActive, setTls, supplies, count, adjust, reset, ensureFromEnv, sync, MAX };
