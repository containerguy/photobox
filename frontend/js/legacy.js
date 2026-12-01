// Until the rename the app stored its entries under "fotobox-…". Copies them once to the new names,
// so paired tablets and guest phones keep their device, name and settings. Must be imported first.
const KEYS = ['geraet', 'name', 'mail', 'name-auto', 'lang', 'ui', 'aushang-wlan', 'aushang-code'];
try {
  for (const k of KEYS) {
    const old = localStorage.getItem('fotobox-' + k);
    if (old === null) continue;
    if (localStorage.getItem('photobox-' + k) === null) localStorage.setItem('photobox-' + k, old);
    localStorage.removeItem('fotobox-' + k);
  }
} catch { /* without storage there is nothing to move */ }
