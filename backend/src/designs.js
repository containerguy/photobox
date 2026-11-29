'use strict';
// Designs für den Abzug: Banner unten (oder Rahmen), je für Querformat und Hochformat.
// Ein Design liefert die Fläche fürs Foto und eine SVG-Ebene, die über das Foto gelegt wird.
// Dieselbe SVG-Ebene zeigt die Web-UI schon über dem Kamerabild, damit der Ausschnitt vorher stimmt.

// Postkarte 100 x 148 mm bei 300 dpi. Genau diese Größe erwartet der SELPHY für randlosen Druck.
const SIZES = { quer: { w: 1872, h: 1248 }, hoch: { w: 1248, h: 1872 } };
const ORIENTATIONS = Object.keys(SIZES);

const SANS = 'DejaVu Sans, Arial, Helvetica, sans-serif';
const SERIF = 'DejaVu Serif, Georgia, Times New Roman, serif';

function escapeXml(s) {
  return String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

// Fester Pseudozufall: dasselbe Design sieht immer gleich aus (Vorschau = Abzug).
function rng(seed) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
}

// Schriftgröße so wählen, dass der Text sicher in die Breite passt
function fit(text, width, base, factor = 0.62) {
  const len = Math.max(1, [...String(text)].length);
  return Math.max(24, Math.min(base, Math.floor(width / (len * factor))));
}

function label(text, { x, y, size, fill, family = SANS, weight = 'bold', style = 'normal', spacing = 0, anchor = 'middle' }) {
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" dominant-baseline="central" font-family="${family}" font-size="${size}" font-weight="${weight}" font-style="${style}" letter-spacing="${spacing}" fill="${fill}">${escapeXml(text)}</text>`;
}

function star(cx, cy, r, fill, opacity = 1) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const a = (Math.PI / 5) * i - Math.PI / 2;
    const rr = i % 2 ? r * 0.42 : r;
    pts.push(`${(cx + Math.cos(a) * rr).toFixed(1)},${(cy + Math.sin(a) * rr).toFixed(1)}`);
  }
  return `<polygon points="${pts.join(' ')}" fill="${fill}" opacity="${opacity}"/>`;
}

function heart(cx, cy, s, fill) {
  return `<path transform="translate(${cx} ${cy}) scale(${s / 32})" d="M0 10 C -4 2 -16 2 -16 -6 C -16 -14 -6 -16 0 -8 C 6 -16 16 -14 16 -6 C 16 2 4 2 0 10 Z" fill="${fill}"/>`;
}

function snowflake(cx, cy, r, stroke, opacity = 1) {
  let s = '';
  for (let i = 0; i < 3; i++) {
    const a = (Math.PI / 3) * i;
    const dx = Math.cos(a) * r, dy = Math.sin(a) * r;
    s += `<line x1="${(cx - dx).toFixed(1)}" y1="${(cy - dy).toFixed(1)}" x2="${(cx + dx).toFixed(1)}" y2="${(cy + dy).toFixed(1)}"/>`;
  }
  return `<g stroke="${stroke}" stroke-width="${Math.max(3, r / 5).toFixed(1)}" stroke-linecap="round" opacity="${opacity}">${s}</g>`;
}

function pumpkin(cx, cy, r) {
  return `<g transform="translate(${cx} ${cy})">
    <rect x="${-r * 0.1}" y="${-r * 1.1}" width="${r * 0.2}" height="${r * 0.4}" rx="${r * 0.08}" fill="#4C7A2A"/>
    <ellipse cx="${-r * 0.45}" cy="0" rx="${r * 0.55}" ry="${r * 0.8}" fill="#F26A0F"/>
    <ellipse cx="${r * 0.45}" cy="0" rx="${r * 0.55}" ry="${r * 0.8}" fill="#F26A0F"/>
    <ellipse cx="0" cy="0" rx="${r * 0.5}" ry="${r * 0.85}" fill="#FF8A1F"/>
    <polygon points="${-r * 0.5},${-r * 0.2} ${-r * 0.2},${-r * 0.2} ${-r * 0.35},${-r * 0.5}" fill="#1A1208"/>
    <polygon points="${r * 0.5},${-r * 0.2} ${r * 0.2},${-r * 0.2} ${r * 0.35},${-r * 0.5}" fill="#1A1208"/>
    <path d="M ${-r * 0.5} ${r * 0.2} Q 0 ${r * 0.7} ${r * 0.5} ${r * 0.2} Q 0 ${r * 0.4} ${-r * 0.5} ${r * 0.2} Z" fill="#1A1208"/>
  </g>`;
}

