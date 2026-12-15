// Compare Claude models as the game's director. Not part of `npm test`: it spends real tokens.
//   node tools/bench-models.mjs [--models haiku,sonnet,opus] [--worlds 2] [--effort low] [--out file.json]
// For each model and each premise it generates a world, its first region, that region's sprites,
// one line of dialogue and one improvised action, and counts every place the model stepped
// outside the engine's vocabulary (a "slip": the validator repairs it, but the idea is lost).
import { writeFileSync } from 'node:fs';
import { Director, spriteWants } from '../src/director/director.js';
import { complete } from '../server/claude-cli.mjs';
import { extractJson, parseSprites } from '../src/content/schema.js';
import { parseTheme } from '../src/audio.js';
import { Game, newHero } from '../src/engine/game.js';
import * as C from '../src/engine/constants.js';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const MODELS = arg('models', 'haiku,sonnet,opus').split(',');
const EFFORT = arg('effort', 'low');
const ART = arg('art', ''); // model for sprites; default: the model under test. Append ! to switch thinking off.
const PREMISES = [
  ['a drowned clockwork city where the tide keeps time', 'find my sister who vanished into the tide vaults'],
  ['a night market run by moths on the back of a sleeping giant', 'buy back the name I sold'],
  ['an orbital greenhouse gone feral after the crew left', 'restart the last seed vault before the orbit decays'],
  ['a snowbound monastery where every bell is a prison', 'free the monk who taught me to lie'],
].slice(0, +arg('worlds', 2));

const hex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
function abilitySlips(a, where, out) {
  if (!a || typeof a !== 'object') return out.push(`${where}: not an object`);
  if (!C.ELEMENTS.includes(a.element)) out.push(`${where}.element=${a.element}`);
  if (!C.SHAPES.includes(a.shape)) out.push(`${where}.shape=${a.shape}`);
  if (!Array.isArray(a.effects) || !a.effects.length || a.effects.length > 3) return out.push(`${where}.effects count`);
  for (const e of a.effects) {
    if (!C.EFFECT_KEYS.includes(e?.kind)) out.push(`${where}.effect=${e?.kind}`);
    if (e?.kind === 'status' && !C.STATUS_KEYS.includes(e.status)) out.push(`${where}.status=${e.status}`);
    if (e?.kind === 'terrain' && !C.TERRAIN_FX.includes(e.terrain)) out.push(`${where}.terrain=${e.terrain}`);
    if (![1, 2, 3].includes(e?.power)) out.push(`${where}.power=${e?.power}`);
  }
}
function worldSlips(b, length) {
  const s = [], m = b.music || {};
  if (!Array.isArray(b.palette) || b.palette.length !== 16 || !b.palette.every(hex)) s.push('palette');
  if (!C.MOOD_KEYS.includes(m.mood)) s.push(`mood=${m.mood}`);
  if (!C.SCALE_KEYS.includes(m.scale)) s.push(`scale=${m.scale}`);
  if (!C.VOICE_KEYS.includes(m.voice)) s.push(`voice=${m.voice}`);
  const bars = (t) => String(t || '').split('|').filter((b) => /\d/.test(b)).length;
  if (!parseTheme(m.theme, 64)) s.push('theme unplayable'); else if (bars(m.theme) !== 4) s.push(`theme bars ${bars(m.theme)}`);
  if (!parseTheme(m.bossTheme, 32)) s.push('bossTheme unplayable'); else if (bars(m.bossTheme) !== 2) s.push(`bossTheme bars ${bars(m.bossTheme)}`);
  const kinds = (b.acts || []).map((a) => a?.kind);
  if (kinds.length !== length) s.push(`acts=${kinds.length}`);
  if (!kinds.every((k) => C.MAP_KINDS.includes(k))) s.push(`act kind ${kinds}`);
  if (new Set(kinds).size !== kinds.length) s.push('repeated layout');
  abilitySlips(b.kit?.ability, 'kit.ability', s);
  if (!C.WEAPON_REACH.includes(b.kit?.weapon?.reach)) s.push(`reach=${b.kit?.weapon?.reach}`);
  return s;
}
function regionSlips(r) {
  const s = [], n = (v) => (Array.isArray(v) ? v.length : -1);
  if (!C.LAW_KEYS.includes(r.law?.kind)) s.push(`law=${r.law?.kind}`);
  if (n(r.landmarks) < 2 || n(r.landmarks) > 3) s.push(`landmarks=${n(r.landmarks)}`);
  for (const l of r.landmarks || []) if (!C.LANDMARK_NATURES.includes(l?.nature)) s.push(`nature=${l?.nature}`);
  for (const k of ['water', 'grass', 'hazard', 'rubble']) { const v = r.features?.[k]; if (typeof v !== 'number' || v < 0 || v > 1) s.push(`features.${k}=${v}`); }
  if (r.music?.mood && !C.MOOD_KEYS.includes(r.music.mood)) s.push(`region mood=${r.music.mood}`);
  if (n(r.enemies) < 3 || n(r.enemies) > 4) s.push(`enemies=${n(r.enemies)}`);
  [...(r.enemies || []), r.boss].forEach((e, i) => {
    const w = e === r.boss ? 'boss' : `enemy${i}`;
    if (!e) return s.push(`${w} missing`);
    if (!C.ROLE_KEYS.includes(e.role)) s.push(`${w}.role=${e.role}`);
    if (!C.ELEMENTS.includes(e.element)) s.push(`${w}.element=${e.element}`);
    if (!C.ELEMENTS.includes(e.weak)) s.push(`${w}.weak=${e.weak}`);
    (e.abilities || []).forEach((a, j) => abilitySlips(a, `${w}.ab${j}`, s));
    if (e.trait && !C.TRAIT_TRIGGERS.includes(e.trait.trigger)) s.push(`${w}.trait=${e.trait.trigger}`);
  });
  if (n(r.boss?.abilities) < 2) s.push(`boss abilities=${n(r.boss?.abilities)}`);
  if (n(r.items) < 5 || n(r.items) > 6) s.push(`items=${n(r.items)}`);
  for (const [i, it] of (r.items || []).entries()) {
    if (!C.ITEM_TYPES.includes(it?.type)) s.push(`item${i}.type=${it?.type}`);
    if (it?.type === 'charm' && !C.CHARM_PASSIVES.includes(it.passive)) s.push(`item${i}.passive=${it.passive}`);
    if (it?.type === 'consumable') abilitySlips(it.ability, `item${i}.ability`, s);
  }
  if (n(r.boons) !== 3) s.push(`boons=${n(r.boons)}`); (r.boons || []).forEach((a, j) => abilitySlips(a, `boon${j}`, s));
  if (n(r.npcs) < 1 || n(r.npcs) > 2) s.push(`npcs=${n(r.npcs)}`);
  if (!C.OBJECTIVES.includes(r.objective?.kind)) s.push(`objective=${r.objective?.kind}`);
  if (!C.TWISTS.includes(r.twist?.kind)) s.push(`twist=${r.twist?.kind}`);
  const o = r.decision?.options; if (n(o) < 2 || n(o) > 3) s.push(`options=${n(o)}`);
  for (const x of o || []) if (!C.REWARDS.includes(x?.reward)) s.push(`reward=${x?.reward}`);
  if (new Set((o || []).map((x) => x?.reward)).size !== n(o)) s.push('repeated reward');
  if (n(r.lore) !== 3) s.push(`lore=${n(r.lore)}`);
  return s;
}

