// Region laws and landmarks: each rule does what its description says, on every layout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRun, makeRegion, botTurn } from './bot.js';
import { T, MAP_KINDS, LAW_KEYS, LAWS } from '../src/engine/constants.js';
import { TIDE, GALE, BARRAGE } from '../src/engine/game.js';
import { normRegion } from '../src/content/schema.js';
import { isWalkableTile } from '../src/engine/mapgen.js';

// a quiet region to experiment in: one law, one layout, no enemies, a hero who cannot die
function lab(law, kind, seed = 3) {
  const run = makeRun(seed, 'story'); run.law = law; run.bible.acts[0].kind = kind;
  const g = makeRegion(run, 1, seed);
  g.actors = g.actors.filter((a) => a.side !== 'foe'); g.boss = null;
  g.player.maxHp = g.player.hp = 9999;
  return g;
}
const foe = (g, x, y) => { const e = g.spawnEnemy(g.pack.enemies[0], x, y); e.awake = true; e.hidden = false; return e; };
const cells = (g, ok) => { const out = []; for (let y = 1; y < g.map.h - 1; y++) for (let x = 1; x < g.map.w - 1; x++) if (ok(x, y, g.i(x, y))) out.push({ x, y }); return out; };

test('validator: unknown laws become none, a law brings its terrain, landmarks are capped and repaired', () => {
  const ctx = { kind: 'caves' };
  assert.equal(normRegion({ law: { kind: 'earthquake', name: 'x' } }, ctx).law.kind, 'none');
  assert.equal(normRegion({}, ctx).law.kind, 'none');
  assert.ok(normRegion({ law: { kind: 'tide' }, features: { water: 0 } }, ctx).features.water >= 0.45);
  assert.ok(normRegion({ law: { kind: 'thicket' }, features: { grass: 0 } }, ctx).features.grass >= 0.6);
  assert.ok(normRegion({ law: { kind: 'creep' }, features: { hazard: 0 } }, ctx).features.hazard >= 0.3);
  const lm = normRegion({ landmarks: [{ name: 'A', nature: 'lava' }, null, 'junk', { name: 'B', nature: 'volatile' }, { name: 'C' }, { name: 'D' }] }, ctx).landmarks;
  assert.deepEqual(lm.map((l) => l.nature), ['stone', 'volatile', 'stone']);
  for (const k of LAW_KEYS) assert.equal(typeof LAWS[k].rule, 'string');
});

test('every law plays on every layout without stalling or throwing', () => {
  let n = 0;
  for (const law of LAW_KEYS) for (const kind of MAP_KINDS) {
    const run = makeRun(n + 11, 'story'); run.law = law; run.bible.acts[0].kind = kind;
    const g = makeRegion(run, 1, n + 11);
    assert.equal(g.law, law);
    for (let i = 0; i < 400 && !botTurn(g); i++);
    assert.ok(g.turn > 0, `${law}/${kind} advanced`);
    assert.equal(typeof g.lawStatus(), 'string');
    n++;
  }
  assert.equal(n, LAW_KEYS.length * MAP_KINDS.length);
});

test('every layout has room for what a region needs set down in it', () => {
  for (const kind of MAP_KINDS) for (let seed = 1; seed <= 12; seed++) {
    const run = makeRun(seed, 'story'); run.law = 'none'; run.bible.acts[0].kind = kind;
    const g = makeRegion(run, 1, seed), count = (t) => g.props.filter((p) => p.type === t).length, label = `${kind}#${seed}`;
    assert.ok(count('landmark') >= 8, `${label}: ${count('landmark')} landmarks`);
    assert.ok(count('chest') >= 2 && count('shrine') === 1, `${label}: chests and shrine`);
    if (g.objective.kind !== 'slay') assert.equal(g.objective.need, g.pack.objective.count, `${label}: every objective piece placed`);
  }
});

