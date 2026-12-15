import test from 'node:test';
import assert from 'node:assert/strict';
import { T, MAP_KINDS } from '../src/engine/constants.js';
import { RNG } from '../src/engine/rng.js';
import { generateMap, isWalkableTile, idx, inBounds } from '../src/engine/mapgen.js';
import { computeFov, hasLineOfSight, lineCells } from '../src/engine/fov.js';
import { findPath, dijkstraMap } from '../src/engine/path.js';

const SEEDS = 30;

// 4-directional flood fill; returns a distance array (-1 = unreachable)
function flood(map, sx, sy, pass) {
  const dist = new Int32Array(map.w * map.h).fill(-1), q = [sy * map.w + sx];
  dist[q[0]] = 0;
  for (let i = 0; i < q.length; i++) {
    const c = q[i], x = c % map.w, y = (c / map.w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy, n = ny * map.w + nx;
      if (inBounds(map, nx, ny) && dist[n] < 0 && pass(map.tiles[n])) { dist[n] = dist[c] + 1; q.push(n); }
    }
  }
  return dist;
}
const safe = (t) => isWalkableTile(t) && t !== T.HAZARD;

// seeds alternate between default densities (0) and a random feature mix
function intentFor(kind, seed) {
  if (seed % 2) return { kind };
  const r = new RNG(seed * 977 + 5);
  return { kind, water: r.float(0, 1), grass: r.float(0, 1), hazard: r.float(0, 1), rubble: r.float(0, 1) };
}

function checkMap(map, intent, label) {
  const { w, h, tiles, zones, start, exit } = map;
  assert.equal(w, intent.w ?? 56, label);
  assert.equal(h, intent.h ?? 40, label);
  assert.ok(tiles instanceof Uint8Array && tiles.length === w * h, `${label}: tiles`);
  for (const t of tiles) assert.ok(t >= 0 && t <= 7, `${label}: tile value ${t}`);

  // border
  const border = map.kind === 'islands' ? T.WATER : T.WALL;
  for (let x = 0; x < w; x++) { assert.equal(tiles[idx(map, x, 0)], border, label); assert.equal(tiles[idx(map, x, h - 1)], border, label); }
  for (let y = 0; y < h; y++) { assert.equal(tiles[idx(map, 0, y)], border, label); assert.equal(tiles[idx(map, w - 1, y)], border, label); }

  // start / exit
  assert.ok(inBounds(map, start.x, start.y) && inBounds(map, exit.x, exit.y), label);
  assert.ok(safe(tiles[idx(map, start.x, start.y)]), `${label}: start on safe ground`);
  assert.equal(tiles[idx(map, exit.x, exit.y)], T.EXIT, `${label}: exit tile`);
  assert.equal(tiles.filter((t) => t === T.EXIT).length, 1, `${label}: exactly one exit`);
  assert.ok(start.x !== exit.x || start.y !== exit.y, `${label}: start != exit`);

  // connectivity: everything walkable is reachable, and stays so with hazards walled off
  const all = flood(map, start.x, start.y, isWalkableTile), noHaz = flood(map, start.x, start.y, safe);
  let open = 0;
  for (let i = 0; i < tiles.length; i++) {
    if (!isWalkableTile(tiles[i])) continue;
    open++;
    assert.ok(all[i] >= 0, `${label}: unreachable walkable tile at ${i % w},${(i / w) | 0}`);
    if (tiles[i] !== T.HAZARD) assert.ok(noHaz[i] >= 0, `${label}: tile ${i % w},${(i / w) | 0} only reachable through hazard`);
    else assert.ok(Math.max(Math.abs((i % w) - start.x), Math.abs(((i / w) | 0) - start.y)) > 3, `${label}: hazard near start`);
  }
  const ratio = open / (w * h);
  assert.ok(ratio >= 0.3 && ratio <= 0.6, `${label}: open ratio ${ratio.toFixed(3)}`);

  // zones
  assert.ok(zones.length >= 6, `${label}: only ${zones.length} zones`);
  const owner = new Int16Array(w * h).fill(-1);
  zones.forEach((z, zi) => {
    assert.equal(z.id, zi, label);
    assert.ok(['room', 'cave', 'clearing', 'house', 'island', 'hall'].includes(z.kind), `${label}: zone kind ${z.kind}`);
    assert.ok(z.cells.length >= 9, `${label}: zone ${zi} has ${z.cells.length} cells`);
    for (const c of z.cells) {
      assert.equal(owner[c], -1, `${label}: zone cell overlap`);
      owner[c] = zi;
      assert.ok(safe(tiles[c]), `${label}: zone cell not open floor`);
      const x = c % w, y = (c / w) | 0;
      assert.ok(x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h, `${label}: cell outside zone bounds`);
    }
    assert.ok(z.cells.includes(idx(map, z.cx, z.cy)), `${label}: zone centre not in zone`);
    assert.equal(z.dist, noHaz[idx(map, z.cx, z.cy)], `${label}: zone dist`);
    if (zi) assert.ok(z.dist >= zones[zi - 1].dist, `${label}: zones not sorted by dist`);
  });
  assert.equal(zones[0].dist, 0, label);
  assert.ok(zones[0].cells.includes(idx(map, start.x, start.y)), `${label}: start not in first zone`);
  assert.ok(zones.at(-1).cells.includes(idx(map, exit.x, exit.y)), `${label}: exit not in farthest zone`);
  assert.ok(zones.at(-1).dist > 0, label);
}

