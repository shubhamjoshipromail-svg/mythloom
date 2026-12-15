// Pixel art pipeline. Two sources feed the same store:
//  - sprites Claude drew as 16x16 palette-indexed text grids (creatures, people, items)
//  - procedural art made here: terrain textures from the region's colours and materials,
//    and stand-in sprites for anything Claude has not drawn yet (or drew badly).
import { T, SPRITE_SIZE as S } from '../engine/constants.js';
import { RNG, hashSeed } from '../engine/rng.js';

const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
export const hexToRgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const rgb = (r, g, b) => `rgb(${Math.max(0, Math.min(255, r | 0))},${Math.max(0, Math.min(255, g | 0))},${Math.max(0, Math.min(255, b | 0))})`;
export const shade = (hex, f) => { const [r, g, b] = hexToRgb(hex); return f >= 0 ? rgb(r + (255 - r) * f, g + (255 - g) * f, b + (255 - b) * f) : rgb(r * (1 + f), g * (1 + f), b * (1 + f)); };
export const mix = (a, b, t) => { const A = hexToRgb(a), B = hexToRgb(b); return rgb(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t); };
export const lum = (hex) => { const [r, g, b] = hexToRgb(hex); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };

// engine-drawn fixtures, in palette indices (0 outline .. 5 highlight, 8/9 warm accents)
const FIXTURES = {
  chest: ['................', '................', '................', '....00000000....', '...0888888880...', '..088999999880..', '..089999999980..', '..000000000000..', '..087775577780..', '..087775577780..', '..087777777780..', '..088888888880..', '..000000000000..', '................', '................', '................'],
  shrine: ['.......00.......', '......0550......', '.....055550.....', '......0550......', '.......00.......', '....00000000....', '...0444444440...', '...0433333340...', '....03333330....', '....03353330....', '....03333330....', '....03333330....', '...0433333340...', '..044444444440..', '..000000000000..', '................'],
  lore: ['................', '................', '....00000000....', '...0444444440...', '..044444444440..', '..043322332340..', '..044444444440..', '..043323322340..', '..044444444440..', '..043322323340..', '..044444444440..', '..043333333340..', '..033333333330..', '..000000000000..', '................', '................'],
  gold: ['................', '................', '................', '................', '................', '................', '................', '......0000......', '.....099990.....', '....09955990....', '...0999999990...', '...0899999980...', '....08888880....', '.....000000.....', '................', '................'],
  ally: ['................', '.....000000.....', '....05555550....', '...0555555550...', '...0550550550...', '...0555555550...', '...0455555540...', '....04555540....', '...0445555440...', '..044455554440..', '..044455554440..', '..0444.55.4440..', '...044....440...', '....00....00....', '................', '................'],
};

export class Art {
  constructor() { this.palette = []; this.sprites = new Map(); this.white = new Map(); this.rows = {}; this.tiles = null; }
  setPalette(p) { this.palette = p.slice(); this.sprites.clear(); this.white.clear(); for (const k of Object.keys(this.rows)) this.bake(k, this.rows[k]); for (const k of Object.keys(FIXTURES)) this.bake(k, FIXTURES[k]); }
  has(key) { return !!this.rows[key]; }
  addRows(map) { for (const k of Object.keys(map)) { this.rows[k] = map[k]; this.bake(k, map[k]); } }
  bake(key, rows) {
    const c = mk(S, S), g = c.getContext('2d');
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const ch = rows[y][x]; if (ch === '.') continue;
      g.fillStyle = this.palette[parseInt(ch, 16)] || '#f0f'; g.fillRect(x, y, 1, 1);
    }
    this.sprites.set(key, c); this.white.delete(key);
  }
  // hint: 'creature' | 'person' | 'item' | 'boss' | 'scenery'
  get(key, hint = 'creature') {
    let c = this.sprites.get(key);
    if (!c) { this.bake(key, proceduralSprite(key, hint)); c = this.sprites.get(key); }
    return c;
  }
  getWhite(key, hint) { // flat silhouette for hit flashes
    let c = this.white.get(key);
    if (!c) { const src = this.get(key, hint); c = mk(S, S); const g = c.getContext('2d'); g.drawImage(src, 0, 0); g.globalCompositeOperation = 'source-in'; g.fillStyle = '#fff'; g.fillRect(0, 0, S, S); this.white.set(key, c); }
    return c;
  }
  dataUrl(key, hint, scale = 4) { const c = mk(S * scale, S * scale), g = c.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(this.get(key, hint), 0, 0, S * scale, S * scale); return c.toDataURL(); }
  buildTiles(pack, seed) { this.tiles = buildTileset(pack, seed); }
}

