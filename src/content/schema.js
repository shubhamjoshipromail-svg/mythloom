// Validation + repair for everything Claude returns. Nothing from the model reaches the engine
// without passing through here: enums are checked, lengths capped, numbers clamped, and anything
// missing is repaired from context rather than trusted. The engine then prices the result.
import {
  ELEMENTS, STATUS_KEYS, SHAPES, EFFECT_KEYS, TERRAIN_FX, ROLE_KEYS, TRAIT_TRIGGERS, OBJECTIVES, TWISTS,
  REWARDS, ITEM_TYPES, CHARM_PASSIVES, WEAPON_REACH, MAP_KINDS, SPRITE_SIZE, PALETTE_CHARS, LAW_KEYS, LANDMARK_NATURES, VOICE_KEYS, MOOD_KEYS, SCALE_KEYS,
} from '../engine/constants.js';
import { finalizeAbility, clamp } from '../engine/balance.js';
import { parseTheme, themeText } from '../audio.js';

const str = (v, max, dflt = '') => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ').slice(0, max) : dflt);
const oneOf = (v, list, dflt) => (list.includes(v) ? v : dflt);
const num = (v, a, b, dflt) => (Number.isFinite(+v) ? clamp(+v, a, b) : dflt);
const arr = (v) => (Array.isArray(v) ? v : []);
const hex = (v, dflt) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim()) ? v.trim().toLowerCase() : dflt);

// Smaller models copy a format spec too literally and write "scale":dorian or leave a trailing
// comma. Outside of strings: bare words become strings (true/false/null stay), ",}" loses its comma.
export function repairJson(s) {
  let out = '', i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"') { let j = i + 1; while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1; out += s.slice(i, j + 1); i = j + 1; continue; }
    if (/[A-Za-z_]/.test(c)) { let j = i; while (j < s.length && /[\w|+-]/.test(s[j])) j++; const w = s.slice(i, j); out += /^(true|false|null)$/.test(w) ? w : `"${w}"`; i = j; continue; }
    if (c === ',') { let j = i + 1; while (/\s/.test(s[j] || '')) j++; if (s[j] === '}' || s[j] === ']') { i++; continue; } }
    out += c; i++;
  }
  return out;
}
const parseLoose = (s) => { try { return JSON.parse(s); } catch (e) { try { return JSON.parse(repairJson(s)); } catch { throw e; } } };

// Pulls the first JSON object out of a model reply (tolerates code fences and stray prose).
export function extractJson(text) {
  if (text && typeof text === 'object') return text;
  const s = String(text || '');
  const start = s.indexOf('{');
  if (start < 0) throw new Error('no JSON object in reply');
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return parseLoose(s.slice(start, i + 1));
  }
  // truncated reply: try to close it
  return parseLoose(s.slice(start) + (inStr ? '"' : '') + '}'.repeat(Math.max(1, depth)));
}

export const DEFAULT_PALETTE = ['#14121f', '#2e2a45', '#4b4a6b', '#7d7f9e', '#b9bfd4', '#f2f0e6', '#7a3b2e', '#c4623a', '#e9a44c', '#f4dc7a', '#3f6b3a', '#7fb04f', '#2f5d8a', '#5aa9d6', '#7b4a9c', '#d86a9a'];

export function normAbility(raw, dflt = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const shape = oneOf(raw.shape, SHAPES, dflt.shape || 'bolt');
  const effects = [];
  for (const e of arr(raw.effects).slice(0, 3)) {
    if (!e || !EFFECT_KEYS.includes(e.kind)) continue;
    const eff = { kind: e.kind, power: Math.round(num(e.power, 1, 3, 1)) };
    if (eff.kind === 'status') { eff.status = oneOf(e.status, STATUS_KEYS, null); if (!eff.status) continue; }
    if (eff.kind === 'terrain') { eff.terrain = oneOf(e.terrain, TERRAIN_FX, null); if (!eff.terrain) continue; }
    // self-shaped abilities cannot push, pull, blink or deal damage to the user
    if (shape === 'self' && ['push', 'pull', 'blink', 'damage', 'drain'].includes(eff.kind)) continue;
    if (eff.kind === 'blink' && !['bolt', 'burst'].includes(shape)) continue;
    effects.push(eff);
  }
  if (!effects.length) effects.push(shape === 'self' ? { kind: 'shield', power: 1 } : { kind: 'damage', power: 1 });
  // an ability may summon at most once, and summons never come with stuns (keeps fights readable)
  const seen = new Set();
  const cleaned = effects.filter((e) => { const k = e.kind + (e.status || '') + (e.terrain || ''); if (seen.has(k)) return false; seen.add(k); return true; });
  return finalizeAbility({
    name: str(raw.name, 28, dflt.name || 'Strike'),
    desc: str(raw.desc, 110, ''),
    element: oneOf(raw.element, ELEMENTS, dflt.element || 'phys'),
    shape, effects: cleaned,
  });
}

