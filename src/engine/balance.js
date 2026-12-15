// The numbers live here. Claude decides WHAT things are (roles, shapes, effects, flavour);
// this module decides HOW STRONG they are, so generated content can never be a free win
// or an unfair wall. Every knob the difficulty setting touches is in this file.
import { ROLES, EFFECT_KINDS, DIFFICULTIES } from './constants.js';

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------- player ----------
export const xpForLevel = (level) => 18 + 14 * level;           // xp needed to go from level -> level+1
export function playerBase(level) {
  return { maxHp: 38 + 8 * level, atk: 4 + level, def: Math.floor(level / 3) };
}
export const MAX_ABILITIES = 4;
export const MAX_CHARMS = 2;
export const MAX_CONSUMABLES = 6;
export const MAX_SPARK = 3;
export const REGEN_CAP = { story: 1.0, adventure: 0.7, veteran: 0.5, nightmare: 0.35 }; // out-of-combat regen stops here
export const FOV_RADIUS = 9;

// ---------- enemies ----------
export function levelStats(level) {
  return { hp: 7 + 5 * level, atk: 1.7 + 0.9 * level, def: Math.floor((level - 1) / 3) };
}

export function enemyStats(arch, level, diffKey, rank = 'normal') {
  const role = ROLES[arch.role] || ROLES.brute;
  const base = levelStats(level);
  const d = DIFFICULTIES[diffKey] || DIFFICULTIES.adventure;
  let hp = base.hp * role.hp, atk = base.atk * role.atk * d.dmg, def = base.def + role.def;
  if (rank === 'elite') { hp *= 1.6; atk *= 1.12; }
  if (rank === 'boss') { hp *= 3.6 * (0.8 + 0.2 * d.budget); atk *= 1.25; def += 1; }
  if (rank === 'minion') { hp *= 0.5; atk *= 0.7; }
  return { maxHp: Math.max(3, Math.round(hp)), atk: Math.max(1, Math.round(atk * 10) / 10), def: Math.round(def) };
}

export function enemyCost(arch) {
  const role = ROLES[arch.role] || ROLES.brute;
  let c = role.cost;
  for (const ab of arch.abilities || []) c += 0.12 * (ab.cost || 1);
  if (arch.trait) c += 0.15;
  return c;
}
export function enemyXp(arch, level, rank = 'normal') {
  const mult = rank === 'boss' ? 6 : rank === 'elite' ? 2.5 : rank === 'minion' ? 0.3 : 1;
  return Math.max(1, Math.round((enemyCost(arch) * 4 + level * 1.5) * mult));
}
export function enemyGold(arch, level, rank, rng) {
  const mult = rank === 'boss' ? 8 : rank === 'elite' ? 3 : rank === 'minion' ? 0 : 1;
  return Math.round(rng.int(1, 3 + level) * mult);
}

// ---------- abilities ----------
const SHAPE_COST = { self: 0.8, melee: 0.9, bolt: 1.0, line: 1.2, burst: 1.45, nova: 1.3 };
const SHAPE_DMG = { self: 1, melee: 1.15, bolt: 0.95, line: 0.85, burst: 0.7, nova: 0.7 };
const POWER_DMG = [0, 0.8, 1.2, 1.7];
const POWER_HEAL = [0, 0.16, 0.26, 0.4];
const POWER_SHIELD = [0, 0.15, 0.24, 0.34];
const POWER_DUR = [0, 2, 3, 4];

export function abilityCost(ab) {
  let c = 0;
  for (const e of ab.effects) c += (EFFECT_KINDS[e.kind]?.w || 1) * e.power;
  return Math.round(c * (SHAPE_COST[ab.shape] || 1) * 10) / 10;
}

// fills in every engine-owned number on an already-validated ability
export function finalizeAbility(ab) {
  const cost = abilityCost(ab);
  const maxPower = Math.max(...ab.effects.map((e) => e.power));
  ab.cost = cost;
  ab.cooldown = clamp(Math.round(cost * 1.5 + 1), 2, 10);
  ab.range = { self: 0, melee: 1, bolt: 5, line: 4, burst: 5, nova: 0 }[ab.shape];
  ab.radius = ab.shape === 'burst' ? (maxPower >= 3 ? 2 : 1) : ab.shape === 'nova' ? (maxPower >= 2 ? 2 : 1) : 0;
  return ab;
}

// numeric result of one effect for a given user. `boost` is used by consumables and improvised actions.
export function effectNumbers(e, shape, user, boost = 1) {
  const p = clamp(e.power | 0, 1, 3);
  switch (e.kind) {
    case 'damage': return { amount: user.atk * POWER_DMG[p] * (SHAPE_DMG[shape] || 1) * boost };
    case 'drain': return { amount: user.atk * POWER_DMG[p] * 0.8 * (SHAPE_DMG[shape] || 1) * boost };
    case 'heal': return { amount: Math.ceil(user.maxHp * POWER_HEAL[p] * boost) };
    case 'shield': return { amount: Math.ceil(user.maxHp * POWER_SHIELD[p] * boost), turns: 5 };
    case 'status': {
      let turns = POWER_DUR[p];
      if (e.status === 'stun') turns = p >= 3 ? 2 : 1;
      if (e.status === 'haste' || e.status === 'rage') turns += 1;
      return { turns, dot: Math.max(1, Math.round(user.atk * 0.3 * boost)) };
    }
    case 'push': case 'pull': return { dist: p };
    case 'summon': return { count: p >= 3 ? 2 : 1 };
    case 'terrain': return { turns: p + 2, dot: Math.max(1, Math.round(user.atk * 0.35 * boost)) };
    default: return {};
  }
}

