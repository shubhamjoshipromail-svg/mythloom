// A simple scripted player used by tests and balance checks. It fights head-on with no
// cleverness, so its win rate is a floor for what a thinking player achieves.
import { RNG } from '../src/engine/rng.js';
import { Game, newHero } from '../src/engine/game.js';
import { findPath } from '../src/engine/path.js';
import { isWalkableTile } from '../src/engine/mapgen.js';
import { normBible, normRegion } from '../src/content/schema.js';
import { fallbackBible, fallbackRegion } from '../src/content/fallback.js';
import { updatePressure, REGEN_CAP } from '../src/engine/balance.js';
import { T } from '../src/engine/constants.js';

export function makeRun(seed, diffKey = 'adventure', length = 3) {
  const rng = new RNG(seed);
  const ctx = { theme: 'test', goal: 'test', length };
  const bible = normBible(fallbackBible(ctx, rng), ctx);
  return { rng, bible, hero: newHero(bible), diffKey, length, pressure: 1 };
}
export function makeRegion(run, tier, seed) {
  const final = tier === run.length;
  const ctx = { tier, final, kind: run.bible.acts[tier - 1].kind, nemesisName: run.bible.nemesis.name, law: run.law };
  const pack = normRegion(fallbackRegion(ctx, run.rng.fork('pack' + tier)), ctx);
  return new Game({ pack, tier, final, diffKey: run.diffKey, pressure: run.pressure, seed, hero: run.hero });
}

function stepTo(g, tx, ty, adjacent = false) {
  const p = g.player;
  if (adjacent && Math.abs(p.x - tx) + Math.abs(p.y - ty) === 1) return g.move(tx - p.x, ty - p.y) || g.wait();
  const fixed = new Set(g.props.filter((q) => !q.gone).map((q) => q.y * g.map.w + q.x));
  for (const a of g.actors) if (a.kind === 'npc' && a.hp > 0) fixed.add(a.y * g.map.w + a.x);
  // a cautious player keeps to dry ground: shallows are only used to get off them
  const wet = g.shoal && !g.shoal[p.y * g.map.w + p.x] ? g.shoal : null;
  const ok = (k, hazards) => k === ty * g.map.w + tx || (isWalkableTile(g.map.tiles[k]) && !fixed.has(k) && !(wet && wet[k]) && (hazards || (g.map.tiles[k] !== T.HAZARD && !g.fire[k])));
  let step = findPath(g.map, { x: p.x, y: p.y }, { x: tx, y: ty }, (k) => ok(k, false), { maxNodes: 6000, allowAdjacent: adjacent })[0];
  if (!step) step = findPath(g.map, { x: p.x, y: p.y }, { x: tx, y: ty }, (k) => ok(k, true), { maxNodes: 6000, allowAdjacent: adjacent })[0];
  if (!step) return g.wait();
  return g.move(step.x - p.x, step.y - p.y) || g.wait();
}

// worth walking to: there is a route, and it is not a long detour around something the enemy is not crossing either
function reachable(g, f) { const p = g.player; if (Math.abs(p.x - f.x) + Math.abs(p.y - f.y) === 1) return true; const n = findPath(g.map, { x: p.x, y: p.y }, { x: f.x, y: f.y }, (k) => isWalkableTile(g.map.tiles[k]), { maxNodes: 1500, allowAdjacent: true }).length; return n > 0 && n <= 20; }