export function normItem(raw, i = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const type = oneOf(raw.type, ITEM_TYPES, 'consumable');
  const it = { name: str(raw.name, 30, ['Odd Trinket', 'Worn Blade', 'Cloudy Vial'][i % 3]), desc: str(raw.desc, 110, ''), look: str(raw.look, 80, ''), type, element: oneOf(raw.element, ELEMENTS, 'phys') };
  if (type === 'weapon') {
    it.reach = oneOf(raw.reach, WEAPON_REACH, 'melee');
    const st = raw.onHit && oneOf(raw.onHit.status || raw.onHit, STATUS_KEYS, null);
    if (st && !['shield', 'regen', 'haste', 'rage'].includes(st)) it.onHit = st;
  } else if (type === 'charm') {
    it.passive = oneOf(raw.passive, CHARM_PASSIVES, CHARM_PASSIVES[i % CHARM_PASSIVES.length]);
  } else {
    it.ability = normAbility(raw.ability, { name: it.name, shape: 'self' }) || normAbility({ shape: 'self', effects: [{ kind: 'heal', power: 2 }] });
    it.ability.name = it.name;
  }
  return it;
}

export function normEnemy(raw, i = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const role = oneOf(raw.role, ROLE_KEYS, ROLE_KEYS[i % ROLE_KEYS.length]);
  const element = oneOf(raw.element, ELEMENTS, 'phys');
  const e = {
    name: str(raw.name, 28, 'Unnamed Thing ' + (i + 1)), desc: str(raw.desc, 120, ''), look: str(raw.look, 80, ''),
    role, element,
    weak: oneOf(raw.weak, ELEMENTS, null), resist: oneOf(raw.resist, ELEMENTS, null),
    abilities: arr(raw.abilities).slice(0, 2).map((a) => normAbility(a, { element })).filter(Boolean),
    trait: null,
  };
  if (e.weak === e.resist) e.resist = null;
  if (raw.trait && TRAIT_TRIGGERS.includes(raw.trait.trigger)) {
    const ab = normAbility({ ...raw.trait, shape: raw.trait.trigger === 'low_hp' ? 'self' : 'nova' }, { element, name: 'Trait' });
    if (ab) e.trait = { trigger: raw.trait.trigger, ability: ab, text: str(raw.trait.text, 80, '') };
  }
  return e;
}

