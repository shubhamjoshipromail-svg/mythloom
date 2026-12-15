// Offline safety net. If Claude is unreachable or returns something unusable twice, the game
// still has to continue, so this builds a plain region from dice. It is deliberately generic
// (no authored story) and the UI labels worlds built this way as "unscripted".
import { MAP_KINDS, ROLE_KEYS, ELEMENTS, CHARM_PASSIVES, OBJECTIVES, TWISTS, REWARDS, LAW_KEYS, VOICE_KEYS } from '../engine/constants.js';

const LAW_WORD = { none: '', tide: 'The Tide', dark: 'The Dark', barrage: 'The Fall', creep: 'The Spread', thicket: 'The Overgrowth', gale: 'The Wind' };
const MARKS = [['Standing Stone', 'stone'], ['Dead Tree', 'growth'], ['Fuming Cask', 'volatile'], ['Broken Pillar', 'stone'], ['Thorn Bush', 'growth']];
import { DEFAULT_PALETTE } from './schema.js';

const SYL = ['ka', 'ro', 'vel', 'mor', 'ith', 'an', 'dra', 'sul', 'nek', 'ora', 'tam', 'ely', 'gor', 'ush', 'bre', 'lin', 'zha', 'om', 'ren', 'vy'];
const word = (rng, n = 2) => { let s = ''; for (let i = 0; i < n; i++) s += rng.pick(SYL); return s[0].toUpperCase() + s.slice(1); };
const ROLE_NOUN = { brute: 'Mauler', tank: 'Bulwark', skirmisher: 'Stalker', archer: 'Slinger', caster: 'Hexer', swarm: 'Mite', lurker: 'Lurker' };
const SHAPES_OFF = ['bolt', 'line', 'burst', 'nova', 'melee'];

function ability(rng, element, name) {
  const shape = rng.pick(SHAPES_OFF);
  const effects = [{ kind: 'damage', power: rng.int(1, 2) }];
  const extra = rng.pick([null, { kind: 'status', status: rng.pick(['burn', 'poison', 'slow', 'weak', 'frail']), power: 1 }, { kind: 'push', power: 1 }, { kind: 'terrain', terrain: rng.pick(['fire', 'cloud', 'ice']), power: 1 }]);
  if (extra) effects.push(extra);
  return { name: name || `${word(rng)} ${rng.pick(['Lash', 'Burst', 'Lance', 'Wave', 'Snap'])}`, desc: '', element, shape, effects };
}

export function fallbackBible(ctx, rng) {
  const acts = [];
  for (let i = 0; i < ctx.length; i++) acts.push({ name: `${word(rng)} ${rng.pick(['Reach', 'Hollow', 'Span', 'Deep', 'March'])}`, beat: '', kind: rng.pick(MAP_KINDS) });
  return {
    title: `The ${word(rng, 3)} Road`, premise: `${ctx.theme}. ${ctx.goal}.`, tone: 'unscripted',
    hero: { name: word(rng), epithet: 'the Wanderer', look: 'a cloaked traveler' },
    nemesis: { name: `${word(rng, 3)} the ${rng.pick(['Hollow', 'Unbowed', 'Last', 'Pale'])}`, nature: '' },
    factions: [], palette: DEFAULT_PALETTE, music: { mood: rng.pick(['mystic', 'eerie', 'heroic']), tempo: 80, root: rng.int(0, 11), scale: 'dorian', voice: rng.fork('voice').pick(VOICE_KEYS) },
    acts,
    kit: { weapon: { name: 'Traveler\'s Blade', reach: 'melee', element: 'phys' }, ability: { name: 'Focused Blow', shape: 'melee', element: 'phys', effects: [{ kind: 'damage', power: 2 }] }, consumable: { name: 'Road Tonic', ability: { shape: 'self', effects: [{ kind: 'heal', power: 2 }] } } },
    opening: '',
  };
}

export function fallbackRegion(ctx, rng) {
  const roles = rng.shuffle(ROLE_KEYS).slice(0, 3);
  if (!roles.includes('brute') && !roles.includes('tank')) roles[0] = 'brute';
  const enemies = roles.map((role) => {
    const element = rng.pick(ELEMENTS);
    return { name: `${word(rng)} ${ROLE_NOUN[role]}`, role, element, weak: rng.pick(ELEMENTS.filter((e) => e !== element)), abilities: rng.chance(0.6) ? [ability(rng, element)] : [] };
  });
  const bel = rng.pick(ELEMENTS);
  const items = [
    { type: 'consumable', name: 'Mending Draught', ability: { shape: 'self', effects: [{ kind: 'heal', power: 2 }] } },
    { type: 'consumable', name: `${word(rng)} Flask`, ability: { ...ability(rng, rng.pick(ELEMENTS)), shape: 'burst' } },
    { type: 'weapon', name: `${word(rng)} ${rng.pick(['Blade', 'Spear', 'Bow', 'Maul'])}`, reach: rng.pick(['melee', 'reach', 'ranged']), element: rng.pick(ELEMENTS), onHit: rng.pick([null, 'burn', 'poison', 'slow', 'frail']) },
    { type: 'charm', name: `${word(rng)} Token`, passive: rng.pick(CHARM_PASSIVES), element: rng.pick(ELEMENTS) },
    { type: 'charm', name: `${word(rng)} Band`, passive: rng.pick(CHARM_PASSIVES), element: rng.pick(ELEMENTS) },
  ];
  const rewards = rng.shuffle(REWARDS).slice(0, 2);
  return {
    name: ctx.actName || `${word(rng)} Reach`, intro: '', kind: ctx.kind || rng.pick(MAP_KINDS),
    features: { water: rng.float(0, 0.5), grass: rng.float(0, 0.6), hazard: rng.float(0, 0.3), rubble: rng.float(0, 0.4) },
    enemies,
    boss: { name: ctx.final && ctx.nemesisName ? ctx.nemesisName : `${word(rng, 3)}`, role: rng.pick(['brute', 'tank', 'caster']), element: bel, abilities: [ability(rng, bel), { name: 'Rally', shape: 'self', element: bel, effects: [{ kind: 'summon', power: 1 }] }] },
    items,
    boons: [ability(rng, rng.pick(ELEMENTS)), { name: 'Second Wind', shape: 'self', effects: [{ kind: 'heal', power: 2 }] }, { name: 'Iron Skin', shape: 'self', effects: [{ kind: 'shield', power: 2 }] }],
    npcs: [],
    objective: { kind: ctx.final ? 'slay' : rng.pick(OBJECTIVES), title: 'Press on', count: rng.int(2, 3) },
    twist: { kind: rng.pick(TWISTS.filter((t) => t !== 'betrayal')), when: rng.pick(['early', 'mid', 'objective']), text: 'The ground itself seems to turn against you.' },
    lore: [],
    decision: { prompt: 'The way ahead forks.', options: rewards.map((r, i) => ({ label: i ? 'The low road' : 'The high road', reward: r })) },
    ...extras(ctx, rng),
  };
}

// law and landmarks come from their own dice so adding them changed nothing else about a seed
function extras(ctx, rng) {
  const r = rng.fork('extras'), kind = ctx.law || r.pick(LAW_KEYS);
  return { law: { kind, name: LAW_WORD[kind], text: '' }, landmarks: r.shuffle(MARKS).slice(0, 2).map(([name, nature]) => ({ name, nature, look: name.toLowerCase() })) };
}