function bat(cx, cy, s, fill) {
  return `<path transform="translate(${cx} ${cy}) scale(${s / 40})" d="M0 -6 L4 -12 L6 -5 C 14 -14 30 -12 40 -2 C 32 -4 28 0 26 6 C 22 0 16 0 13 6 C 10 2 4 4 0 12 C -4 4 -10 2 -13 6 C -16 0 -22 0 -26 6 C -28 0 -32 -4 -40 -2 C -30 -12 -14 -14 -6 -5 L-4 -12 Z" fill="${fill}"/>`;
}

// Standardaufbau: Foto oben, Banner unten über die ganze Breite
function band({ heights, bg, draw }) {
  return {
    rect(o) {
      const { w, h } = SIZES[o];
      return { x: 0, y: 0, w, h: h - heights[o] };
    },
    svg(o, text) {
      const { w, h } = SIZES[o];
      const bh = heights[o];
      const top = h - bh;
      return `<rect x="0" y="${top}" width="${w}" height="${bh}" fill="${bg}"/>` + draw({ w, top, bh, cy: top + bh / 2, text, o });
    },
  };
}

const H = { quer: 150, hoch: 170 };

const DESIGNS = [
  {
    id: 'klassisch', name: 'Klassisch', group: 'Schlicht',
    ...band({ heights: H, bg: '#FFFFFF', draw: ({ w, cy, text }) => label(text, { x: w / 2, y: cy, size: fit(text, w - 160, 66), fill: '#222222' }) }),
  },
  {
    id: 'ohne', name: 'Ohne Banner', group: 'Schlicht',
    rect(o) { const { w, h } = SIZES[o]; return { x: 0, y: 0, w, h }; },
    svg() { return ''; },
  },
  {
    id: 'dunkel', name: 'Dunkel', group: 'Modern',
    ...band({ heights: H, bg: '#111111', draw: ({ w, cy, text }) => {
      const t = text.toUpperCase();
      return label(t, { x: w / 2, y: cy, size: fit(t, w - 200, 50, 0.86), fill: '#FFFFFF', weight: 'normal', spacing: 8 });
    } }),
  },
  {
    id: 'linie', name: 'Feine Linie', group: 'Modern',
    ...band({ heights: H, bg: '#FFFFFF', draw: ({ w, top, cy, text }) => {
      const t = text.toUpperCase();
      return `<rect x="${w / 2 - 60}" y="${top + 26}" width="120" height="6" rx="3" fill="#E0457B"/>` +
        label(t, { x: w / 2, y: cy + 16, size: fit(t, w - 200, 44, 0.84), fill: '#1B2230', weight: 'bold', spacing: 6 });
    } }),
  },
  {
    id: 'verlauf', name: 'Farbverlauf', group: 'Modern',
    ...band({ heights: H, bg: 'url(#g-verlauf)', draw: ({ w, cy, text }) =>
      '<defs><linearGradient id="g-verlauf" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#E0457B"/><stop offset="1" stop-color="#FF9F43"/></linearGradient></defs>' +
      label(text, { x: w / 2, y: cy, size: fit(text, w - 160, 64), fill: '#FFFFFF' }) }),
  },
  {
    id: 'polaroid', name: 'Sofortbild', group: 'Modern',
    rect(o) {
      const { w, h } = SIZES[o];
      const m = 48, b = o === 'quer' ? 190 : 230;
      return { x: m, y: m, w: w - 2 * m, h: h - m - b };
    },
    svg(o, text) {
      const { w, h } = SIZES[o];
      const r = this.rect(o);
      const cy = r.y + r.h + (h - r.y - r.h) / 2;
      return `<path fill-rule="evenodd" fill="#FFFFFF" d="M0 0 H${w} V${h} H0 Z M${r.x} ${r.y} V${r.y + r.h} H${r.x + r.w} V${r.y} Z"/>` +
        label(text, { x: w / 2, y: cy, size: fit(text, w - 240, 70, 0.58), fill: '#2B2B2B', family: SERIF, weight: 'normal', style: 'italic' });
    },
  },
  {
    id: 'geburtstag', name: 'Geburtstag', group: 'Anlass',
    ...band({ heights: H, bg: '#FFFFFF', draw: ({ w, top, bh, cy, text }) => {
      const rnd = rng(7);
      const colors = ['#E0457B', '#FFB703', '#3A86FF', '#06D6A0', '#8338EC'];
      const size = fit(text, w * 0.72, 64);
      const half = Math.min(w / 2 - 40, ([...text].length * size * 0.62) / 2 + 40);
      let s = '';
      for (let i = 0; i < 70; i++) {
        const x = rnd() * w, y = top + 10 + rnd() * (bh - 20), c = colors[Math.floor(rnd() * colors.length)], r = 6 + rnd() * 9, rot = Math.floor(rnd() * 180);
        const round = rnd() > 0.5;
        if (Math.abs(x - w / 2) < half) continue; // Text bleibt frei
        s += round ? `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(0)}" fill="${c}"/>`
          : `<rect x="${x.toFixed(0)}" y="${y.toFixed(0)}" width="${(r * 2.2).toFixed(0)}" height="${(r * 0.9).toFixed(0)}" rx="3" fill="${c}" transform="rotate(${rot} ${x.toFixed(0)} ${y.toFixed(0)})"/>`;
      }
      return s + label(text, { x: w / 2, y: cy, size, fill: '#C8336A' });
    } }),
  },
  {
    id: 'hochzeit', name: 'Hochzeit', group: 'Anlass',
    ...band({ heights: H, bg: '#FBF6EE', draw: ({ w, top, cy, text }) => {
      const size = fit(text, w * 0.76, 64, 0.58);
      const half = ([...text].length * size * 0.56) / 2 + 60;
      return `<rect x="0" y="${top}" width="${w}" height="5" fill="#B08D57"/>` +
        heart(w / 2 - half, cy, 46, '#B08D57') + heart(w / 2 + half, cy, 46, '#B08D57') +
        label(text, { x: w / 2, y: cy, size, fill: '#6B5330', family: SERIF, weight: 'normal', style: 'italic' });
    } }),
  },
  {
    id: 'weihnachten', name: 'Weihnachten', group: 'Anlass',
    ...band({ heights: H, bg: '#14452F', draw: ({ w, top, bh, cy, text }) => {
      const rnd = rng(24);
      const size = fit(text, w * 0.72, 62);
      const half = ([...text].length * size * 0.62) / 2 + 40;
      let s = `<rect x="0" y="${top}" width="${w}" height="10" fill="#C0392B"/>`;
      for (let i = 0; i < 26; i++) {
        const x = rnd() * w, y = top + 30 + rnd() * (bh - 50), r = 12 + rnd() * 16;
        if (Math.abs(x - w / 2) < half) continue;
        s += snowflake(x, y, r, '#FFFFFF', 0.55 + rnd() * 0.4);
      }
      return s + label(text, { x: w / 2, y: cy + 4, size, fill: '#FFFFFF' });
    } }),
  },
  {
    id: 'silvester', name: 'Silvester', group: 'Anlass',
    ...band({ heights: H, bg: '#0E1530', draw: ({ w, top, bh, cy, text }) => {
      const rnd = rng(31);
      const size = fit(text, w * 0.72, 62);
      const half = ([...text].length * size * 0.62) / 2 + 40;
      let s = '';
      for (let i = 0; i < 40; i++) {
        const x = rnd() * w, y = top + 16 + rnd() * (bh - 32), r = 8 + rnd() * 18;
        if (Math.abs(x - w / 2) < half) continue;
        s += star(x, y, r, '#E8C766', 0.5 + rnd() * 0.5);
      }
      return s + label(text, { x: w / 2, y: cy, size, fill: '#F3D98B' });
    } }),
  },
  {
    id: 'halloween', name: 'Halloween', group: 'Anlass',
    ...band({ heights: H, bg: '#15101C', draw: ({ w, top, bh, cy, text }) => {
      const size = fit(text, w * 0.64, 62);
      const half = ([...text].length * size * 0.62) / 2 + 30;
      const r = bh * 0.3;
      let s = pumpkin(Math.max(r * 1.4, w / 2 - half - r * 1.6), cy + 4, r) + pumpkin(Math.min(w - r * 1.4, w / 2 + half + r * 1.6), cy + 4, r);
      for (const [fx, fy, fs] of [[0.07, 0.35, 44], [0.16, 0.68, 30], [0.93, 0.35, 44], [0.84, 0.68, 30]]) s += bat(w * fx, top + bh * fy, fs, '#7B4BB7');
      return s + label(text, { x: w / 2, y: cy, size, fill: '#FF8A1F' });
    } }),
  },
];