export function normBible(raw, ctx) {
  raw = raw || {};
  const n = ctx.length;
  let palette = arr(raw.palette).map((c) => hex(c, null)).filter(Boolean);
  if (palette.length < 16) palette = palette.concat(DEFAULT_PALETTE.slice(palette.length));
  palette = palette.slice(0, 16);
  const acts = arr(raw.acts).slice(0, n).map((a, i) => ({
    name: str(a?.name, 40, `Chapter ${i + 1}`), beat: str(a?.beat, 200, ''), kind: oneOf(a?.kind, MAP_KINDS, MAP_KINDS[i % MAP_KINDS.length]),
  }));
  while (acts.length < n) acts.push({ name: `Chapter ${acts.length + 1}`, beat: '', kind: MAP_KINDS[acts.length % MAP_KINDS.length] });
  const kit = raw.kit || {};
  const weapon = normItem({ ...(kit.weapon || {}), type: 'weapon' }) || normItem({ type: 'weapon', name: 'Traveler\'s Blade' });
  const ability = normAbility(kit.ability, { name: 'Focused Blow', shape: 'melee' }) || normAbility({ name: 'Focused Blow', shape: 'melee', effects: [{ kind: 'damage', power: 2 }] });
  const tonic = normItem({ ...(kit.consumable || {}), type: 'consumable' });
  // the starting consumable is always a heal, so a new player has one safety net
  if (!tonic.ability.effects.some((e) => e.kind === 'heal')) tonic.ability = normAbility({ name: tonic.name, shape: 'self', effects: [{ kind: 'heal', power: 2 }] });
  const music = raw.music || {};
  return {
    title: str(raw.title, 50, 'The Unwritten Road'),
    premise: str(raw.premise, 420, `${ctx.theme}. ${ctx.goal}.`),
    tone: str(raw.tone, 80, 'adventurous'),
    hero: { name: str(raw.hero?.name, 24, 'The Wanderer'), epithet: str(raw.hero?.epithet, 50, ''), look: str(raw.hero?.look, 100, 'a cloaked traveler') },
    nemesis: { name: str(raw.nemesis?.name, 32, 'The Unseen'), nature: str(raw.nemesis?.nature, 160, ''), look: str(raw.nemesis?.look, 100, '') },
    factions: arr(raw.factions).slice(0, 3).map((f) => ({ name: str(f?.name, 32, 'Strangers'), creed: str(f?.creed, 120, '') })),
    palette,
    ui: { accent: hex(raw.ui?.accent, palette[8]), ink: hex(raw.ui?.ink, palette[5]), bg: hex(raw.ui?.bg, palette[0]) },
    // tunes are kept in canonical form, or dropped if there is not enough there to play
    music: { mood: oneOf(music.mood, MOOD_KEYS, 'mystic'), tempo: num(music.tempo, 50, 140, 84), root: Math.round(num(music.root, 0, 11, 2)), scale: oneOf(music.scale, SCALE_KEYS, 'dorian'),
      voice: oneOf(music.voice, VOICE_KEYS, ''), theme: themeText(parseTheme(music.theme, 64)), bossTheme: themeText(parseTheme(music.bossTheme, 32)) },
    acts,
    kit: { weapon, ability, consumable: tonic },
    opening: str(raw.opening, 500, ''),
  };
}

const MATS_FLOOR = ['stone', 'dirt', 'sand', 'wood', 'metal', 'snow', 'flesh', 'crystal', 'tile', 'moss'];
const MATS_WALL = ['rock', 'brick', 'trees', 'metal', 'crystal', 'bone', 'hedge', 'ice', 'coral'];