for (const kind of MAP_KINDS) {
  test(`mapgen ${kind}: invariants over ${SEEDS} seeds`, () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const intent = intentFor(kind, seed), map = generateMap(intent, new RNG(seed));
      assert.equal(map.kind, kind);
      checkMap(map, intent, `${kind}#${seed}`);
    }
  });

  test(`mapgen ${kind}: deterministic per seed, different across seeds`, () => {
    const intent = { kind, water: 0.4, grass: 0.4, hazard: 0.4, rubble: 0.4 };
    const a = generateMap(intent, new RNG(1234)), b = generateMap(intent, new RNG(1234)), c = generateMap(intent, new RNG(4321));
    assert.deepEqual(a, b);
    assert.notDeepEqual(a.tiles, c.tiles);
  });

  test(`mapgen ${kind}: max densities and odd sizes keep the invariants`, () => {
    for (let seed = 1; seed <= 6; seed++) {
      const full = { kind, water: 1, grass: 1, hazard: 1, rubble: 1 };
      checkMap(generateMap(full, new RNG(seed)), full, `${kind} full#${seed}`);
      const big = { kind, w: 71, h: 47, hazard: 0.5 };
      checkMap(generateMap(big, new RNG(seed)), big, `${kind} big#${seed}`);
    }
  });
}

test('mapgen: feature densities actually place features', () => {
  const count = (m, t) => m.tiles.filter((v) => v === t).length;
  const plain = generateMap({ kind: 'caves' }, new RNG(3));
  const rich = generateMap({ kind: 'caves', water: 0.8, grass: 0.8, hazard: 0.8, rubble: 0.8 }, new RNG(3));
  for (const t of [T.WATER, T.GRASS, T.HAZARD, T.RUBBLE]) {
    assert.equal(count(plain, t), 0);
    assert.ok(count(rich, t) > 10, `tile ${t}`);
  }
});

test('mapgen: unknown kind falls back to caves; small maps do not crash', () => {
  assert.equal(generateMap({ kind: 'moonbase' }, new RNG(5)).kind, 'caves');
  assert.equal(generateMap({}, new RNG(5)).kind, 'caves');
  for (const kind of MAP_KINDS) {
    const m = generateMap({ kind, w: 24, h: 18, water: 0.5, hazard: 0.5 }, new RNG(9));
    const reach = flood(m, m.start.x, m.start.y, safe);
    m.tiles.forEach((t, i) => { if (safe(t)) assert.ok(reach[i] >= 0, `${kind} small map connectivity`); });
    assert.equal(m.tiles[idx(m, m.exit.x, m.exit.y)], T.EXIT);
  }
});

test('mapgen: helpers', () => {
  for (const [k, v] of Object.entries(T)) assert.equal(isWalkableTile(v), !['WALL', 'WATER'].includes(k), k);
  const m = { w: 5, h: 4 };
  assert.equal(idx(m, 3, 2), 13);
  assert.ok(inBounds(m, 0, 0) && inBounds(m, 4, 3));
  assert.ok(!inBounds(m, 5, 0) && !inBounds(m, 0, 4) && !inBounds(m, -1, 0));
});

/* ------------------------------ FOV / LOS ------------------------------- */