async function one(model, [theme, goal], wi) {
  const raw = {}, calls = [];
  const d = new Director({ name: 'bench', complete: async (prompt, o) => { const r = await complete(prompt, { ...o, model: o.tier === 'art' && ART ? ART : model, effort: EFFORT }); return r; } });
  const ask0 = d.ask.bind(d);
  d.ask = async (kind, prompt, opts) => { const t = await ask0(kind, prompt, opts); (raw[kind] ||= []).push(t); return t; };
  d.onCall((c) => calls.push({ kind: c.kind, ok: c.ok, ms: c.ms, tin: c.tin, tout: c.tout, error: c.error }));
  const out = { model, theme, slips: {}, ok: {} };
  const ctx = { theme, goal, length: 3, diffKey: 'adventure', seed: 'bench' + wi };
  const { bible, source } = await d.world(ctx);
  out.ok.world = source === 'claude'; out.title = bible.title;
  if (out.ok.world) { try { out.slips.world = worldSlips(extractJson(raw.world.at(-1)), 3); } catch { out.slips.world = ['unparseable']; } }
  const hero = newHero(bible);
  const run = { bible, length: 3, diffKey: 'adventure', seed: ctx.seed, ledger: [], heroSummary: { level: 1, weapon: hero.weapon.name, abilities: hero.abilities.map((a) => a.name), ally: null } };
  const { pack, source: s2 } = await d.region(run, 1);
  out.ok.region = s2 === 'claude'; out.region = pack.name; out.law = pack.law.kind;
  if (out.ok.region) { try { out.slips.region = regionSlips(extractJson(raw.region.at(-1))); } catch { out.slips.region = ['unparseable']; } }
  out.jsonRetries = (raw.world?.length || 1) - 1 + (raw.region?.length || 1) - 1;
  const wants = spriteWants(bible, pack, 'r1', true);
  const firstTry = new Set();
  const sprites = await d.sprites(bible, wants, () => {});
  const firstRound = Math.ceil(wants.length / 6);
  (raw.sprites || []).slice(0, firstRound).forEach((t) => Object.keys(parseSprites(t, wants.map((w) => w.key))).forEach((k) => firstTry.add(k)));
  out.sprites = { wanted: wants.length, firstTry: firstTry.size, final: Object.keys(sprites).length, missing: wants.filter((w) => !sprites[w.key]).map((w) => w.key) };
  out.sample = sprites.hero || sprites.r1boss || Object.values(sprites)[0] || null;
  try { new Game({ pack, tier: 1, final: false, diffKey: 'adventure', seed: 7, hero }); out.ok.playable = true; } catch (e) { out.ok.playable = false; out.buildError = String(e.message); }
  const npc = pack.npcs[0];
  if (npc) try {
    const r = await d.talk({ bible, region: pack, npc, npcState: { attitude: 0, canGift: false }, hero: { name: bible.hero.name, level: 1 }, ledger: [], facts: [], chat: [{ who: 'npc', text: npc.opener }], say: 'What should I be afraid of here?' });
    out.ok.talk = !!r.say && r.replies.length === 3; out.talk = r.say; if (!out.ok.talk) out.talkRaw = raw.talk.at(-1);
  } catch (e) { out.ok.talk = false; out.talkRaw = String(e.message) + ' | ' + (raw.talk || []).at(-1); }
  try {
    const r = await d.improvise({ bible, region: pack, hero: { name: bible.hero.name, level: 1, weapon: hero.weapon.name, abilities: hero.abilities.map((a) => a.name) }, nearby: { actors: [`#e1 ${pack.enemies[0].name} (3 steps away)`], features: [pack.liquidName || 'water', pack.landmarks[0]?.name || 'rubble'] }, attempt: `I kick the ${pack.landmarks[0]?.name || 'rubble'} over onto the ${pack.enemies[0].name}` });
    out.ok.improv = typeof r.possible === 'boolean';
  } catch { out.ok.improv = false; }
  out.calls = calls;
  out.ms = { world: calls.find((c) => c.kind === 'world')?.ms, region: calls.find((c) => c.kind === 'region')?.ms, sprites: Math.max(0, ...calls.filter((c) => c.kind === 'sprites').map((c) => c.ms)), talk: calls.find((c) => c.kind === 'talk')?.ms, improv: calls.find((c) => c.kind === 'improvise')?.ms };
  out.tokens = { in: calls.reduce((a, c) => a + c.tin, 0), out: calls.reduce((a, c) => a + c.tout, 0), spriteOut: calls.filter((c) => c.kind === 'sprites').reduce((a, c) => a + c.tout, 0) };
  out.failed = calls.filter((c) => !c.ok).map((c) => `${c.kind}: ${c.error}`);
  return out;
}

