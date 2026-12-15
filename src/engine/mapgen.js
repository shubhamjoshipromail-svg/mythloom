// Procedural map generation: ten structurally distinct generators sharing one
// post-processing pipeline (connect -> balance -> features -> zones -> start/exit).
import { T, MAP_KINDS } from './constants.js';
import { RNG } from './rng.js';

export const idx = (map, x, y) => y * map.w + x;
export const inBounds = (map, x, y) => x >= 0 && y >= 0 && x < map.w && y < map.h;
export const isWalkableTile = (t) =>
  t === T.FLOOR || t === T.GRASS || t === T.RUBBLE || t === T.EXIT || t === T.ICE || t === T.HAZARD;

// "safe" ground: walkable and not a hazard. All connectivity guarantees are made on safe
// ground, so hazards can never be the only route anywhere.
const safe = (t) => t !== T.HAZARD && isWalkableTile(t);
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const interior = (g, x, y) => x > 0 && y > 0 && x < g.w - 1 && y < g.h - 1;

function rect(g, x, y, w, h, tile) {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) if (interior(g, xx, yy)) g.t[yy * g.w + xx] = tile;
}

// Organic clump: grow up to n cells from `start` by random accretion over cells accepted by ok(i).
function blob(g, start, n, ok) {
  const cells = [start], seen = new Set(cells);
  for (let tries = n * 8; tries > 0 && cells.length < n; tries--) {
    const c = g.rng.pick(cells), [dx, dy] = g.rng.pick(DIRS);
    const x = (c % g.w) + dx, y = ((c / g.w) | 0) + dy, i = y * g.w + x;
    if (interior(g, x, y) && !seen.has(i) && ok(i)) { seen.add(i); cells.push(i); }
  }
  return cells;
}

// BFS over cells accepted by pass(i). Border cells never pass (they are wall/water), so
// neighbours can be taken by index arithmetic without bounds checks.
function bfs(g, starts, pass, maxDist = Infinity) {
  const dist = new Int32Array(g.w * g.h).fill(-1), order = [], step = [1, -1, g.w, -g.w];
  for (const s of starts) if (dist[s] < 0) { dist[s] = 0; order.push(s); }
  for (let q = 0; q < order.length; q++) {
    const c = order[q];
    if (dist[c] >= maxDist) continue;
    for (const d of step) { const n = c + d; if (dist[n] < 0 && pass(n)) { dist[n] = dist[c] + 1; order.push(n); } }
  }
  return { dist, order };
}
const safeAt = (g) => (i) => safe(g.t[i]);
const countSafe = (g) => { let n = 0; for (const v of g.t) if (safe(v)) n++; return n; };

function isConnected(g) {
  const first = g.t.findIndex(safe);
  return first >= 0 && bfs(g, [first], safeAt(g)).order.length === countSafe(g);
}

// Join every region of safe ground to the largest one: tiny pockets are filled in, the rest
// get the shortest possible tunnel/bridge of FLOOR carved through whatever is in the way.
function connect(g) {
  const { w, h, t } = g, label = new Uint8Array(w * h), regions = [];
  if (!t.some(safe)) rect(g, (w >> 1) - 4, (h >> 1) - 3, 8, 6, T.FLOOR);
  for (let i = 0; i < t.length; i++) {
    if (label[i] || !safe(t[i])) continue;
    const { order } = bfs(g, [i], (j) => !label[j] && safe(t[j]));
    for (const c of order) label[c] = 1;
    regions.push(order);
  }
  regions.sort((a, b) => b.length - a.length);
  const main = new Uint8Array(w * h);
  for (const i of regions[0]) main[i] = 1;
  for (const r of regions.slice(1)) {
    // (a pocket that an earlier tunnel already runs through must stay)
    if (r.length < 9 && !r.some((i) => main[i])) { for (const i of r) t[i] = g.fill; continue; }
    const prev = new Int32Array(w * h).fill(-1), q = r.slice();
    for (const i of r) prev[i] = i;
    let hit = -1;
    for (let qi = 0; qi < q.length && hit < 0; qi++) {
      for (const d of [1, -1, w, -w]) {
        const n = q[qi] + d;
        if (prev[n] !== -1 || !interior(g, n % w, (n / w) | 0)) continue;
        prev[n] = q[qi];
        if (main[n]) { hit = n; break; }
        q.push(n);
      }
    }
    for (let c = hit; c >= 0 && prev[c] !== c; c = prev[c]) { if (!safe(t[c])) t[c] = T.FLOOR; main[c] = 1; }
    for (const i of r) main[i] = 1;
  }
}

