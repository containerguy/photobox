'use strict';
// Designs for the print: banner at the bottom (or a frame), each for landscape and portrait.
// A design provides the area for the photo and an SVG layer that is placed over the photo.
// The web UI shows the same SVG layer over the camera picture, so the crop is right beforehand.
// Ids ('klassisch', 'quer', 'hoch', ...) are stored with each photo and stay as they are; names are translated in the web UI.

// Postcard 100 x 148 mm at 300 dpi. The SELPHY expects exactly this size for borderless printing.
const SIZES = { quer: { w: 1872, h: 1248 }, hoch: { w: 1248, h: 1872 } };
const ORIENTATIONS = Object.keys(SIZES);

// Fonts from backend/fonts (free licenses). k = average character width as a share of the font size, estimated generously.
const FALLBACK = 'DejaVu Sans, Arial, Helvetica, sans-serif';
const font = (family, weight, k) => ({ family: `${family}, ${FALLBACK}`, weight, k });
const FONTS = {
  poppins: font('Poppins', 600, 0.64),
  poppinsBold: font('Poppins', 700, 0.66),
  montserrat: font('Montserrat', 400, 0.70),
  montserratBold: font('Montserrat', 600, 0.72),
  caveat: font('Caveat', 700, 0.44),
  fredoka: font('Fredoka', 600, 0.60),
  greatVibes: font('Great Vibes', 400, 0.42),
  christmas: font('Mountains of Christmas', 700, 0.52),
  limelight: font('Limelight', 400, 0.68),
  creepster: font('Creepster', 400, 0.50),
};

function escapeXml(s) {
  return String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

// Fixed pseudo-randomness: the same design always looks the same (preview = print).
function rng(seed) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
}

// Choose the font size so the text safely fits the width
function fit(text, width, base, f, spacing = 0) {
  const len = Math.max(1, [...String(text)].length);
  return Math.max(24, Math.min(base, Math.floor((width - len * spacing) / (len * f.k))));
}
// Width the text really takes up (fit() never goes below 24 px, so a long text can be wider than asked for)
const textWidth = (text, size, f, spacing = 0) => [...String(text)].length * (size * f.k + spacing);
// Half the width of the text: decorations keep this much space free in the middle
const halfWidth = (text, size, f, pad) => ([...String(text)].length * size * f.k) / 2 + pad;

