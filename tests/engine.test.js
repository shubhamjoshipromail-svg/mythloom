import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRun, makeRegion, playRun } from './bot.js';
import { normAbility, normRegion, extractJson, parseSprites, normImprov, normDialogue } from '../src/content/schema.js';
import { updatePressure, regionBudget, enemyStats } from '../src/engine/balance.js';
import { DIFFICULTIES, MAP_KINDS, OBJECTIVES } from '../src/engine/constants.js';

test('validator repairs hostile or broken model output', () => {
  const ab = normAbility({ name: 'x'.repeat(200), shape: 'orbital', element: 'plasma', effects: [{ kind: 'damage', power: 999 }, { kind: 'win_game', power: 1 }, { kind: 'status', status: 'godmode', power: 2 }] });
  assert.equal(ab.shape, 'bolt'); assert.equal(ab.element, 'phys'); assert.equal(ab.effects.length, 1); assert.equal(ab.effects[0].power, 3);
  assert.ok(ab.name.length <= 28 && ab.cooldown >= 2);
  const r = normRegion({ enemies: 'lots', boss: null, items: [{ type: 'weapon', name: 'God Sword', atk: 9999 }], objective: { kind: 'instant_win' }, decision: { options: [{ reward: 'gold' }, { reward: 'gold' }] } }, { tier: 1 });
  assert.ok(r.enemies.length >= 2 && r.boss.abilities.length >= 1);
  assert.equal(r.items[0].atk, undefined);
  assert.ok(OBJECTIVES.includes(r.objective.kind));
  assert.notEqual(r.decision.options[0].reward, r.decision.options[1].reward);
  assert.deepEqual(extractJson('sure! ```json\n{"a":{"b":"}"}}\n``` done'), { a: { b: '}' } });
  assert.equal(extractJson('{"a":1,"b":{"c":2').a, 1);
  assert.equal(normImprov({ success: { shape: 'nova', effects: [{ kind: 'damage', power: 50 }] }, risk: 'free' }).risk, 'risky');
  assert.equal(normDialogue({ say: 'hi', act: { type: 'grant_everything' } }).act, 'none');
});

test('sprite parser pads, trims and rejects junk', () => {
  const rows = Array.from({ length: 16 }, (_, y) => (y > 3 && y < 12 ? '....0333330.....' : '................')).join('\n');
  const s = parseSprites(`@a\n${rows}\n@b\nhello\n@c\n${'f'.repeat(16)}\n`, ['a', 'b', 'c']);
  assert.ok(s.a && s.a.length === 16 && s.a.every((r) => r.length === 16));
  assert.equal(s.b, undefined); assert.equal(s.c, undefined);
  const full = Array.from({ length: 16 }, () => '0123012301230123').join('\n'), flat = Array.from({ length: 16 }, () => '3'.repeat(16)).join('\n');
  const t = parseSprites(`@wall\n${full}\n@blob\n${flat}\n`, ['wall', 'blob']);
  assert.ok(t.wall, 'scenery may fill the whole tile'); assert.equal(t.blob, undefined, 'a single-colour block is not a drawing');
});

test('every map kind and objective builds a playable region', () => {
  let n = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const run = makeRun(seed);
    run.bible.acts[0].kind = MAP_KINDS[seed % MAP_KINDS.length];
    const g = makeRegion(run, 1, seed);
    assert.ok(g.player && g.actors.filter((a) => a.side === 'foe').length >= 3, 'has enemies');
    const o = g.objective;
    if (o.kind === 'slay') assert.ok(g.boss); else assert.equal(g.props.filter((p) => ['relic', 'device', 'captive'].includes(p.type)).length, o.need);
    // nothing spawns on top of the player or inside walls
    for (const a of g.actors) assert.ok(g.walkable(a.x, a.y) || g.tile(a.x, a.y) === 6, `${a.name} on walkable tile`);
    assert.ok(g.actors.filter((a) => a.side === 'foe').every((a) => Math.abs(a.x - g.player.x) + Math.abs(a.y - g.player.y) >= 5));
    n++;
  }
  assert.equal(n, 30);
});