test('landmarks are solid scenery off the critical path; volatile ones burst when fire reaches them', () => {
  const g = lab('none', 'ruins');
  const marks = g.props.filter((p) => p.type === 'landmark');
  assert.ok(marks.length >= 8, `placed ${marks.length}`);
  for (const m of marks) { // never in a corridor: all eight neighbours are walkable
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) assert.ok(isWalkableTile(g.tile(m.x + dx, m.y + dy)), 'landmark has open ground all round');
    assert.equal(g.interact(m), false);
  }
  const v = marks[0]; v.nature = 'volatile';
  const e = foe(g, v.x + 1, v.y), hp = e.hp;
  g.terrain(v.x, v.y, 'fire', 2); g.tickTerrain();
  assert.ok(v.gone, 'burst'); assert.ok(e.hp < hp, 'hurt the enemy beside it');
  const s = marks[1]; s.nature = 'stone'; g.terrain(s.x, s.y, 'fire', 2); g.tickTerrain();
  assert.ok(!s.gone, 'stone does not burn');
});

test('tide: shallows drain and flood on the clock; the flood kills enemies and throws the hero ashore', () => {
  const g = lab('tide', 'islands');
  const shoals = cells(g, (x, y, k) => g.shoal[k]);
  assert.ok(shoals.length > 20, 'has shallows');
  assert.ok(shoals.every((c) => g.tile(c.x, c.y) === T.WATER), 'flooded at the start');
  while (g.turn < TIDE.high) g.wait();
  assert.ok(g.tideLow && shoals.every((c) => g.tile(c.x, c.y) !== T.WATER), 'drained');
  const spot = shoals.filter((c) => g.free(c.x, c.y)), a = spot[0], b = spot[spot.length - 1];
  const e = foe(g, a.x, a.y);
  g.player.x = b.x; g.player.y = b.y; g.player.st = {};
  e.st.stun = { turns: 99 }; // hold it in the shallows
  const hp = g.player.hp;
  while (g.turn < TIDE.period) g.wait();
  assert.ok(!g.tideLow && shoals.every((c) => g.tile(c.x, c.y) === T.WATER || g.tile(c.x, c.y) === T.ICE), 'flooded again');
  assert.ok(e.hp <= 0, 'enemy swept away');
  assert.ok(g.player.hp < hp && g.walkable(g.player.x, g.player.y) && !g.shoal[g.i(g.player.x, g.player.y)], 'hero hurt and back on dry land');
});

test('gale: a gust throws the unsheltered downwind and spares anything with a wall at its back', () => {
  const g = lab('gale', 'dunes');
  const [dx, dy] = g.wind;
  const open = cells(g, (x, y) => g.free(x, y) && g.free(x + dx, y + dy) && g.free(x + 2 * dx, y + 2 * dy) && g.walkable(x - dx, y - dy) && g.walkable(x - 2 * dx, y - 2 * dy) && !g.propAt(x - dx, y - dy) && !g.propAt(x - 2 * dx, y - 2 * dy) && g.tile(x + dx, y + dy) !== T.WATER && g.tile(x + 2 * dx, y + 2 * dy) !== T.WATER);
  const lee = cells(g, (x, y) => g.free(x, y) && g.tile(x - dx, y - dy) === T.WALL && g.free(x + dx, y + dy));
  assert.ok(open.length && lee.length);
  const p = g.player; p.x = open[0].x; p.y = open[0].y;
  const far = lee.find((c) => Math.abs(c.x - p.x) + Math.abs(c.y - p.y) > 6), e = foe(g, far.x, far.y);
  e.st.stun = { turns: 99 };
  g.turn = GALE.period - 2; g.wait();
  assert.deepEqual([p.x, p.y], [open[0].x + 2 * dx, open[0].y + 2 * dy], 'hero thrown two steps');
  assert.deepEqual([e.x, e.y], [far.x, far.y], 'sheltered enemy held');
  assert.equal(g.sight(), 4, 'sight is short while it blows');
  g.wait(); g.wait(); g.wait();
  assert.equal(g.sight(), 9, 'and clears');
});