// Keep walkable area inside ~34-57% of the map without breaking connectivity.
function balance(g) {
  const { w, h, t, rng } = g, area = w * h;
  let open = countSafe(g);
  for (let tries = 0; open > area * 0.57 && tries < 400; tries++) {
    const s = rng.int(0, area - 1);
    const ok = (i) => safe(t[i]) && !g.keep[i];
    if (!ok(s) || !interior(g, s % w, (s / w) | 0)) continue;
    const cells = blob(g, s, rng.int(3, 9), ok), old = cells.map((i) => t[i]);
    for (const i of cells) t[i] = g.fill;
    if (isConnected(g)) open -= cells.length; else cells.forEach((i, k) => { t[i] = old[k]; });
  }
  while (open < area * 0.34) { // too cramped: erode the edges of the open area
    const edge = [];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!safe(t[i]) && (safe(t[i + 1]) || safe(t[i - 1]) || safe(t[i + w]) || safe(t[i - w]))) edge.push(i);
    }
    if (!edge.length) break;
    for (const i of rng.shuffle(edge).slice(0, Math.ceil(area * 0.34 - open))) { t[i] = T.FLOOR; open++; }
  }
}

// Scatter clumps of `to` over tiles matching `from`. `guard` may veto a clump (it is then reverted).
function sprinkle(g, density, per, lo, hi, from, to, guard) {
  const { t, rng } = g, n = Math.round(clamp(+density || 0, 0, 1) * g.w * g.h / per);
  for (let k = 0; k < n; k++) {
    const cands = [];
    for (let i = 0; i < t.length; i++) if (from(t[i])) cands.push(i);
    if (!cands.length) return;
    const cells = blob(g, rng.pick(cands), rng.int(lo, hi), (i) => from(t[i])), old = cells.map((i) => t[i]);
    for (const i of cells) t[i] = to;
    if (guard && !guard()) cells.forEach((i, j) => { t[i] = old[j]; });
  }
}

/* ------------------------------ generators ------------------------------ */
// Each fills g.t and may push zone hints {kind,x,y,w,h} to g.zones.