test('difficulty raises the budget and pressure never drops below its floor', () => {
  assert.ok(regionBudget(2, 'nightmare') > regionBudget(2, 'veteran') && regionBudget(2, 'veteran') > regionBudget(2, 'adventure') && regionBudget(2, 'adventure') > regionBudget(2, 'story'));
  for (const k of Object.keys(DIFFICULTIES)) {
    let p = 1;
    for (let i = 0; i < 10; i++) p = updatePressure(p, k, { deaths: 3, minHpFrac: 0, consumablesLeft: 0 });
    assert.equal(p, DIFFICULTIES[k].floor);
    for (let i = 0; i < 20; i++) p = updatePressure(p, k, { deaths: 0, minHpFrac: 0.9, consumablesLeft: 6 });
    assert.equal(p, 1.45);
  }
  const arch = { role: 'brute', abilities: [] };
  assert.ok(enemyStats(arch, 3, 'nightmare').atk > enemyStats(arch, 3, 'story').atk);
});

test('a head-on bot can finish runs, and harder settings are measurably harder', () => {
  const rate = {};
  for (const k of ['story', 'adventure', 'veteran', 'nightmare']) {
    let wins = 0, stuck = 0; const N = 24;
    for (let s = 1; s <= N; s++) { const r = playRun(s, k); if (r.won) wins++; if (r.stuck) stuck++; }
    rate[k] = wins / N;
    assert.equal(stuck, 0, `${k}: no run may stall`);
  }
  console.log('bot win rates', rate);
  assert.ok(rate.story >= rate.adventure && rate.adventure >= rate.nightmare, 'ordering');
  assert.ok(rate.story >= 0.6, 'story is finishable by a mindless bot');
  assert.ok(rate.adventure <= 0.7, 'adventure is not a walkover for a mindless bot');
  assert.ok(rate.nightmare <= 0.3, 'nightmare punishes head-on play');
});

test('a status removed mid-tick does not break the turn', async () => {
  const { makeRun, makeRegion } = await import('./bot.js');
  const run = makeRun('tick', 'adventure'); const g = makeRegion(run, 1);
  const p = g.player;
  g.addStatus(p, 'poison', 3, null, { dot: 1 }); g.addStatus(p, 'slow', 3, null);
  const orig = g.damage.bind(g); g.damage = (a, ...r) => { const out = orig(a, ...r); delete a.st.slow; return out; };
  assert.doesNotThrow(() => g.tickStatuses(p));
});

test('JSON from small models is repaired: bare words, trailing commas', async () => {
  const { extractJson, repairJson } = await import('../src/content/schema.js');
  assert.deepEqual(extractJson('Sure! {"scale":dorian,"root":2,"ok":true,"n":null,"list":[fire, "ice",],"mood":harmonic_minor, "s":"a, } b: c",}'),
    { scale: 'dorian', root: 2, ok: true, n: null, list: ['fire', 'ice'], mood: 'harmonic_minor', s: 'a, } b: c' });
  const tricky = String.raw`{"a":"he said \"hi, }\" ok"}`;
  assert.equal(repairJson(tricky), tricky, 'escaped quotes inside strings are left alone');
  assert.throws(() => extractJson('{"a": }'));
});

test('each run seed gives the world prompt its own undercurrents', async () => {
  const { sparks, biblePrompt } = await import('../src/director/prompts.js');
  assert.deepEqual(sparks('abc'), sparks('abc'));
  assert.equal(new Set(sparks('abc')).size, 3);
  const seen = new Set(); for (let i = 0; i < 200; i++) seen.add(sparks('run' + i).join());
  assert.ok(seen.size > 190, `only ${seen.size} distinct triples in 200 seeds`);
  assert.match(biblePrompt({ theme: 't', goal: 'g', length: 3, diffLabel: 'Adventure', seed: 'abc' }), /UNDERCURRENTS/);
  assert.doesNotMatch(biblePrompt({ theme: 't', goal: 'g', length: 3, diffLabel: 'Adventure' }), /UNDERCURRENTS/);
});