const BY_ID = new Map(DESIGNS.map((d) => [d.id, d]));
const get = (id) => BY_ID.get(String(id)) || null;
const validOrientation = (o) => ORIENTATIONS.includes(o);

// Ganze Ebene für den Abzug (durchsichtig, wo das Foto liegt)
function overlaySvg(id, orientation, text) {
  const d = get(id);
  if (!d || !validOrientation(orientation)) throw new Error('Unbekanntes Design');
  const { w, h } = SIZES[orientation];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${d.svg(orientation, String(text || '').slice(0, 80))}</svg>`;
}

// Für die Web-UI: Fläche des Fotos als Anteil der Abzugsfläche
function describe(d) {
  const rect = {};
  for (const o of ORIENTATIONS) {
    const { w, h } = SIZES[o];
    const r = d.rect(o);
    rect[o] = { x: r.x / w, y: r.y / h, w: r.w / w, h: r.h / h };
  }
  return { id: d.id, name: d.name, group: d.group, rect };
}

// Einstellungen auswerten: welche Designs sind erlaubt, was ist voreingestellt
function resolve(s) {
  const wanted = Array.isArray(s.designs) ? s.designs.filter((id) => BY_ID.has(id)) : [];
  const enabled = wanted.length ? DESIGNS.filter((d) => wanted.includes(d.id)) : DESIGNS.slice();
  const ids = enabled.map((d) => d.id);
  // Alte Einstellung "Leiste aus" bleibt wirksam, solange kein Design gewählt wurde
  const def = ids.includes(s.defaultDesign) ? s.defaultDesign
    : s.overlay === false && ids.includes('ohne') ? 'ohne'
      : ids.includes('klassisch') ? 'klassisch' : ids[0];
  const orientation = ['wahl', 'quer', 'hoch'].includes(s.orientation) ? s.orientation : 'wahl';
  const defaultOrientation = orientation !== 'wahl' ? orientation : (validOrientation(s.defaultOrientation) ? s.defaultOrientation : 'quer');
  return { enabled, ids, defaultDesign: def, orientation, defaultOrientation };
}

// Text auf dem Banner aus der Vorlage des Admins
function bannerText(template, party) {
  const t = String(template || '').trim() || '{party}  ·  {datum}';
  if (!party) return '';
  return t.replace(/\{party\}/gi, party.name).replace(/\{datum\}/gi, party.date_label).slice(0, 80);
}

module.exports = { DESIGNS, SIZES, ORIENTATIONS, get, validOrientation, overlaySvg, describe, resolve, bannerText, escapeXml };