export function normRegion(raw, ctx) {
  raw = raw || {};
  const kind = oneOf(raw.kind, MAP_KINDS, ctx.kind || 'caves');
  const f = raw.features || {};
  const c = raw.colors || {};
  let enemies = arr(raw.enemies).slice(0, 4).map(normEnemy).filter(Boolean);
  while (enemies.length < 2) enemies.push(normEnemy({ name: enemies.length ? 'Skulker' : 'Prowler', role: enemies.length ? 'skirmisher' : 'brute' }, enemies.length));
  // a region made only of swarm fodder or only of tanks is not a fight worth having
  if (enemies.every((e) => e.role === enemies[0].role)) enemies[enemies.length - 1].role = enemies[0].role === 'archer' ? 'brute' : 'archer';
  const bossRaw = raw.boss || {};
  const boss = normEnemy({ role: 'brute', ...bossRaw, abilities: undefined }, 0);
  boss.abilities = arr(bossRaw.abilities).slice(0, 3).map((a) => normAbility(a, { element: boss.element })).filter(Boolean);
  if (!boss.abilities.length) boss.abilities.push(normAbility({ name: 'Crushing Arc', shape: 'nova', element: boss.element, effects: [{ kind: 'damage', power: 2 }] }));
  boss.title = str(bossRaw.title, 50, '');
  boss.taunt = str(bossRaw.taunt, 140, '');
  boss.lastWords = str(bossRaw.lastWords, 140, '');
  if (ctx.final && ctx.nemesisName) boss.name = boss.name.startsWith('Unnamed') ? ctx.nemesisName : boss.name;

  let items = arr(raw.items).slice(0, 7).map(normItem).filter(Boolean);
  if (!items.some((i) => i.type === 'consumable' && i.ability.effects.some((e) => e.kind === 'heal'))) {
    items.push(normItem({ type: 'consumable', name: 'Restorative', desc: 'Knits wounds.', ability: { shape: 'self', effects: [{ kind: 'heal', power: 2 }] } }));
  }
  if (!items.some((i) => i.type === 'weapon')) items.push(normItem({ type: 'weapon', name: 'Salvaged Weapon', reach: 'melee' }));
  if (!items.some((i) => i.type === 'charm')) items.push(normItem({ type: 'charm', name: 'Keepsake', passive: 'vigor' }));

  const boons = arr(raw.boons).slice(0, 3).map((b) => normAbility(b)).filter(Boolean);
  const fillers = [
    { name: 'Second Wind', shape: 'self', effects: [{ kind: 'heal', power: 2 }] },
    { name: 'Sweeping Blow', shape: 'nova', effects: [{ kind: 'damage', power: 2 }] },
    { name: 'Piercing Shot', shape: 'line', effects: [{ kind: 'damage', power: 2 }] },
  ];
  while (boons.length < 3) boons.push(normAbility(fillers[boons.length]));

  const npcs = arr(raw.npcs).slice(0, 2).map((n, i) => n && ({
    name: str(n.name, 28, 'Stranger'), role: str(n.role, 40, ''), look: str(n.look, 80, ''),
    persona: str(n.persona, 220, ''), wants: str(n.wants, 140, ''), secret: str(n.secret, 180, ''),
    knows: arr(n.knows).slice(0, 4).map((k) => str(k, 140, '')).filter(Boolean),
    opener: str(n.opener, 200, '...'),
    trader: !!n.trader,
    gift: Number.isInteger(n.gift) && n.gift >= 0 && n.gift < items.length ? n.gift : (i === 0 ? 0 : null),
    attitude: Math.round(num(n.attitude, -2, 2, 0)),
  })).filter(Boolean);

  const o = raw.objective || {};
  let okind = oneOf(o.kind, OBJECTIVES, 'slay');
  if (ctx.final) okind = 'slay';
  const objective = {
    kind: okind, title: str(o.title, 60, 'Press on'), brief: str(o.brief, 220, ''),
    target: str(o.target, 30, okind === 'retrieve' ? 'Relic' : okind === 'activate' ? 'Mechanism' : okind === 'rescue' ? 'Captive' : boss.name),
    targetLook: str(o.targetLook, 80, ''),
    count: okind === 'slay' ? 1 : Math.round(num(o.count, 1, 3, 2)),
    done: str(o.done, 200, ''),
  };
  const tw = raw.twist || {};
  const twist = { kind: oneOf(tw.kind, TWISTS, 'ambush'), when: oneOf(tw.when, ['early', 'mid', 'objective'], 'mid'), text: str(tw.text, 240, 'Something shifts.') };
  if (twist.kind === 'betrayal' && !npcs.length) twist.kind = 'ambush';

  const d = raw.decision || {};
  let options = arr(d.options).slice(0, 3).map((op) => op && ({
    label: str(op.label, 40, 'Go on'), text: str(op.text, 240, ''), reward: oneOf(op.reward, REWARDS, 'gold'),
    next: str(op.next, 160, ''), ledger: str(op.ledger, 140, ''),
  })).filter(Boolean);
  if (options.length < 2) options = [
    { label: 'Take what was won', text: '', reward: 'item', next: '', ledger: '' },
    { label: 'Leave it and move fast', text: '', reward: 'heal', next: '', ledger: '' },
  ];
  // no two options may hand out the same reward, otherwise the choice is cosmetic
  for (let i = 1; i < options.length; i++) {
    if (options.slice(0, i).some((p) => p.reward === options[i].reward)) options[i].reward = REWARDS.find((r) => !options.some((p) => p.reward === r)) || 'gold';
  }
  if (ctx.final) options = [];
  const m = raw.music || {};
  // the law of the place: a known kind or none. A law needs its terrain, so make sure there is some.
  const lw = raw.law && typeof raw.law === 'object' ? raw.law : {};
  const law = { kind: oneOf(lw.kind, LAW_KEYS, 'none'), name: str(lw.name, 32, ''), text: str(lw.text, 200, '') };
  const feat = { water: num(f.water, 0, 1, 0.2), grass: num(f.grass, 0, 1, 0.2), hazard: num(f.hazard, 0, 1, 0.1), rubble: num(f.rubble, 0, 1, 0.15) };
  if (law.kind === 'tide') feat.water = Math.max(feat.water, 0.45);
  if (law.kind === 'thicket') feat.grass = Math.max(feat.grass, 0.6);
  if (law.kind === 'creep') feat.hazard = Math.max(feat.hazard, 0.3);
  const landmarks = arr(raw.landmarks).filter((l) => l && typeof l === 'object').slice(0, 3).map((l) => ({
    name: str(l.name, 28, 'Standing Stone'), look: str(l.look, 80, ''), nature: oneOf(l.nature, LANDMARK_NATURES, 'stone'),
  }));
  return {
    name: str(raw.name, 44, 'Unknown Reach'), intro: str(raw.intro, 420, ''), recap: str(raw.recap, 240, ''),
    kind,
    features: feat, law, landmarks,
    mats: { floor: oneOf(raw.mats?.floor, MATS_FLOOR, 'stone'), wall: oneOf(raw.mats?.wall, MATS_WALL, 'rock') },
    colors: {
      floor: hex(c.floor, '#4a4658'), wall: hex(c.wall, '#23202e'), liquid: hex(c.liquid, '#2f5d8a'),
      plant: hex(c.plant, '#4f7a3f'), hazard: hex(c.hazard, '#c4623a'), light: hex(c.light, '#ffe6b0'),
    },
    hazardName: str(raw.hazardName, 20, 'hazard'), liquidName: str(raw.liquidName, 20, 'water'),
    music: { mood: oneOf(m.mood, MOOD_KEYS, ''), intensity: num(m.intensity, 0, 1, 0.3) }, // '' = keep the world's mood
    enemies, boss, items, boons, npcs, objective, twist,
    lore: arr(raw.lore).slice(0, 3).map((l) => str(l, 220, '')).filter(Boolean),
    decision: { prompt: str(d.prompt, 240, 'What now?'), options },
  };
}