const results = [];
await Promise.all(MODELS.map(async (model) => {
  for (const [wi, p] of PREMISES.entries()) {
    try { const r = await one(model, p, wi); results.push(r); console.log(`${model} #${wi} "${r.title}" world ${r.ok.world ? 'ok' : 'FALLBACK'} region ${r.ok.region ? 'ok' : 'FALLBACK'} slips ${(r.slips.world || []).length}+${(r.slips.region || []).length} sprites ${r.sprites.firstTry}/${r.sprites.final}/${r.sprites.wanted} missing [${r.sprites.missing}] failed ${r.failed.length}`); }
    catch (e) { results.push({ model, theme: p[0], crashed: String(e.stack || e) }); console.log(`${model} #${wi} CRASHED ${e.message}`); }
  }
}));
const s = (ms) => (ms ? (ms / 1000).toFixed(0) + 's' : '-');
console.log('\nmodel     worlds ok  region ok  slips/world  sprites first/final  world  region  sprites  talk  tokens in/out per world');
for (const model of MODELS) {
  const rs = results.filter((r) => r.model === model && !r.crashed); if (!rs.length) { console.log(model, 'no results'); continue; }
  const avg = (f) => rs.reduce((a, r) => a + (f(r) || 0), 0) / rs.length;
  console.log([model.padEnd(9), `${rs.filter((r) => r.ok.world).length}/${rs.length}`.padEnd(10), `${rs.filter((r) => r.ok.region).length}/${rs.length}`.padEnd(10), avg((r) => (r.slips.world || []).length + (r.slips.region || []).length).toFixed(1).padEnd(12),
    `${Math.round(100 * avg((r) => r.sprites.firstTry / r.sprites.wanted))}% / ${Math.round(100 * avg((r) => r.sprites.final / r.sprites.wanted))}%`.padEnd(20), s(avg((r) => r.ms.world)).padEnd(6), s(avg((r) => r.ms.region)).padEnd(7), s(avg((r) => r.ms.sprites)).padEnd(8), s(avg((r) => r.ms.talk)).padEnd(5), `${Math.round(avg((r) => r.tokens.in))} / ${Math.round(avg((r) => r.tokens.out))}`].join(' '));
}
const out = arg('out', ''); if (out) { writeFileSync(out, JSON.stringify(results, null, 1)); console.log('wrote', out); }