// Mirror-symmetric stand-in, deterministic per key, coloured from the shared palette indices.
function proceduralSprite(key, hint) {
  const rng = new RNG(hashSeed('spr:' + key));
  const grid = Array.from({ length: S }, () => Array(S).fill('.'));
  const hue = 6 + 2 * rng.int(0, 4), dark = hue.toString(16), light = (hue + 1).toString(16);
  const item = hint === 'item';
  const x0 = item ? 4 : hint === 'boss' ? 1 : 3, y0 = item ? 4 : hint === 'boss' ? 1 : 2, y1 = item ? 12 : 14;
  for (let y = y0; y <= y1; y++) for (let x = x0; x < 8; x++) {
    const cx = (8 - x) / (8 - x0), cy = (y - y0) / (y1 - y0);
    let p = 0.95 - cx * 0.75;                     // denser toward the centre line
    if (!item) { if (cy < 0.3) p -= cx * 0.5 - 0.15; if (cy > 0.8) p = x >= 6 ? 0.1 : x >= 4 ? 0.85 : 0.1; } // head, then legs
    if (rng.next() < p) { const ch = rng.next() < 0.3 ? light : dark; grid[y][x] = ch; grid[y][15 - x] = ch; }
  }
  if (!item && hint !== 'boss' && hint !== 'scenery') { grid[y0 + 2][6] = '5'; grid[y0 + 2][9] = '5'; } // eyes
  if (hint === 'boss') { grid[y0 + 3][5] = '9'; grid[y0 + 3][10] = '9'; }
  // outline pass
  const out = grid.map((r) => r.slice());
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    if (grid[y][x] !== '.') continue;
    if ((grid[y - 1]?.[x] ?? '.') !== '.' || (grid[y + 1]?.[x] ?? '.') !== '.' || (grid[y][x - 1] ?? '.') !== '.' || (grid[y][x + 1] ?? '.') !== '.') out[y][x] = '0';
  }
  return out.map((r) => r.join(''));
}

// ---------- terrain ----------
const VARIANTS = 4;
function paint(fn) { const c = mk(S, S); fn(c.getContext('2d')); return c; }
function speckle(g, rng, colors, n) { for (let i = 0; i < n; i++) { g.fillStyle = rng.pick(colors); g.fillRect(rng.int(0, S - 1), rng.int(0, S - 1), 1, 1); } }