// ---- sprites: "@key" header then 16 rows of 16 palette chars ('.' = transparent) ----
export function parseSprites(text, keys) {
  const out = {};
  const lines = String(text || '').split(/\r?\n/);
  let cur = null, rows = [];
  const flush = () => {
    if (cur && rows.length >= SPRITE_SIZE / 2) {
      const fixed = [];
      for (let y = 0; y < SPRITE_SIZE; y++) {
        let r = (rows[y] || '').toLowerCase().replace(/[^0-9a-f.]/g, '.');
        r = r.length >= SPRITE_SIZE ? r.slice(0, SPRITE_SIZE) : r + '.'.repeat(SPRITE_SIZE - r.length);
        fixed.push(r);
      }
      // reject near-empty drawings and single-colour blocks; the procedural fallback looks better than those
      // (a full tile is fine: scenery is asked to fill it)
      const px = fixed.join('').replace(/\./g, '');
      if (px.length >= 12 && new Set(px).size >= 2) out[cur] = fixed;
    }
    cur = null; rows = [];
  };
  for (const line of lines) {
    const t = line.trim();
    const m = t.match(/^@\s*([a-z0-9_]+)/i);
    if (m) { flush(); if (!keys || keys.includes(m[1])) cur = m[1]; continue; }
    if (cur && /^[0-9a-fA-F.]{8,}$/.test(t)) rows.push(t);
  }
  flush();
  return out;
}
export const isSpriteRows = (rows) => Array.isArray(rows) && rows.length === SPRITE_SIZE && rows.every((r) => typeof r === 'string' && r.length === SPRITE_SIZE && [...r].every((ch) => ch === '.' || PALETTE_CHARS.includes(ch)));

// ---- NPC dialogue turn ----
export function normDialogue(raw) {
  raw = raw || {};
  const act = raw.act && typeof raw.act === 'object' ? raw.act : {};
  return {
    say: str(raw.say, 420, '...'),
    attitude: Math.round(num(raw.attitude, -2, 2, 0)),
    act: oneOf(act.type || raw.act, ['give', 'reveal', 'trade', 'hostile', 'join', 'none'], 'none'),
    fact: str(act.fact || raw.fact, 160, ''),
    replies: arr(raw.replies).slice(0, 3).map((r) => str(r, 70, '')).filter(Boolean),
    end: !!raw.end,
  };
}

// ---- improvised action ----
export function normImprov(raw) {
  raw = raw || {};
  const risk = oneOf(raw.risk, ['safe', 'risky', 'desperate'], 'risky');
  const mk = (r, dflt) => {
    const ab = normAbility(r, { name: 'Improvised', shape: dflt });
    return ab;
  };
  return {
    possible: raw.possible !== false,
    why: str(raw.why, 160, ''),
    narration: str(raw.narration, 240, ''),
    failText: str(raw.failText, 200, 'It does not go as planned.'),
    risk,
    success: mk(raw.success, 'bolt'),
    fail: raw.fail ? mk(raw.fail, 'self') : null,
    failHurts: Math.round(num(raw.failHurts, 0, 2, risk === 'desperate' ? 2 : risk === 'risky' ? 1 : 0)),
  };
}