function label(text, { x, y, size, fill, f, spacing = 0 }) {
  return `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" font-family="${f.family}" font-size="${size}" font-weight="${f.weight}" letter-spacing="${spacing}" fill="${fill}">${escapeXml(text)}</text>`;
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

// Own logo (logo.js) in a box, keeping its aspect ratio. logo = { uri, w, h } or null.
function logoImage(logo, cx, cy, maxW, maxH) {
  const k = Math.min(maxW / logo.w, maxH / logo.h);
  const w = Math.round(logo.w * k), h = Math.round(logo.h * k);
  return `<image x="${Math.round(cx - w / 2)}" y="${Math.round(cy - h / 2)}" width="${w}" height="${h}" href="${logo.uri}" xlink:href="${logo.uri}"/>`;
}
// Width a logo takes up at this height (for keeping the text clear of it)
const logoWidth = (logo, maxW, maxH) => (logo ? Math.round(logo.w * Math.min(maxW / logo.w, maxH / logo.h)) : 0);

// Parallel slanted stripes between x0 and x1 (like a sash), from y0 to y1
function slants(x0, x1, y0, y1, fill, n = 3) {
  const lean = (y1 - y0) * 0.45, sw = (x1 - x0 - lean) / (2 * n - 1);
  let s = '';
  for (let i = 0; i < n; i++) {
    const x = x0 + i * 2 * sw;
    s += `<polygon points="${x.toFixed(1)},${y1} ${(x + lean).toFixed(1)},${y0} ${(x + lean + sw).toFixed(1)},${y0} ${(x + sw).toFixed(1)},${y1}" fill="${fill}"/>`;
  }
  return s;
}

// Standard layout: photo on top, banner at the bottom across the full width
function band({ heights, bg, draw }) {
  return {
    rect(o) {
      const { w, h } = SIZES[o];
      return { x: 0, y: 0, w, h: h - heights[o] };
    },
    svg(o, text, logo = null) {
      const { w, h } = SIZES[o];
      const bh = heights[o];
      const top = h - bh;
      return `<rect x="0" y="${top}" width="${w}" height="${bh}" fill="${bg}"/>` + draw({ w, top, bh, cy: top + bh / 2, text, o, logo });
    },
  };
}

const H = { quer: 150, hoch: 170 };

const DESIGNS = [
  {
    id: 'klassisch', name: 'Classic', group: 'Simple',
    ...band({ heights: H, bg: '#FFFFFF', draw: ({ w, cy, text }) => label(text, { x: w / 2, y: cy, size: fit(text, w - 160, 66, FONTS.poppins), fill: '#222222', f: FONTS.poppins }) }),
  },
  {
    id: 'ohne', name: 'No banner', group: 'Simple',
    rect(o) { const { w, h } = SIZES[o]; return { x: 0, y: 0, w, h }; },
    svg() { return ''; },
  },
  {
    id: 'dunkel', name: 'Dark', group: 'Modern',
    ...band({ heights: H, bg: '#111111', draw: ({ w, cy, text }) => {
      const t = text.toUpperCase();
      return label(t, { x: w / 2, y: cy, size: fit(t, w - 200, 48, FONTS.montserrat, 8), fill: '#FFFFFF', f: FONTS.montserrat, spacing: 8 });
    } }),
  },
  {
    id: 'linie', name: 'Fine line', group: 'Modern',
    ...band({ heights: H, bg: '#FFFFFF', draw: ({ w, top, cy, text }) => {
      const t = text.toUpperCase();
      return `<rect x="${w / 2 - 60}" y="${top + 26}" width="120" height="6" rx="3" fill="#E0457B"/>` +
        label(t, { x: w / 2, y: cy + 16, size: fit(t, w - 200, 44, FONTS.montserratBold, 6), fill: '#1B2230', f: FONTS.montserratBold, spacing: 6 });
    } }),
  },
  {
    id: 'verlauf', name: 'Gradient', group: 'Modern',
    ...band({ heights: H, bg: 'url(#g-verlauf)', draw: ({ w, cy, text }) =>
      '<defs><linearGradient id="g-verlauf" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#E0457B"/><stop offset="1" stop-color="#FF9F43"/></linearGradient></defs>' +
      label(text, { x: w / 2, y: cy, size: fit(text, w - 160, 64, FONTS.poppinsBold), fill: '#FFFFFF', f: FONTS.poppinsBold }) }),
  },
  {
    id: 'polaroid', name: 'Instant photo', group: 'Modern',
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
        label(text, { x: w / 2, y: cy, size: fit(text, w - 240, 96, FONTS.caveat), fill: '#2B2B2B', f: FONTS.caveat });
    },
  },
  {
    id: 'geburtstag', name: 'Birthday', group: 'Occasion',
    ...band({ heights: H, bg: '#FFFFFF', draw: ({ w, top, bh, cy, text }) => {
      const rnd = rng(7);
      const colors = ['#E0457B', '#FFB703', '#3A86FF', '#06D6A0', '#8338EC'];
      const size = fit(text, w * 0.72, 70, FONTS.fredoka);
      const half = Math.min(w / 2 - 40, halfWidth(text, size, FONTS.fredoka, 40));
      let s = '';
      for (let i = 0; i < 70; i++) {
        const x = rnd() * w, y = top + 10 + rnd() * (bh - 20), c = colors[Math.floor(rnd() * colors.length)], r = 6 + rnd() * 9, rot = Math.floor(rnd() * 180);
        const round = rnd() > 0.5;
        if (Math.abs(x - w / 2) < half) continue; // keep the text free
        s += round ? `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(0)}" fill="${c}"/>`
          : `<rect x="${x.toFixed(0)}" y="${y.toFixed(0)}" width="${(r * 2.2).toFixed(0)}" height="${(r * 0.9).toFixed(0)}" rx="3" fill="${c}" transform="rotate(${rot} ${x.toFixed(0)} ${y.toFixed(0)})"/>`;
      }
      return s + label(text, { x: w / 2, y: cy, size, fill: '#C8336A', f: FONTS.fredoka });
    } }),
  },
  {
    id: 'hochzeit', name: 'Wedding', group: 'Occasion',
    ...band({ heights: H, bg: '#FBF6EE', draw: ({ w, top, cy, text }) => {
      const size = fit(text, w * 0.76, 92, FONTS.greatVibes);
      const half = halfWidth(text, size, FONTS.greatVibes, 70);
      return `<rect x="0" y="${top}" width="${w}" height="5" fill="#B08D57"/>` +
        heart(w / 2 - half, cy, 46, '#B08D57') + heart(w / 2 + half, cy, 46, '#B08D57') +
        label(text, { x: w / 2, y: cy + 4, size, fill: '#6B5330', f: FONTS.greatVibes });
    } }),
  },
  {
    id: 'weihnachten', name: 'Christmas', group: 'Occasion',
    ...band({ heights: H, bg: '#14452F', draw: ({ w, top, bh, cy, text }) => {
      const rnd = rng(24);
      const size = fit(text, w * 0.72, 80, FONTS.christmas);
      const half = halfWidth(text, size, FONTS.christmas, 40);
      let s = `<rect x="0" y="${top}" width="${w}" height="10" fill="#C0392B"/>`;
      for (let i = 0; i < 26; i++) {
        const x = rnd() * w, y = top + 30 + rnd() * (bh - 50), r = 12 + rnd() * 16;
        if (Math.abs(x - w / 2) < half) continue;
        s += snowflake(x, y, r, '#FFFFFF', 0.55 + rnd() * 0.4);
      }
      return s + label(text, { x: w / 2, y: cy + 4, size, fill: '#FFFFFF', f: FONTS.christmas });
    } }),
  },
  {
    id: 'silvester', name: "New Year's Eve", group: 'Occasion',
    ...band({ heights: H, bg: '#0E1530', draw: ({ w, top, bh, cy, text }) => {
      const rnd = rng(31);
      const size = fit(text, w * 0.72, 62, FONTS.limelight);
      const half = halfWidth(text, size, FONTS.limelight, 40);
      let s = '';
      for (let i = 0; i < 40; i++) {
        const x = rnd() * w, y = top + 16 + rnd() * (bh - 32), r = 8 + rnd() * 18;
        if (Math.abs(x - w / 2) < half) continue;
        s += star(x, y, r, '#E8C766', 0.5 + rnd() * 0.5);
      }
      return s + label(text, { x: w / 2, y: cy, size, fill: '#F3D98B', f: FONTS.limelight });
    } }),
  },
  {
    id: 'halloween', name: 'Halloween', group: 'Occasion',
    ...band({ heights: H, bg: '#15101C', draw: ({ w, top, bh, cy, text }) => {
      const size = fit(text, w * 0.64, 84, FONTS.creepster);
      const half = halfWidth(text, size, FONTS.creepster, 30);
      const r = bh * 0.3;
      let s = pumpkin(Math.max(r * 1.4, w / 2 - half - r * 1.6), cy + 4, r) + pumpkin(Math.min(w - r * 1.4, w / 2 + half + r * 1.6), cy + 4, r);
      for (const [fx, fy, fs] of [[0.07, 0.35, 44], [0.16, 0.68, 30], [0.93, 0.35, 44], [0.84, 0.68, 30]]) s += bat(w * fx, top + bh * fy, fs, '#7B4BB7');
      return s + label(text, { x: w / 2, y: cy + 2, size, fill: '#FF8A1F', f: FONTS.creepster });
    } }),
  },
  // Fan designs in red, black and white. They have a slot for the own logo (logo.js):
  // without a logo they only use neutral shapes, no club symbols.
  {
    id: 'fanschal', name: 'Scarf', group: 'Fan', logo: true,
    ...band({ heights: { quer: 190, hoch: 210 }, bg: '#111111', draw: function scarf({ w, top, bh, cy, text, o, logo, plain = false }) {
      const t = text.toUpperCase();
      const narrow = o === 'hoch'; // portrait: narrower scarf ends, only one logo, so the text stays large enough
      const block = Math.round(bh * (narrow ? 0.32 : 0.62)); // red-white-red block at each end, like the end of a scarf
      const spacing = narrow ? 3 : 6;
      const lh = bh * 0.7, lw = logoWidth(logo, bh * 1.2, lh);
      const inner = w - 2 * (24 + block + 30); // between the scarf ends
      const lx = 24 + block + 30 + lw / 2; // center of the left logo
      let textX = w / 2, room = plain ? inner : inner - 2 * (bh * 0.32 + 40);
      if (logo && narrow) { room = inner - lw - 60; textX = (24 + block + 30 + lw + 30 + w - 24 - block - 30) / 2; }
      else if (logo) room = inner - 2 * (lw + 40);
      const size = fit(t, room, 60, FONTS.montserratBold, spacing);
      // A long text gets the whole width between the scarf ends: then without logo and stars
      if (!plain && textWidth(t, size, FONTS.montserratBold, spacing) > room) return scarf({ w, top, bh, cy, text, o, logo: null, plain: true });
      const half = halfWidth(t, size, FONTS.montserratBold, 0) + (t.length * spacing) / 2;
      let s = `<rect x="0" y="${top + 14}" width="${w}" height="10" fill="#E32221"/><rect x="0" y="${top + bh - 24}" width="${w}" height="10" fill="#E32221"/>`;
      for (const x0 of [24, w - 24 - block]) {
        const sw = block / 5;
        s += `<rect x="${x0}" y="${top + 34}" width="${block}" height="${bh - 68}" fill="#E32221"/>` +
          `<rect x="${(x0 + sw).toFixed(1)}" y="${top + 34}" width="${sw.toFixed(1)}" height="${bh - 68}" fill="#FFFFFF"/>` +
          `<rect x="${(x0 + 3 * sw).toFixed(1)}" y="${top + 34}" width="${sw.toFixed(1)}" height="${bh - 68}" fill="#FFFFFF"/>`;
      }
      if (logo && narrow) {
        s += logoImage(logo, lx, cy, bh * 1.2, lh);
      } else if (logo) {
        const gap = half + 30 + lw / 2;
        s += logoImage(logo, Math.max(lx, w / 2 - gap), cy, bh * 1.2, lh) + logoImage(logo, Math.min(w - lx, w / 2 + gap), cy, bh * 1.2, lh);
      } else if (!plain) {
        const r = bh * 0.16;
        s += star(Math.max(24 + block + 30 + r, w / 2 - half - 30 - r), cy, r, '#E32221') + star(Math.min(w - 24 - block - 30 - r, w / 2 + half + 30 + r), cy, r, '#E32221');
      }
      return s + label(t, { x: textX, y: cy, size, fill: '#FFFFFF', f: FONTS.montserratBold, spacing });
    } }),
  },
  {
    id: 'stadion', name: 'Stadium', group: 'Fan', logo: true,
    rect(o) {
      const { w, h } = SIZES[o];
      const m = 40, b = o === 'quer' ? 210 : 250;
      return { x: m, y: m, w: w - 2 * m, h: h - m - b };
    },
    svg(o, text, logo = null) {
      const { w, h } = SIZES[o];
      const r = this.rect(o);
      const y0 = r.y + r.h + 26, y1 = h - 34; // banner area below the photo
      const bh = y1 - y0, cy = y0 + bh / 2;
      const sash = Math.round(bh * 1.25);
      const lh = bh * 0.92;
      const layout = (lg) => {
        const lw = logoWidth(lg, bh * 1.6, lh);
        const room = lg ? w - 2 * r.x - lw - sash - 100 : w - 2 * (r.x + sash + 40);
        return { lw, room, size: fit(text, room, 72, FONTS.poppinsBold) };
      };
      let l = layout(logo);
      // A long text gets the room of the logo
      if (logo && textWidth(text, l.size, FONTS.poppinsBold) > l.room) { logo = null; l = layout(null); }
      const { lw, size } = l;
      const textX = logo ? (r.x + 30 + lw + w - r.x - sash - 30) / 2 : w / 2;
      let s = `<path fill-rule="evenodd" fill="#111111" d="M0 0 H${w} V${h} H0 Z M${r.x} ${r.y} V${r.y + r.h} H${r.x + r.w} V${r.y} Z"/>` +
        `<rect x="${r.x - 10}" y="${r.y - 10}" width="${r.w + 20}" height="${r.h + 20}" fill="none" stroke="#E32221" stroke-width="8"/>` +
        slants(w - r.x - sash, w - r.x, y0, y1, '#E32221');
      s += logo ? logoImage(logo, r.x + 10 + lw / 2, cy, bh * 1.6, lh) : slants(r.x, r.x + sash, y0, y1, '#E32221');
      return s + label(text, { x: textX, y: cy, size, fill: '#FFFFFF', f: FONTS.poppinsBold });
    },
  },
];