function floorTile(g, rng, base, mat) {
  g.fillStyle = base; g.fillRect(0, 0, S, S);
  const d1 = shade(base, -0.14), d2 = shade(base, -0.28), l1 = shade(base, 0.1), l2 = shade(base, 0.2);
  switch (mat) {
    case 'wood': for (let y = 0; y < S; y += 4) { g.fillStyle = d2; g.fillRect(0, y, S, 1); g.fillStyle = d1; g.fillRect(rng.int(2, 13), y + 1, 1, 3); } speckle(g, rng, [l1, d1], 8); break;
    case 'tile': g.fillStyle = d2; g.fillRect(0, 0, S, 1); g.fillRect(0, 8, S, 1); g.fillRect(0, 0, 1, S); g.fillRect(8, 0, 1, S); g.fillStyle = l1; g.fillRect(1, 1, 7, 1); g.fillRect(9, 9, 7, 1); speckle(g, rng, [d1], 4); break;
    case 'metal': g.fillStyle = d2; g.fillRect(0, 0, S, 1); g.fillRect(0, 0, 1, S); g.fillStyle = l2; g.fillRect(2, 2, 1, 1); g.fillRect(13, 2, 1, 1); g.fillRect(2, 13, 1, 1); g.fillRect(13, 13, 1, 1); g.fillStyle = d1; for (let i = 0; i < 3; i++) g.fillRect(rng.int(3, 10), rng.int(4, 12), rng.int(2, 4), 1); break;
    case 'sand': for (let i = 0; i < 4; i++) { g.fillStyle = i % 2 ? l1 : d1; const y = rng.int(1, 14), x = rng.int(0, 8); g.fillRect(x, y, rng.int(3, 7), 1); } speckle(g, rng, [l2, d1], 10); break;
    case 'snow': speckle(g, rng, [l2, l1, l1, d1], 22); break;
    case 'flesh': g.fillStyle = d2; for (let i = 0; i < 3; i++) { let x = rng.int(0, 15), y = rng.int(0, 15); for (let k = 0; k < 6; k++) { g.fillRect(x, y, 1, 1); x = (x + rng.int(-1, 1) + S) % S; y = (y + 1) % S; } } speckle(g, rng, [l1], 8); break;
    case 'crystal': g.fillStyle = l2; for (let i = 0; i < 3; i++) { const x = rng.int(1, 12), y = rng.int(1, 12); g.fillRect(x, y, 2, 1); g.fillRect(x + 1, y + 1, 2, 1); } speckle(g, rng, [d1, d2], 10); break;
    case 'moss': for (let i = 0; i < 5; i++) { g.fillStyle = rng.pick([d1, l1]); const x = rng.int(0, 12), y = rng.int(0, 12); g.fillRect(x, y, rng.int(2, 4), rng.int(2, 3)); } speckle(g, rng, [d2, l2], 10); break;
    case 'dirt': speckle(g, rng, [d1, d1, d2, l1], 26); break;
    default: // stone: irregular flagstones
      g.fillStyle = d2; { const y = rng.int(5, 10); g.fillRect(0, y, S, 1); g.fillRect(rng.int(3, 12), 0, 1, y); g.fillRect(rng.int(3, 12), y, 1, S - y); } speckle(g, rng, [d1, l1], 12);
  }
}
function wallTile(g, rng, base, mat, floorBase, front) {
  // `front` walls have open ground below them, so they show a lit face; others are just the top
  const top = shade(base, 0.12), d1 = shade(base, -0.2), d2 = shade(base, -0.4), l1 = shade(base, 0.25);
  if (mat === 'trees' || mat === 'hedge' || mat === 'coral') {
    g.fillStyle = floorBase; g.fillRect(0, 0, S, S);
    if (mat === 'trees') { g.fillStyle = d2; g.fillRect(7, 11, 2, 5); }
    for (let i = 0; i < 9; i++) { g.fillStyle = rng.pick([base, top, d1, l1]); const x = rng.int(1, 10), y = rng.int(0, mat === 'trees' ? 8 : 11); g.fillRect(x, y, rng.int(3, 5), rng.int(3, 4)); }
    g.fillStyle = d2; g.fillRect(2, mat === 'trees' ? 11 : 14, 12, 1);
    return;
  }
  g.fillStyle = top; g.fillRect(0, 0, S, S);
  const faceY = front ? 9 : S;
  if (front) { g.fillStyle = base; g.fillRect(0, faceY, S, S - faceY); g.fillStyle = d2; g.fillRect(0, S - 1, S, 1); g.fillStyle = l1; g.fillRect(0, faceY, S, 1); }
  switch (mat) {
    case 'brick': g.fillStyle = d1; for (let y = front ? faceY + 3 : 3; y < S; y += 4) { g.fillRect(0, y, S, 1); for (let x = (y % 8 ? 3 : 7); x < S; x += 8) g.fillRect(x, y - 3, 1, 3); } break;
    case 'metal': g.fillStyle = d1; g.fillRect(0, 0, 1, S); g.fillRect(8, 0, 1, S); g.fillStyle = l1; g.fillRect(3, 3, 1, 1); g.fillRect(11, 3, 1, 1); break;
    case 'crystal': case 'ice': g.fillStyle = l1; for (let i = 0; i < 4; i++) { const x = rng.int(1, 12), y = rng.int(1, 10); g.fillRect(x, y, 1, 3); g.fillRect(x + 1, y + 1, 1, 3); } break;
    case 'bone': g.fillStyle = l1; for (let i = 0; i < 4; i++) { const x = rng.int(1, 10), y = rng.int(1, 12); g.fillRect(x, y, 4, 1); g.fillRect(x, y - 1, 1, 3); g.fillRect(x + 4, y - 1, 1, 3); } break;
    default: g.fillStyle = d1; for (let i = 0; i < 5; i++) g.fillRect(rng.int(0, 12), rng.int(0, 13), rng.int(2, 4), rng.int(1, 2)); g.fillStyle = l1; for (let i = 0; i < 3; i++) g.fillRect(rng.int(0, 13), rng.int(0, front ? 7 : 13), 2, 1);
  }
}

