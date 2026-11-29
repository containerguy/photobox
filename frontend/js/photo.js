// Bilder im Browser verkleinern, bevor sie hochgeladen werden (Handyfotos sind oft 10+ MB).

export function canvasToBlob(canvas, quality = 0.9) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Bild konnte nicht erzeugt werden'))), 'image/jpeg', quality));
}

export function shrinkFile(file, max = 2400) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s);
      c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      canvasToBlob(c).then(resolve, reject);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Dieses Bildformat geht leider nicht.')); };
    img.src = url;
  });
}

// Foto aufs Gerät: iPhone über das Teilen-Menü (direkt "Bild sichern"), sonst normaler Download
export async function saveToDevice(url, filename) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error('Download fehlgeschlagen');
  const blob = await res.blob();
  const file = new File([blob], filename, { type: 'image/jpeg' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return 'shared'; } catch (e) { if (e.name === 'AbortError') return 'aborted'; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  return 'downloaded';
}

// Tippfehler in Mail-Domains erkennen ("gmial.com" -> "gmail.com")
export const DOMAINS = ['gmail.com', 'web.de', 'gmx.de', 't-online.de', 'icloud.com', 'outlook.de', 'outlook.com', 'hotmail.com', 'hotmail.de', 'yahoo.de', 'yahoo.com', 'gmx.net', 'freenet.de', 'posteo.de', 'me.com', 'live.de', 'mail.de', 'arcor.de'];
function dist(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
export function suggestEmail(addr) {
  const m = /^([^@\s]+)@([^@\s]+)$/.exec(String(addr).trim().toLowerCase());
  if (!m || DOMAINS.includes(m[2])) return null;
  let best = null;
  for (const d of DOMAINS) {
    const x = dist(m[2], d);
    if (x > 0 && x <= 2 && (!best || x < best.x)) best = { d, x };
  }
  return best ? `${m[1]}@${best.d}` : null;
}
export const looksLikeEmail = (s) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(String(s).trim());