const BY_ID = new Map(DESIGNS.map((d) => [d.id, d]));
const get = (id) => BY_ID.get(String(id)) || null;
const validOrientation = (o) => ORIENTATIONS.includes(o);

// Whole layer for the print (transparent where the photo is)
// logo: the own logo { uri, w, h } (logo.js) for designs with a logo slot, otherwise null
function overlaySvg(id, orientation, text, logo = null) {
  const d = get(id);
  if (!d || !validOrientation(orientation)) throw new Error('Unknown design');
  const { w, h } = SIZES[orientation];
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${d.svg(orientation, String(text || '').slice(0, 80), d.logo ? logo : null)}</svg>`;
}

// For the web UI: area of the photo as a share of the print area
function describe(d) {
  const rect = {};
  for (const o of ORIENTATIONS) {
    const { w, h } = SIZES[o];
    const r = d.rect(o);
    rect[o] = { x: r.x / w, y: r.y / h, w: r.w / w, h: r.h / h };
  }
  return { id: d.id, name: d.name, group: d.group, logo: !!d.logo, rect };
}

// Evaluate the settings: which designs are allowed, what is the default
function resolve(s) {
  const wanted = Array.isArray(s.designs) ? s.designs.filter((id) => BY_ID.has(id)) : [];
  const enabled = wanted.length ? DESIGNS.filter((d) => wanted.includes(d.id)) : DESIGNS.slice();
  const ids = enabled.map((d) => d.id);
  // The old setting "banner off" stays in effect as long as no design was chosen
  // The look (UI theme) can bring its own default design, see settings.themePresets
  const preset = s.themePresets && s.themePresets[s.uiTheme] && s.themePresets[s.uiTheme].design;
  const def = ids.includes(preset) ? preset
    : ids.includes(s.defaultDesign) ? s.defaultDesign
    : s.overlay === false && ids.includes('ohne') ? 'ohne'
      : ids.includes('klassisch') ? 'klassisch' : ids[0];
  const orientation = ['wahl', 'quer', 'hoch'].includes(s.orientation) ? s.orientation : 'wahl';
  const defaultOrientation = orientation !== 'wahl' ? orientation : (validOrientation(s.defaultOrientation) ? s.defaultOrientation : 'quer');
  return { enabled, ids, defaultDesign: def, orientation, defaultOrientation };
}

// Text on the banner: the admin's template (name + date) or the date only.
// Placeholders: {party} = party name, {date} = date ({datum} is the older German spelling and still works).
const TEXT_MODES = ['party', 'datum'];
function bannerText(template, party, mode = 'party') {
  if (!party) return '';
  if (mode === 'datum') return String(party.date_label).slice(0, 80);
  const t = String(template || '').trim() || '{party}  ·  {date}';
  return t.replace(/\{party\}/gi, party.name).replace(/\{(?:date|datum)\}/gi, party.date_label).slice(0, 80);
}

// Which text applies: the guest's wish only if the admin allows the choice
function resolveText(s, want) {
  const def = TEXT_MODES.includes(s.bannerMode) ? s.bannerMode : 'party';
  const choice = s.bannerChoice !== false;
  return { mode: choice && TEXT_MODES.includes(want) ? want : def, default: def, choice };
}

module.exports = { TEXT_MODES, resolveText, FONTS, DESIGNS, SIZES, ORIENTATIONS, get, validOrientation, overlaySvg, describe, resolve, bannerText, escapeXml };