// ---------- items ----------
export const RARITY = ['common', 'fine', 'rare'];
export function rollRarity(tier, rng, bonus = 0) {
  const r = rng.next() - bonus;
  if (r < 0.06 + tier * 0.03) return 2;
  if (r < 0.3 + tier * 0.05) return 1;
  return 0;
}
// engine-owned numbers for an item of a given tier and rarity (0..2)
export function itemNumbers(item, tier, rarity) {
  const q = tier + rarity; // quality
  if (item.type === 'weapon') {
    const reachMult = { melee: 1, reach: 0.85, ranged: 0.72 }[item.reach] || 1;
    return { atk: Math.max(1, Math.round((1.5 + q * 1.1) * reachMult)), range: { melee: 1, reach: 2, ranged: 5 }[item.reach] || 1, procChance: item.onHit ? 0.14 + 0.06 * rarity : 0 };
  }
  if (item.type === 'charm') {
    switch (item.passive) {
      case 'vigor': return { maxHp: 6 + 3 * q };
      case 'might': return { atk: 1 + Math.floor(q / 2) };
      case 'guard': return { def: 1 + Math.floor(q / 3) };
      case 'thorns': return { thorns: 1 + Math.floor(q / 2) };
      case 'leech': return { leech: 0.1 + 0.03 * rarity };
      case 'mending': return { mend: Math.max(2, 5 - rarity) }; // heal 1 every N turns, even in combat
      case 'ward': return { ward: 0.5 };
      case 'swift': return { swift: 0.1 + 0.04 * rarity };
      case 'insight': return { insight: 0.2 + 0.1 * rarity };
    }
  }
  return { boost: 1.15 + 0.15 * rarity };
}
export function itemPrice(item, tier, rarity) {
  const base = item.type === 'consumable' ? 8 : item.type === 'weapon' ? 22 : 20;
  return Math.round(base * (1 + 0.45 * (tier - 1)) * (1 + 0.6 * rarity));
}

// ---------- encounters & pacing ----------
// total enemy "cost" the region may spend. pressure is the dynamic-difficulty term (see updatePressure).
export function regionBudget(tier, diffKey, pressure = 1) {
  const d = DIFFICULTIES[diffKey] || DIFFICULTIES.adventure;
  return (3.8 + 2.9 * tier) * d.budget * pressure; // the first region is the gentlest, on purpose
}

// split the budget into groups, cheaper near the start and denser deeper in
export function composeEncounters(archetypes, budget, slots, rng) {
  const groups = [];
  if (!archetypes.length || slots <= 0) return groups;
  const costs = archetypes.map(enemyCost);
  const weights = [];
  for (let i = 0; i < slots; i++) weights.push(0.7 + (0.8 * i) / Math.max(1, slots - 1));
  const wsum = weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < slots; i++) {
    let left = (budget * weights[i]) / wsum;
    const members = [];
    // each group is built around one "theme" archetype plus support, so fights read clearly
    const lead = rng.int(0, archetypes.length - 1);
    let guard = 0;
    while (left > 0.3 && members.length < 6 && guard++ < 20) {
      const k = members.length === 0 || rng.chance(0.55) ? lead : rng.int(0, archetypes.length - 1);
      if (costs[k] > left + 0.35 && members.length > 0) {
        // try the cheapest thing that still fits
        let best = -1;
        for (let j = 0; j < costs.length; j++) if (costs[j] <= left + 0.35 && (best < 0 || costs[j] > costs[best])) best = j;
        if (best < 0) break;
        members.push(best); left -= costs[best];
      } else { members.push(k); left -= costs[k]; }
    }
    if (members.length) groups.push({ members });
  }
  return groups;
}

// Dynamic difficulty, Left-4-Dead style but one-directional by design:
// it eases off a little after a rough region and pushes after an easy one,
// yet never drops below the floor of the chosen difficulty.
export function updatePressure(pressure, diffKey, perf) {
  const d = DIFFICULTIES[diffKey] || DIFFICULTIES.adventure;
  let p = pressure;
  if (perf.deaths > 0) p -= 0.08 * Math.min(2, perf.deaths);
  else if (perf.minHpFrac > 0.55) p += 0.12;
  else if (perf.minHpFrac > 0.3) p += 0.05;
  else if (perf.minHpFrac < 0.12) p -= 0.04;
  if (perf.consumablesLeft >= 4) p += 0.04;
  return clamp(Math.round(p * 100) / 100, d.floor, 1.45);
}

export const healDropChance = (diffKey) => 0.1 * (DIFFICULTIES[diffKey]?.heal || 1);
export const deathToll = (gold) => Math.ceil(gold * 0.4);