// '#' wall, anything else floor
function grid(rows) {
  const h = rows.length, w = rows[0].length, tiles = new Uint8Array(w * h);
  rows.forEach((r, y) => [...r].forEach((ch, x) => { tiles[y * w + x] = ch === '#' ? T.WALL : T.FLOOR; }));
  const map = { w, h, tiles };
  return { map, wall: (i) => tiles[i] === T.WALL, open: (i) => tiles[i] !== T.WALL };
}

test('fov: open room sees everything in radius, origin always visible', () => {
  const { map, wall } = grid(['#######', '#.....#', '#.....#', '#.....#', '#######']);
  const vis = computeFov(map, 3, 2, 10, wall);
  assert.ok(vis instanceof Uint8Array && vis.length === 35);
  assert.ok(vis.every((v) => v === 1), 'floor and surrounding walls all visible');
  const near = computeFov(map, 1, 1, 2, wall);
  assert.equal(near[idx(map, 1, 1)], 1);
  assert.equal(near[idx(map, 3, 1)], 1);
  assert.equal(near[idx(map, 5, 1)], 0, 'beyond radius');
  assert.equal(computeFov(map, 0, 0, 0, wall)[0], 1, 'origin visible even inside a wall');
});

test('fov: walls block sight but are themselves visible', () => {
  const { map, wall } = grid([
    '#########',
    '#...#...#',
    '#...#...#',
    '#...#...#',
    '#########']);
  const vis = computeFov(map, 2, 2, 12, wall);
  assert.equal(vis[idx(map, 4, 2)], 1, 'the dividing wall is seen');
  for (let y = 1; y <= 3; y++) for (let x = 5; x <= 7; x++) assert.equal(vis[idx(map, x, y)], 0, `${x},${y} hidden behind wall`);
  for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++) assert.equal(vis[idx(map, x, y)], 1);
});

test('fov: symmetric between floor tiles on generated maps', () => {
  for (const kind of ['caves', 'ruins', 'village']) {
    const map = generateMap({ kind }, new RNG(11)), rng = new RNG(99);
    const wall = (i) => map.tiles[i] === T.WALL;
    const floors = [...map.tiles.keys()].filter((i) => !wall(i));
    for (let n = 0; n < 40; n++) {
      const a = rng.pick(floors), ax = a % map.w, ay = (a / map.w) | 0, visA = computeFov(map, ax, ay, 9, wall);
      for (let b = 0; b < visA.length; b++) {
        if (!visA[b] || wall(b)) continue;
        assert.equal(computeFov(map, b % map.w, (b / map.w) | 0, 9, wall)[a], 1, `${kind}: ${ax},${ay} sees ${b % map.w},${(b / map.w) | 0} but not vice versa`);
      }
    }
  }
});

test('lineCells / hasLineOfSight', () => {
  assert.deepEqual(lineCells(0, 0, 3, 0), [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }]);
  assert.deepEqual(lineCells(2, 2, 2, 2), []);
  assert.deepEqual(lineCells(0, 0, -2, -2), [{ x: -1, y: -1 }, { x: -2, y: -2 }]);
  const l = lineCells(1, 1, 6, 3);
  assert.equal(l.length, 5);
  assert.deepEqual(l.at(-1), { x: 6, y: 3 });
  for (let i = 1; i < l.length; i++) assert.ok(Math.abs(l[i].x - l[i - 1].x) <= 1 && Math.abs(l[i].y - l[i - 1].y) <= 1);

  const { map, wall } = grid([
    '#########',
    '#...#...#',
    '#.......#',
    '#...#...#',
    '#########']);
  assert.ok(hasLineOfSight(map, 1, 2, 7, 2, wall), 'through the gap');
  assert.ok(!hasLineOfSight(map, 1, 1, 7, 1, wall), 'wall in between');
  assert.ok(hasLineOfSight(map, 3, 1, 4, 1, wall), 'endpoint wall does not block');
  assert.ok(hasLineOfSight(map, 4, 1, 4, 3, wall), 'endpoints inside walls do not block');
  assert.ok(hasLineOfSight(map, 2, 2, 2, 2, wall));
});

/* ------------------------------ pathfinding ----------------------------- */