const GEN = {
  // cellular automata: noise smoothed with the 4-5 rule into organic caverns
  caves(g) {
    const { w, h, t, rng } = g;
    for (let i = 0; i < t.length; i++) t[i] = rng.chance(0.47) ? T.WALL : T.FLOOR;
    for (let pass = 0; pass < 5; pass++) {
      const src = t.slice();
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h || src[yy * w + xx] === T.WALL) n++;
        }
        t[y * w + x] = n >= 5 ? T.WALL : T.FLOOR;
      }
    }
  },

  // scattered rooms + 1-wide corridors, then decay: crumbled walls, breaches, rubble
  ruins(g) {
    const { w, h, t, rng } = g, rooms = [], target = Math.round(w * h / 150);
    for (let a = 0; a < 400 && rooms.length < target; a++) {
      const rw = rng.int(5, 11), rh = rng.int(4, 8), x = rng.int(2, Math.max(2, w - rw - 2)), y = rng.int(2, Math.max(2, h - rh - 2));
      if (rooms.some((r) => x < r.x + r.w + 1 && r.x < x + rw + 1 && y < r.y + r.h + 1 && r.y < y + rh + 1)) continue;
      rooms.push({ kind: 'room', x, y, w: rw, h: rh });
      rect(g, x, y, rw, rh, T.FLOOR);
    }
    const mid = (r) => [r.x + (r.w >> 1), r.y + (r.h >> 1)];
    const corridor = (a, b) => {
      let [x, y] = mid(a); const [bx, by] = mid(b), xFirst = rng.chance(0.5);
      for (let leg = 0; leg < 2; leg++) {
        if ((leg === 0) === xFirst) for (; x !== bx; x += Math.sign(bx - x)) rect(g, x, y, 1, 1, T.FLOOR);
        else for (; y !== by; y += Math.sign(by - y)) rect(g, x, y, 1, 1, T.FLOOR);
      }
    };
    rooms.sort((a, b) => a.x - b.x);
    for (let i = 1; i < rooms.length; i++) { // link each room to its nearest already-linked room
      let best = 0, bd = Infinity;
      for (let j = 0; j < i; j++) {
        const d = Math.abs(mid(rooms[i])[0] - mid(rooms[j])[0]) + Math.abs(mid(rooms[i])[1] - mid(rooms[j])[1]);
        if (d < bd) { bd = d; best = j; }
      }
      corridor(rooms[i], rooms[best]);
    }
    for (let k = 0; k < 3 && rooms.length > 2; k++) corridor(rng.pick(rooms), rng.pick(rooms)); // loops
    // crumbled walls: thin walls between two open cells sometimes collapse to rubble
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (t[i] !== T.WALL) continue;
      const n = safe(t[i + 1]) + safe(t[i - 1]) + safe(t[i + w]) + safe(t[i - w]);
      if (n >= 2 && rng.chance(0.12)) t[i] = T.RUBBLE;
    }
    // breaches: collapsed patches chewing through walls and floors alike
    for (let k = rng.int(4, 7); k > 0; k--) {
      for (const i of blob(g, rng.int(2, h - 3) * w + rng.int(2, w - 3), rng.int(6, 16), () => true)) {
        t[i] = rng.chance(t[i] === T.WALL ? 0.5 : 0.25) ? T.RUBBLE : T.FLOOR;
      }
    }
    g.zones.push(...rooms);
  },

  // open country: tree/rock clumps, a meandering river with fords (or ponds), round clearings
  wilds(g) {
    const { w, h, t, rng } = g, area = w * h;
    t.fill(T.FLOOR);
    for (let walls = 2 * (w + h) - 4; walls < area * 0.46;) {
      const s = rng.int(1, h - 2) * w + rng.int(1, w - 2);
      for (const i of blob(g, s, rng.int(3, 20), () => true)) if (t[i] !== T.WALL) { t[i] = T.WALL; walls++; }
    }
    if (rng.chance(0.6)) {
      const vert = rng.chance(0.5), len = vert ? h : w, span = vert ? w : h;
      const fords = new Set([rng.int(3, len >> 1), rng.int(len >> 1, len - 4)]);
      let p = rng.int((span * 0.3) | 0, (span * 0.7) | 0);
      for (let a = 1; a < len - 1; a++) {
        p = clamp(p + rng.int(-1, 1), 3, span - 5);
        for (let k = -1; k <= 2; k++) { // river is 2 wide; a ford also clears both banks
          const i = vert ? a * w + p + k : (p + k) * w + a;
          if (fords.has(a)) t[i] = T.FLOOR; else if (k === 0 || k === 1) t[i] = T.WATER;
        }
      }
    } else {
      for (let k = rng.int(3, 5); k > 0; k--) {
        for (const i of blob(g, rng.int(3, h - 4) * w + rng.int(3, w - 4), rng.int(10, 28), () => true)) t[i] = T.WATER;
      }
    }
    const spots = [];
    for (let a = 0, want = rng.int(5, 7); a < 200 && spots.length < want; a++) {
      const r = rng.int(2, 3), x = rng.int(r + 2, w - r - 3), y = rng.int(r + 2, h - r - 3);
      if (spots.some((s) => Math.hypot(s.x - x, s.y - y) < 9)) continue;
      spots.push({ x, y });
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const i = (y + dy) * w + x + dx;
        if (dx * dx + dy * dy <= r * r + 1 && t[i] !== T.WATER) t[i] = T.FLOOR;
      }
      g.zones.push({ kind: 'clearing', x: x - r, y: y - r, w: 2 * r + 1, h: 2 * r + 1 });
    }
  },

  // BSP of the left half mirrored onto the right, around a wide central hall
  fortress(g) {
    const { w, h, t, rng } = g, hl = (w >> 1) - 1, hw = w - 2 * hl, leaves = [], splits = [];
    rect(g, hl, 2, hw, h - 4, T.FLOOR);
    (function split(x, y, bw, bh) {
      const canV = bw >= 11, canH = bh >= 11;
      if (!canV && !canH) return leaves.push({ x, y, w: bw, h: bh });
      const vert = canV && (!canH || bw > bh || (bw === bh && rng.chance(0.5))); // cut the long side
      const s = rng.int(5, (vert ? bw : bh) - 5);
      splits.push({ vert, x, y, w: bw, h: bh, s });
      if (vert) { split(x, y, s, bh); split(x + s, y, bw - s, bh); } else { split(x, y, bw, s); split(x, y + s, bw, bh - s); }
    })(1, 1, hl - 1, h - 2); // starting at 1,1 gives the fortress a double-thick outer wall
    for (const l of leaves) rect(g, l.x + 1, l.y + 1, l.w - 2, l.h - 2, T.FLOOR);
    const at = (x, y) => t[y * w + x];
    for (const sp of splits) { // 2-wide doorway through the double wall between sibling halves
      const c = [];
      if (sp.vert) {
        const X = sp.x + sp.s;
        for (let y = sp.y + 1; y < sp.y + sp.h - 1; y++) if (at(X - 2, y) === T.FLOOR && at(X + 1, y) === T.FLOOR) c.push(y);
        if (!c.length) continue;
        const y = rng.pick(c);
        rect(g, X - 1, y, 2, c.includes(y + 1) ? 2 : 1, T.FLOOR);
      } else {
        const Y = sp.y + sp.s;
        for (let x = sp.x + 1; x < sp.x + sp.w - 1; x++) if (at(x, Y - 2) === T.FLOOR && at(x, Y + 1) === T.FLOOR) c.push(x);
        if (!c.length) continue;
        const x = rng.pick(c);
        rect(g, x, Y - 1, c.includes(x + 1) ? 2 : 1, 2, T.FLOOR);
      }
    }
    for (const l of leaves) {
      if (l.x + l.w === hl) rect(g, hl - 1, l.y + (l.h >> 1) - 1, 1, 2, T.FLOOR); // gate onto the hall
      const rx = l.x + 1, ry = l.y + 1, rw = l.w - 2, rh = l.h - 2;
      if (rw >= 5 && rh >= 5) for (const [px, py] of [[rx + 1, ry + 1], [rx + rw - 2, ry + 1], [rx + 1, ry + rh - 2], [rx + rw - 2, ry + rh - 2]]) t[py * w + px] = T.WALL; // pillars
      g.zones.push({ kind: 'room', x: rx, y: ry, w: rw, h: rh }, { kind: 'room', x: w - rx - rw, y: ry, w: rw, h: rh });
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < hl; x++) t[y * w + w - 1 - x] = t[y * w + x];
    g.zones.push({ kind: 'hall', x: hl, y: 2, w: hw, h: h - 4 });
  },

  // ragged islands on a jittered grid in open water; connect() later lays the narrow bridges
  islands(g) {
    const { w, h, t, rng } = g;
    const cols = Math.max(2, Math.round((w - 4) / 13)), rows = Math.max(2, Math.round((h - 4) / 12));
    const sw = (w - 4) / cols, sh = (h - 4) / rows, skip = new Set();
    for (let n = cols * rows >= 9 ? rng.int(0, 2) : 0; skip.size < n;) skip.add(rng.int(0, cols * rows - 1));
    for (let s = 0; s < cols * rows; s++) {
      if (skip.has(s)) continue;
      const c = s % cols, r = (s / cols) | 0;
      // each island stays inside its own slot, leaving a 2-tile channel to its neighbours
      const x0 = 2 + Math.floor(c * sw), x1 = 2 + Math.floor((c + 1) * sw) - 3;
      const y0 = 2 + Math.floor(r * sh), y1 = 2 + Math.floor((r + 1) * sh) - 3;
      const cx = (x0 + x1) / 2 + rng.float(-0.5, 0.5), cy = (y0 + y1) / 2 + rng.float(-0.5, 0.5);
      const rx = (x1 - x0 + 1) / 2 * rng.float(0.85, 1.08), ry = (y1 - y0 + 1) / 2 * rng.float(0.85, 1.08);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < 1 + rng.float(-0.2, 0.15)) t[y * w + x] = T.FLOOR;
      }
      g.zones.push({ kind: 'island', x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 });
    }
  },

  // grassy green inside a ragged tree line: walled houses with door gaps, floor paths to a plaza
  village(g) {
    const { w, h, t, rng } = g;
    t.fill(T.GRASS);
    for (const side of [0, 1, 2, 3]) { // ragged forest edge, 2-5 deep
      const len = side < 2 ? w : h;
      for (let a = 0, d = rng.int(2, 5); a < len; a++) {
        d = clamp(d + rng.int(-1, 1), 2, 5);
        for (let k = 0; k < d; k++) t[side === 0 ? k * w + a : side === 1 ? (h - 1 - k) * w + a : side === 2 ? a * w + k : a * w + w - 1 - k] = T.WALL;
      }
    }
    for (let k = Math.round(w * h / 75); k > 0; k--) { // copses
      for (const i of blob(g, rng.int(2, h - 3) * w + rng.int(2, w - 3), rng.int(3, 10), () => true)) t[i] = T.WALL;
    }
    const pcx = w >> 1, pcy = h >> 1, plaza = { kind: 'clearing', x: pcx - 3, y: pcy - 2, w: 7, h: 5 }, houses = [];
    rect(g, plaza.x, plaza.y, plaza.w, plaza.h, T.FLOOR);
    for (let a = 0, want = rng.int(7, 10); a < 400 && houses.length < want; a++) {
      const hw = rng.int(5, 8), hh = rng.int(5, 7);
      if (w - 6 - hw < 6 || h - 6 - hh < 6) break;
      const x = rng.int(6, w - 6 - hw), y = rng.int(6, h - 6 - hh);
      if ([plaza, ...houses].some((r) => x < r.x + r.w + 2 && r.x < x + hw + 2 && y < r.y + r.h + 2 && r.y < y + hh + 2)) continue;
      houses.push({ x, y, w: hw, h: hh });
      rect(g, x, y, hw, hh, T.WALL);
      rect(g, x + 1, y + 1, hw - 2, hh - 2, T.FLOOR);
      g.zones.push({ kind: 'house', x: x + 1, y: y + 1, w: hw - 2, h: hh - 2 });
    }
    for (const b of houses) { // door on the side facing the plaza, then an L-shaped path to it
      const dx = pcx - (b.x + b.w / 2), dy = pcy - (b.y + b.h / 2), horiz = Math.abs(dx) > Math.abs(dy);
      let x = horiz ? (dx > 0 ? b.x + b.w - 1 : b.x) : rng.int(b.x + 1, b.x + b.w - 2);
      let y = horiz ? rng.int(b.y + 1, b.y + b.h - 2) : (dy > 0 ? b.y + b.h - 1 : b.y);
      t[y * w + x] = T.FLOOR;
      if (horiz) x += Math.sign(dx); else y += Math.sign(dy);
      t[y * w + x] = T.FLOOR; // doorstep is always clear, even if a copse stood there
      for (let leg = 0; leg < 2; leg++) {
        const alongX = (leg === 0) === horiz;
        while (alongX ? x !== pcx : y !== pcy) {
          if (alongX) x += Math.sign(pcx - x); else y += Math.sign(pcy - y);
          if (t[y * w + x] === T.GRASS) t[y * w + x] = T.FLOOR;
        }
      }
    }
    g.zones.unshift(plaza);
  },

  // two or three gorges wander across the map, swelling into basins; short ravines join them
  canyon(g) {
    const { w, h, rng } = g, n = h >= 30 ? rng.int(2, 3) : 2, paths = [];
    for (let k = 0; k < n; k++) {
      let y = Math.round((h * (k + 0.5)) / n) + rng.int(-2, 2), width = rng.int(2, 3);
      const ys = [];
      for (let x = 1; x < w - 1; x++) {
        if (rng.chance(0.45)) y += rng.int(-1, 1);
        if (rng.chance(0.12)) width = clamp(width + rng.int(-1, 1), 2, 4);
        y = clamp(y, 2, Math.max(2, h - 3 - width));
        rect(g, x, y, 1, width, T.FLOOR); ys[x] = y;
      }
      paths.push(ys);
      for (let b = rng.int(2, 3); b > 0; b--) {
        const r = rng.int(3, 4), x = rng.int(Math.min(r + 2, w >> 1), Math.max(w >> 1, w - r - 3)), cy = ys[x] + 1;
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r + 1) rect(g, x + dx, cy + dy, 1, 1, T.FLOOR);
        g.zones.push({ kind: 'cave', x: x - r, y: cy - r, w: 2 * r + 1, h: 2 * r + 1 });
      }
    }
    for (let k = 0; k + 1 < n; k++) for (let j = rng.int(2, 3); j > 0; j--) {
      let x = rng.int(3, w - 5);
      for (let y = paths[k][x]; y <= paths[k + 1][clamp(x, 1, w - 2)] + 1; y++) { if (rng.chance(0.3)) x = clamp(x + rng.int(-1, 1), 2, w - 4); rect(g, x, y, 2, 1, T.FLOOR); }
    }
  },

  // a braided maze of 2-wide passages between 2-thick walls, opened up by a handful of chambers
  labyrinth(g) {
    const { w, h, rng } = g, P = 4, cols = Math.max(2, ((w - 4) / P) | 0), rows = Math.max(2, ((h - 4) / P) | 0);
    const cx = (c) => 2 + c * P, cy = (r) => 2 + r * P, id = (c, r) => r * cols + c;
    const seen = new Uint8Array(cols * rows), links = new Uint8Array(cols * rows);
    const open = (c, r, d) => { // d: 0 east, 1 south
      rect(g, cx(c), cy(r), 2, 2, T.FLOOR);
      if (d === 0) rect(g, cx(c) + 2, cy(r), P, 2, T.FLOOR); else rect(g, cx(c), cy(r) + 2, 2, P, T.FLOOR);
      links[id(c, r)]++; links[d === 0 ? id(c + 1, r) : id(c, r + 1)]++;
    };
    const join = (c, r, nc, nr) => (nc > c || nr > r ? open(c, r, nc > c ? 0 : 1) : open(nc, nr, nc < c ? 0 : 1));
    const nbrs = (c, r) => [[c + 1, r], [c - 1, r], [c, r + 1], [c, r - 1]].filter(([a, b]) => a >= 0 && b >= 0 && a < cols && b < rows);
    const stack = [[rng.int(0, cols - 1), rng.int(0, rows - 1)]];
    seen[id(...stack[0])] = 1;
    while (stack.length) {
      const [c, r] = stack[stack.length - 1], next = rng.shuffle(nbrs(c, r)).find(([a, b]) => !seen[id(a, b)]);
      if (!next) { stack.pop(); continue; }
      seen[id(...next)] = 1; join(c, r, ...next); stack.push(next);
    }
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { // braid: most dead ends get a second way out
      if (links[id(c, r)] === 1 && rng.chance(0.75)) { const [nc, nr] = rng.pick(nbrs(c, r)); join(c, r, nc, nr); }
    }
    const rooms = [];
    for (let a = 0, want = Math.max(2, Math.round(cols * rows / 20)); a < 80 && rooms.length < want; a++) {
      const c = rng.int(0, cols - 2), r = rng.int(0, rows - 2);
      if (rooms.some((m) => Math.abs(m.c - c) < 3 && Math.abs(m.r - r) < 3)) continue;
      rooms.push({ c, r });
      rect(g, cx(c), cy(r), P + 2, P + 2, T.FLOOR);
      g.zones.push({ kind: 'room', x: cx(c), y: cy(r), w: P + 2, h: P + 2 });
    }
  },

  // open ground crossed by long wavering ridges with passes through them, and a few outcrops
  dunes(g) {
    const { w, h, t, rng } = g, vert = rng.chance(0.4), len = vert ? h : w, span = vert ? w : h;
    t.fill(T.FLOOR);
    for (let base = rng.int(4, 5); base < span - 4; base += rng.int(5, 6)) {
      const amp = rng.float(1.2, 2.6), f = rng.float(0.16, 0.3), ph = rng.float(0, 6.3);
      let gap = rng.int(4, 12), pass = 0;
      for (let a = 1; a < len - 1; a++) {
        if (pass > 0) { pass--; continue; }
        if (--gap <= 0) { pass = 3; gap = rng.int(9, 15); continue; }
        const p = Math.round(base + amp * Math.sin(a * f + ph));
        for (let k = 0; k < 2; k++) { const x = vert ? p + k : a, y = vert ? a : p + k; if (interior(g, x, y)) t[y * w + x] = T.WALL; }
      }
    }
    for (let k = Math.round(w * h / 320); k > 0; k--) {
      for (const i of blob(g, rng.int(2, h - 3) * w + rng.int(2, w - 3), rng.int(5, 12), () => true)) t[i] = T.WALL;
    }
    // hollows between the ridges: open ground wide enough to fight and to set things down in
    const spots = [];
    for (let a = 0, want = Math.max(4, Math.round(w * h / 300)); a < 300 && spots.length < want; a++) {
      const r = rng.int(2, 3), x = rng.int(r + 2, Math.max(r + 2, w - r - 3)), y = rng.int(r + 2, Math.max(r + 2, h - r - 3));
      if (spots.some((s) => Math.hypot(s.x - x, s.y - y) < 9)) continue;
      spots.push({ x, y });
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r + 1 && interior(g, x + dx, y + dy)) t[(y + dy) * w + x + dx] = T.FLOOR;
      g.zones.push({ kind: 'clearing', x: x - r, y: y - r, w: 2 * r + 1, h: 2 * r + 1 });
    }
  },

  // concentric ring walls with gates, spokes across the outer ring, and an open heart
  rings(g) {
    const { w, h, t, rng } = g, cx = (w - 1) / 2, cy = (h - 1) / 2, rx = w / 2 - 2, ry = h / 2 - 2;
    const radii = Math.min(rx, ry) >= 14 ? [0.34, 0.64] : [0.48];
    const gates = radii.map((_, k) => { const n = 2 + k, a0 = rng.float(0, 6.28); return Array.from({ length: n }, (_, j) => a0 + (j * 6.2832) / n + rng.float(-0.3, 0.3)); });
    const ns = rng.int(3, 4), s0 = rng.float(0, 6.28), spokes = Array.from({ length: ns }, (_, j) => s0 + (j * 6.2832) / ns);
    const near = (a, b, tol) => { const d = Math.abs(((a - b) % 6.2832 + 9.4248) % 6.2832 - 3.1416); return d < tol; };
    const outer = radii[radii.length - 1];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry, d = Math.hypot(dx, dy), ang = Math.atan2(dy, dx), pix = Math.hypot(x - cx, y - cy) || 1;
      if (d >= 1) continue;
      let wall = false;
      radii.forEach((r, k) => { if (Math.abs(d - r) < 1.1 / Math.min(rx, ry) && !gates[k].some((ga) => near(ang, ga, 1.7 / pix))) wall = true; });
      if (d > outer + 0.04 && spokes.some((sa) => near(ang, sa, 0.8 / pix)) && Math.abs(d - (outer + 1) / 2) > 0.07) wall = true;
      t[y * w + x] = wall ? T.WALL : T.FLOOR;
    }
    const hr = radii[0] * 0.7;
    g.zones.push({ kind: 'hall', x: Math.round(cx - rx * hr), y: Math.round(cy - ry * hr), w: Math.round(2 * rx * hr), h: Math.round(2 * ry * hr) });
  },
};