export function buildTileset(pack, seed) {
  const rng = new RNG(hashSeed('tiles:' + seed));
  const c = pack.colors, m = pack.mats;
  // keep walls readable against the floor whatever colours came back
  let wall = c.wall; if (Math.abs(lum(wall) - lum(c.floor)) < 0.08) wall = lum(c.floor) > 0.3 ? '#' + hexToRgb(c.floor).map((v) => Math.round(v * 0.45).toString(16).padStart(2, '0')).join('') : c.wall;
  const set = { floor: [], wallTop: [], wallFront: [], grass: [], rubble: [], water: [], hazard: [], ice: [], exit: [], scorch: null, floorBase: c.floor };
  for (let v = 0; v < VARIANTS; v++) {
    set.floor.push(paint((g) => floorTile(g, rng, c.floor, m.floor)));
    set.wallTop.push(paint((g) => wallTile(g, rng, wall, m.wall, c.floor, false)));
    set.wallFront.push(paint((g) => wallTile(g, rng, wall, m.wall, c.floor, true)));
    set.grass.push(paint((g) => { floorTile(g, rng, c.floor, m.floor); for (let i = 0; i < 9; i++) { g.fillStyle = rng.pick([c.plant, shade(c.plant, 0.2), shade(c.plant, -0.25)]); const x = rng.int(0, 14), y = rng.int(3, 15), hgt = rng.int(2, 5); g.fillRect(x, y - hgt, 1, hgt); if (rng.chance(0.5)) g.fillRect(x + 1, y - hgt + 1, 1, 1); } }));
    set.rubble.push(paint((g) => { floorTile(g, rng, c.floor, m.floor); for (let i = 0; i < 5; i++) { const x = rng.int(1, 11), y = rng.int(2, 12), w = rng.int(2, 4); g.fillStyle = shade(wall, 0.15); g.fillRect(x, y, w, 2); g.fillStyle = shade(wall, 0.4); g.fillRect(x, y, w, 1); g.fillStyle = shade(wall, -0.4); g.fillRect(x, y + 2, w, 1); } }));
  }
  for (let f = 0; f < 2; f++) {
    set.water.push(paint((g) => { g.fillStyle = c.liquid; g.fillRect(0, 0, S, S); g.fillStyle = shade(c.liquid, -0.2); for (let i = 0; i < 4; i++) g.fillRect(rng.int(0, 10), rng.int(0, 15), rng.int(3, 6), 1); g.fillStyle = shade(c.liquid, 0.3); for (let i = 0; i < 3; i++) g.fillRect((rng.int(0, 10) + f * 2) % 13, rng.int(0, 15), rng.int(2, 4), 1); }));
    set.hazard.push(paint((g) => { floorTile(g, rng, shade(c.floor, -0.3).replace(/rgb\((\d+),(\d+),(\d+)\)/, (_, r, gg, b) => '#' + [r, gg, b].map((v) => (+v).toString(16).padStart(2, '0')).join('')), 'dirt'); for (let i = 0; i < 7; i++) { g.fillStyle = rng.pick([c.hazard, shade(c.hazard, 0.35), shade(c.hazard, -0.2)]); g.fillRect(rng.int(1, 12), rng.int(1, 12), rng.int(2, 4), rng.int(1, 3)); } g.fillStyle = shade(c.hazard, 0.6); for (let i = 0; i < 3 + f * 2; i++) g.fillRect(rng.int(1, 14), rng.int(1, 14), 1, 1); }));
    set.exit.push(paint((g) => { floorTile(g, rng, c.floor, m.floor); g.fillStyle = '#0a0a12'; g.fillRect(3, 3, 10, 10); const glow = f ? shade(c.light, 0.2) : c.light; g.fillStyle = glow; g.fillRect(3, 3, 10, 1); g.fillRect(3, 12, 10, 1); g.fillRect(3, 3, 1, 10); g.fillRect(12, 3, 1, 10); g.fillStyle = shade(c.light, -0.3); for (let y = 5; y < 12; y += 2) g.fillRect(5, y, 8 - (y - 5), 1); }));
  }
  set.ice.push(paint((g) => { g.fillStyle = mix(c.liquid, '#e8f6ff', 0.7); g.fillRect(0, 0, S, S); g.fillStyle = '#ffffff'; for (let i = 0; i < 4; i++) { const x = rng.int(0, 11), y = rng.int(0, 13); g.fillRect(x, y, 3, 1); g.fillRect(x + 1, y + 1, 3, 1); } }));
  set.scorch = paint((g) => { g.fillStyle = 'rgba(0,0,0,0.35)'; for (let i = 0; i < 8; i++) g.fillRect(rng.int(0, 11), rng.int(0, 11), rng.int(3, 5), rng.int(3, 5)); });
  return set;
}

export function tileImage(set, t, x, y, frame, belowIsWall) {
  const v = ((x * 7 + y * 13) ^ (x * y)) & (VARIANTS - 1);
  switch (t) {
    case T.WALL: return belowIsWall ? set.wallTop[v] : set.wallFront[v];
    case T.WATER: return set.water[(frame + ((x + y) & 1)) & 1];
    case T.GRASS: return set.grass[v];
    case T.HAZARD: return set.hazard[(frame + (x & 1)) & 1];
    case T.ICE: return set.ice[0];
    case T.EXIT: return set.exit[frame & 1];
    case T.RUBBLE: return set.rubble[v];
    default: return set.floor[v];
  }
}
export const ELEMENT_COLOR = { phys: '#e8e4d8', fire: '#ff8a3c', frost: '#8fd8ff', shock: '#ffe95a', venom: '#9be05a', arcane: '#c58bff' };