test('findPath: shortest route around walls', () => {
  const { map, open } = grid([
    '#######',
    '#..#..#',
    '#..#..#',
    '#.....#',
    '#######']);
  const path = findPath(map, { x: 1, y: 1 }, { x: 5, y: 1 }, open);
  assert.equal(path.length, 8); // down 2, right 4, up 2
  assert.deepEqual(path.at(-1), { x: 5, y: 1 });
  let p = { x: 1, y: 1 };
  for (const s of path) {
    assert.equal(Math.abs(s.x - p.x) + Math.abs(s.y - p.y), 1, '4-directional unit steps');
    assert.ok(open(idx(map, s.x, s.y)), 'never steps into a wall');
    p = s;
  }
  assert.deepEqual(findPath(map, { x: 1, y: 1 }, { x: 2, y: 1 }, open), [{ x: 2, y: 1 }]);
  assert.deepEqual(findPath(map, { x: 1, y: 1 }, { x: 1, y: 1 }, open), []);
});

test('findPath: no route, blocked target, maxNodes', () => {
  const { map, open } = grid([
    '#######',
    '#..#..#',
    '#..#..#',
    '#..#..#',
    '#######']);
  assert.deepEqual(findPath(map, { x: 1, y: 1 }, { x: 5, y: 1 }, open), []);
  assert.deepEqual(findPath(map, { x: 1, y: 1 }, { x: 3, y: 1 }, open), [], 'target is a wall');
  assert.deepEqual(findPath(map, { x: 1, y: 1 }, { x: 9, y: 9 }, open), [], 'out of bounds');
  const big = grid(Array.from({ length: 30 }, () => '.'.repeat(30)));
  assert.equal(findPath(big.map, { x: 0, y: 0 }, { x: 29, y: 29 }, big.open).length, 58);
  assert.deepEqual(findPath(big.map, { x: 0, y: 0 }, { x: 29, y: 29 }, big.open, { maxNodes: 10 }), []);
});

test('findPath: allowAdjacent stops next to an occupied target', () => {
  const { map, open } = grid([
    '#######',
    '#.....#',
    '#.....#',
    '#######']);
  const target = { x: 5, y: 1 }, blocked = (i) => open(i) && i !== idx(map, 5, 1);
  assert.deepEqual(findPath(map, { x: 1, y: 1 }, target, blocked), []);
  const path = findPath(map, { x: 1, y: 1 }, target, blocked, { allowAdjacent: true });
  assert.equal(path.length, 3);
  assert.deepEqual(path.at(-1), { x: 4, y: 1 });
  assert.deepEqual(findPath(map, { x: 4, y: 1 }, target, blocked, { allowAdjacent: true }), [], 'already adjacent');
});

test('findPath agrees with BFS distances on generated maps', () => {
  for (const kind of MAP_KINDS) {
    const map = generateMap({ kind, hazard: 0.3 }, new RNG(21));
    const pass = (i) => isWalkableTile(map.tiles[i]);
    const dm = dijkstraMap(map, [map.start], pass, 30000);
    const path = findPath(map, map.start, map.exit, pass, { maxNodes: 1e5 });
    assert.equal(path.length, dm[idx(map, map.exit.x, map.exit.y)], kind);
    assert.deepEqual(path.at(-1), map.exit);
  }
});

test('dijkstraMap: distances, multi-source, maxDist, unreachable', () => {
  const { map, open } = grid([
    '#######',
    '#..#..#',
    '#..#..#',
    '#.....#',
    '#######']);
  const d = dijkstraMap(map, [{ x: 1, y: 1 }], open);
  assert.ok(d instanceof Int16Array && d.length === 35);
  assert.equal(d[idx(map, 1, 1)], 0);
  assert.equal(d[idx(map, 2, 2)], 2);
  assert.equal(d[idx(map, 5, 1)], 8);
  assert.equal(d[idx(map, 3, 1)], -1, 'walls are unreachable');
  const two = dijkstraMap(map, [{ x: 1, y: 1 }, { x: 5, y: 1 }], open);
  assert.equal(two[idx(map, 5, 1)], 0);
  assert.equal(two[idx(map, 3, 3)], 4);
  assert.equal(two[idx(map, 4, 2)], 2);
  const near = dijkstraMap(map, [{ x: 1, y: 1 }], open, 3);
  assert.equal(near[idx(map, 2, 3)], 3);
  assert.equal(near[idx(map, 3, 3)], -1, 'beyond maxDist');
});