/* --------------------------------- zones -------------------------------- */

const BLOB_ZONE = { caves: 'cave', ruins: 'room', wilds: 'clearing', fortress: 'hall', islands: 'island', village: 'clearing', canyon: 'cave', labyrinth: 'room', dunes: 'clearing', rings: 'hall' };

// Turn generator hints into zones (their unclaimed safe cells), then top up with
// farthest-point sampled blobs until there are enough. Zones never share cells.
function buildZones(g, kind) {
  const { w, h, t } = g, claim = new Int8Array(w * h), zones = [], pass = safeAt(g);
  const add = (zk, cells) => {
    if (cells.length < 9) return false;
    let sx = 0, sy = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    for (const i of cells) {
      const x = i % w, y = (i / w) | 0;
      claim[i] = 1; sx += x; sy += y;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    sx /= cells.length; sy /= cells.length;
    let anchor = cells[0], bd = Infinity; // the zone cell nearest the centroid
    for (const i of cells) { const d = (i % w - sx) ** 2 + (((i / w) | 0) - sy) ** 2; if (d < bd) { bd = d; anchor = i; } }
    zones.push({ id: 0, kind: zk, x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, cx: anchor % w, cy: (anchor / w) | 0, cells, dist: 0 });
    return true;
  };
  for (const z of g.zones) {
    const cells = [];
    for (let y = Math.max(1, z.y); y < Math.min(h - 1, z.y + z.h); y++) for (let x = Math.max(1, z.x); x < Math.min(w - 1, z.x + z.w); x++) {
      const i = y * w + x;
      if (pass(i) && !claim[i]) cells.push(i);
    }
    add(z.kind, cells);
  }
  const target = Math.max(6, Math.round(w * h / 280)), first = t.findIndex(safe);
  while (zones.length < target) {
    const src = [];
    for (let i = 0; i < claim.length; i++) if (claim[i]) src.push(i);
    const { dist, order } = bfs(g, src.length ? src : [first], pass);
    let best = -1;
    for (const i of order) if (!claim[i] && (best < 0 || dist[i] > dist[best])) best = i;
    if (best < 0) break;
    const cells = bfs(g, [best], (i) => pass(i) && !claim[i], 5).order;
    if (!add(BLOB_ZONE[kind], cells)) for (const i of cells) claim[i] = 2; // too small: skip these cells
  }
  if (!zones.length) add(BLOB_ZONE[kind], bfs(g, [first], pass).order); // degenerate tiny map
  return zones;
}

/* ---------------------------------- main -------------------------------- */

export function generateMap(intent = {}, rng = new RNG(1)) {
  const kind = MAP_KINDS.includes(intent.kind) ? intent.kind : 'caves';
  const w = clamp(Math.floor(intent.w ?? 56) || 56, 24, 256), h = clamp(Math.floor(intent.h ?? 40) || 40, 18, 256);
  const fill = kind === 'islands' ? T.WATER : T.WALL;
  const g = { w, h, rng, fill, t: new Uint8Array(w * h).fill(fill), zones: [], keep: new Uint8Array(w * h) };
  const t = g.t;

  GEN[kind](g);
  for (let x = 0; x < w; x++) t[x] = t[(h - 1) * w + x] = fill;
  for (let y = 0; y < h; y++) t[y * w] = t[y * w + w - 1] = fill;
  for (const z of g.zones) { // balance() must not wall up rooms/houses or their doorways
    for (let y = Math.max(0, z.y - 2); y < Math.min(h, z.y + z.h + 2); y++) for (let x = Math.max(0, z.x - 2); x < Math.min(w, z.x + z.w + 2); x++) g.keep[y * w + x] = 1;
  }
  connect(g);
  balance(g);

  // features, in clumps. Water must not cut the map or drown too much of it; hazards must
  // leave all safe ground connected (so a hazard is never the only way through).
  const ground = (v) => v === T.FLOOR || v === T.GRASS, floor = (v) => v === T.FLOOR, minOpen = w * h * 0.33;
  sprinkle(g, intent.water, 110, 6, 16, ground, T.WATER, () => countSafe(g) >= minOpen && isConnected(g));
  // wilds are always somewhat overgrown; village ground is grass already (paths/plaza stay bare)
  sprinkle(g, kind === 'wilds' ? (+intent.grass || 0) + 0.5 : kind === 'village' ? 0 : intent.grass, 60, 8, 22, floor, T.GRASS);
  sprinkle(g, intent.rubble, 70, 3, 9, floor, T.RUBBLE);
  sprinkle(g, intent.hazard, 120, 3, 8, ground, T.HAZARD, () => isConnected(g));

  // start = one end of the (approximate) longest zone-to-zone walk, exit = the other end
  const zones = buildZones(g, kind), pass = safeAt(g);
  const anchor = (z) => z.cy * w + z.cx;
  let d = bfs(g, [anchor(zones[rng.int(0, zones.length - 1)])], pass).dist;
  const s = anchor(zones.reduce((a, b) => (d[anchor(b)] > d[anchor(a)] ? b : a)));
  const start = { x: s % w, y: (s / w) | 0 };
  for (let y = start.y - 3; y <= start.y + 3; y++) for (let x = start.x - 3; x <= start.x + 3; x++) {
    if (interior(g, x, y) && t[y * w + x] === T.HAZARD) t[y * w + x] = T.FLOOR;
  }
  d = bfs(g, [s], pass).dist;
  for (const z of zones) z.dist = d[anchor(z)];
  zones.sort((a, b) => a.dist - b.dist);
  zones.forEach((z, i) => { z.id = i; });
  const last = zones[zones.length - 1];
  let e = anchor(last);
  if (e === s) e = last.cells.reduce((a, b) => (d[b] > d[a] ? b : a)); // single-zone map
  t[e] = T.EXIT;
  return { w, h, kind, tiles: t, zones, start, exit: { x: e % w, y: (e / w) | 0 } };
}
