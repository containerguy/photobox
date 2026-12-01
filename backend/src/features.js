'use strict';
// Features and integrations that the admin switches on and off in the web UI (Settings, Integrations).
// Each entry knows whether it is on and whether it is set up. Switching only changes the on/off state;
// the configuration stays, so switching back on needs no new setup.

const settings = require('./settings');

// Simple switches stored in settings.features. Missing = on (existing installations keep working).
const SIMPLE = ['print', 'mail'];
function on(name) {
  const f = settings.get('features') || {};
  return f[name] !== false;
}

// Integrations with their own storage register here (sign-in, cloud backup, ...).
// { id, section, on(), ready(), provider(), set(on) }
const registry = [];
function register(entry) {
  const i = registry.findIndex((x) => x.id === entry.id);
  if (i >= 0) registry[i] = entry; else registry.push(entry);
}

for (const id of SIMPLE) {
  register({
    id,
    on: () => on(id),
    set: (v) => settings.update({ features: { [id]: !!v } }),
  });
}

register({
  id: 'box',
  on: () => settings.get('boxEnabled') !== false,
  set: (v) => settings.update({ boxEnabled: !!v }),
});

const ORDER = ['login', 'cloud', 'print', 'mail', 'box'];
const rank = (id) => (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length);
function list() {
  return [...registry].sort((a, b) => rank(a.id) - rank(b.id)).map((e) => ({
    id: e.id,
    on: !!e.on(),
    ready: e.ready ? !!e.ready() : true,
    provider: e.provider ? e.provider() : '',
    locked: e.locked ? e.locked() : '',
  }));
}

async function set(id, value) {
  const e = registry.find((x) => x.id === id);
  if (!e) throw new Error('Unknown integration');
  const why = e.locked && e.locked();
  if (why) throw new Error(why);
  await e.set(!!value);
  return list().find((x) => x.id === id);
}

module.exports = { on, list, set, register, SIMPLE };