export function botTurn(g) {
  const p = g.player, h = g.hero;
  for (const e of g.drain()) {
    if (e.type !== 'modal') continue;
    if (e.kind === 'decision') g.decide(0);
    if (e.kind === 'boon') { const b = g.pack.boons[0]; if (!g.learnBoon(b)) g.learnBoon(b, 0); if (e.prop) e.prop.used = true; }
    if (e.kind === 'exit') return 'exit';
  }
  if (g.over) return g.over;
  if (g.exitOpen && g.tile(p.x, p.y) === T.EXIT) return 'exit';
  // loop breaker: a tile entered many times means two routes are fighting each other (or a gust keeps
  // undoing the same stretch). Wander a little, as a player would try something else.
  const here = p.y * g.map.w + p.x, seen = (g._visits ||= new Map());
  if (g._last !== here) { g._last = here; seen.set(here, (seen.get(here) || 0) + 1); if (seen.get(here) >= 7) { g._wander = 10; seen.clear(); g._goal = null; } }
  if (g._wander > 0 && !g.visibleFoes().some((f) => f.awake && Math.abs(f.x - p.x) + Math.abs(f.y - p.y) === 1)) {
    g._wander--;
    const opts = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dy]) => g.free(p.x + dx, p.y + dy));
    if (opts.length) { const d = g.rng.pick(opts); g.move(d[0], d[1]); return null; }
  }
  const trail = (g._trail ||= []); trail.push(p.y * g.map.w + p.x); if (trail.length > 16) trail.shift();
  if (trail.length === 16 && new Set(trail).size <= 4 && !g.inCombat() === false && !g.visibleFoes().length) { const d = g.rng.pick([[1, 0], [-1, 0], [0, 1], [0, -1]]); g._trail = []; for (let k = 0; k < 6; k++) g.move(d[0], d[1]); return null; }
  // step off ground that is about to be struck, as any player would
  if (g.falling.some((f) => f.x === p.x && f.y === p.y)) {
    const d = [[1, 0], [-1, 0], [0, 1], [0, -1]].find(([dx, dy]) => g.free(p.x + dx, p.y + dy) && g.tile(p.x + dx, p.y + dy) !== T.HAZARD && !g.falling.some((f) => f.x === p.x + dx && f.y === p.y + dy));
    if (d) { g.move(d[0], d[1]); return null; }
  }
  // equip anything better
  h.bag.forEach((it, i) => { if (it.type === 'weapon' && it.nums.atk > (h.weapon?.nums.atk || 0)) g.equip(i); else if (it.type === 'charm' && h.charms.length < 2) g.equip(i); });
  const healI = h.consumables.findIndex((c) => c.ability.effects.some((e) => e.kind === 'heal'));
  if (p.hp < p.maxHp * 0.45 && healI >= 0) { g.useConsumable(healI); return null; }
  const foes = g.visibleFoes().filter((f) => f.awake).sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y));
  if (foes.length) {
    const f = foes[0];
    for (let s = 0; s < p.abilities.length; s++) { const ab = p.abilities[s]; if (ab.cd === 0 && ab.shape !== 'self' && g.canTarget(p, ab, f.x, f.y) && (ab.shape !== 'nova' || Math.hypot(f.x - p.x, f.y - p.y) <= ab.radius + 0.5)) { if (g.cast(s, f.x, f.y)) return null; } }
    if (g.attackAt(f.x, f.y)) return null;
    if (reachable(g, f)) { stepTo(g, f.x, f.y, true); return null; } // otherwise ignore it and carry on
  }
  // catch your breath between fights, as any player would
  if (!g.inCombat() && p.hp < p.maxHp * REGEN_CAP[g.diffKey] - 1 && p.hp < p.maxHp * 0.9) { g.wait(); return null; }
  // head for whatever the objective needs (nearest first), then the exit
  let goal = null;
  if (!g.objective.done) {
    const props = g.props.filter((pr) => !pr.gone && !pr.used && ['relic', 'device', 'captive'].includes(pr.type)).sort((a, b) => Math.abs(a.x - p.x) + Math.abs(a.y - p.y) - Math.abs(b.x - p.x) - Math.abs(b.y - p.y));
    // commit to one target until it is dealt with, or the nearest one flips back and forth as we walk
    if (!g._goal || g._goal.gone || g._goal.used) g._goal = props[0] || null;
    goal = g._goal || (g.boss && g.boss.hp > 0 ? g.boss : null);
  }
  if (!goal) goal = g.exitOpen ? g.map.exit : null;
  if (!goal) return g.wait(), null;
  stepTo(g, goal.x, goal.y, goal !== g.map.exit);
  return null;
}

// plays a whole run; returns { won, tier, turns, deaths, minHp[] }
export function playRun(seed, diffKey, length = 3, maxTurns = 4000, law = undefined) {
  const run = makeRun(seed, diffKey, length); run.law = law;
  const out = { won: false, tier: 0, turns: 0, minHp: [], levels: [] };
  for (let tier = 1; tier <= length; tier++) {
    const g = makeRegion(run, tier, seed * 100 + tier);
    out.tier = tier;
    let res = null, n = 0;
    while (!res && n++ < maxTurns) res = botTurn(g);
    out.turns += g.turn; out.minHp.push(+g.perf.minHpFrac.toFixed(2)); out.levels.push(run.hero.level);
    if (res === 'dead' || !res) { out.stuck = !res; return out; }
    if (res === 'won') { out.won = true; return out; }
    run.pressure = updatePressure(run.pressure, diffKey, { ...g.perf, consumablesLeft: run.hero.consumables.reduce((a, c) => a + c.qty, 0) });
    run.hero.hp = g.player.hp;
  }
  return out;
}