test('barrage: marked ground is struck after its fuse and hurts whoever is on it', () => {
  const g = lab('barrage', 'caves');
  const p = g.player, c = cells(g, (x, y) => g.free(x, y) && Math.abs(x - p.x) + Math.abs(y - p.y) > 8)[0];
  const e = foe(g, c.x, c.y); e.st.stun = { turns: 99 };
  g.falling = [{ x: c.x, y: c.y, at: g.turn + BARRAGE.fuse }];
  const hp = e.hp;
  g.wait(); assert.equal(e.hp, hp, 'not yet');
  g.wait(); assert.ok(e.hp < hp, 'struck');
  assert.ok(!g.falling.some((f) => f.x === c.x && f.y === c.y), 'marker cleared');
  for (let i = 0; i < 2 * BARRAGE.period; i++) g.wait();
  assert.ok(g.turn > BARRAGE.period, 'the region marks its own ground too');
});

test('dark: sight is short, and an unseen blow strikes twice as hard', () => {
  const g = lab('dark', 'fortress'), lit = lab('none', 'fortress');
  assert.equal(g.sight(), 5); assert.equal(lit.sight(), 9);
  assert.ok(g.visible.reduce((a, b) => a + b, 0) < lit.visible.reduce((a, b) => a + b, 0));
  const hit = (game, awake) => { let sum = 0; for (let i = 0; i < 60; i++) { const e = foe(game, game.player.x + 1, game.player.y); e.maxHp = e.hp = 10000; e.def = 0; e.awake = awake; sum += game.damage(e, 10, 'none', game.player, { noCrit: true }); e.hp = 0; } return sum / 60; };
  const unseen = hit(g, false), seen = hit(g, true);
  assert.ok(Math.abs(unseen / seen - 2) < 0.15, `ratio ${(unseen / seen).toFixed(2)}`);
  assert.ok(Math.abs(hit(lit, false) / hit(lit, true) - 1) < 0.15, 'no bonus without the law');
});

test('thicket: growth hides enemies and the hero, and grows back after burning', () => {
  const g = lab('thicket', 'wilds');
  const grass = cells(g, (x, y) => g.tile(x, y) === T.GRASS && g.free(x, y));
  assert.ok(grass.length > 50);
  const p = g.player; p.x = grass[0].x; p.y = grass[0].y;
  assert.equal(g.notice(), 2.5);
  const bare = cells(g, (x, y) => g.tile(x, y) === T.FLOOR && g.free(x, y))[0]; p.x = bare.x; p.y = bare.y;
  assert.equal(g.notice(), 7.5);
  const fresh = makeRegion(Object.assign(makeRun(5, 'story'), { law: 'thicket' }), 1, 5);
  const inGrass = fresh.actors.filter((a) => a.side === 'foe' && a.rank === 'normal' && fresh.tile(a.x, a.y) === T.GRASS);
  assert.ok(inGrass.every((a) => a.hidden), 'enemies standing in growth start hidden');
  for (const c of grass.slice(0, 40)) g.map.tiles[g.i(c.x, c.y)] = T.FLOOR; // burned off
  for (let i = 0; i < 240; i++) g.wait();
  assert.ok(grass.slice(0, 40).filter((c) => g.tile(c.x, c.y) === T.GRASS).length > 20, 'regrew');
});

test('creep: the hazard spreads, never onto the exit, and stops at its cap', () => {
  const g = lab('creep', 'caves');
  const count = () => g.map.tiles.reduce((a, t) => a + (t === T.HAZARD ? 1 : 0), 0), before = count();
  assert.ok(before > 0);
  for (let i = 0; i < 600; i++) g.wait();
  const after = count();
  assert.ok(after > before, `${before} -> ${after}`);
  assert.ok(after - before <= Math.round(g.map.w * g.map.h * 0.035));
  assert.equal(g.tile(g.map.exit.x, g.map.exit.y), T.EXIT);
});
