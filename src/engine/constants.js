// Shared vocabulary between the engine, the validator and the director prompts.
// Everything Claude invents must be expressed in these terms; the engine owns the numbers.

export const T = { FLOOR: 0, WALL: 1, WATER: 2, GRASS: 3, HAZARD: 4, ICE: 5, EXIT: 6, RUBBLE: 7 };

export const MAP_KINDS = ['caves', 'ruins', 'wilds', 'fortress', 'islands', 'village', 'canyon', 'labyrinth', 'dunes', 'rings'];
// one-line gloss of each layout, shown to the director so it can pick the one that fits the place
export const MAP_GLOSS = {
  caves: 'organic caverns', ruins: 'broken rooms and corridors', wilds: 'open country with a river', fortress: 'symmetric halls and chambers',
  islands: 'land scattered in liquid, joined by narrow bridges', village: 'houses around a plaza', canyon: 'winding gorges that swell into basins',
  labyrinth: 'a maze of passages and chambers', dunes: 'open ground crossed by long ridges', rings: 'concentric walls around a heart',
};

// The law of a region: one standing rule of the place that changes how it is played.
// Claude picks the kind and names it in the world's own terms; the engine runs it.
export const LAWS = {
  none:    { rule: '' },
  tide:    { rule: 'The shallows drain and flood on a cycle. Drained shallows can be walked; anything standing there when the flood returns is swept away.' },
  dark:    { rule: 'You see only a few steps, and so does everything else. A blow against something that has not noticed you strikes twice as hard.' },
  barrage: { rule: 'Marked ground is struck two turns later. It hurts whoever stands there, friend or foe.' },
  creep:   { rule: 'The danger underfoot spreads the longer you stay.' },
  thicket: { rule: 'Growth hides whatever stands in it, you included, and grows back. A blow against something that has not noticed you strikes twice as hard.' },
  gale:    { rule: 'On a cycle, a gust throws everything in the open two steps downwind and cuts sight short. Stand with a wall at your back to hold.' },
};
export const LAW_KEYS = Object.keys(LAWS);
export const LANDMARK_NATURES = ['stone', 'growth', 'volatile'];

export const ELEMENTS = ['phys', 'fire', 'frost', 'shock', 'venom', 'arcane'];

// duration-based conditions. `bad` ones can be cleansed and count as debuffs.
export const STATUSES = {
  burn:   { bad: true,  label: 'Burning' },   // damage each turn, removed by water
  poison: { bad: true,  label: 'Poisoned' },  // damage each turn, ignores defense
  stun:   { bad: true,  label: 'Stunned' },   // lose turns (grants brief immunity after)
  slow:   { bad: true,  label: 'Slowed' },    // acts every other turn
  weak:   { bad: true,  label: 'Weakened' },  // deals less damage
  frail:  { bad: true,  label: 'Exposed' },   // takes more damage
  shield: { bad: false, label: 'Shielded' },  // absorbs damage (stores amount)
  regen:  { bad: false, label: 'Mending' },   // heals each turn
  haste:  { bad: false, label: 'Hastened' },  // extra action each turn
  rage:   { bad: false, label: 'Enraged' },   // deals more damage
};
export const STATUS_KEYS = Object.keys(STATUSES);

// how an ability reaches its targets
export const SHAPES = ['self', 'melee', 'bolt', 'line', 'burst', 'nova'];

// what an ability does. each entry: weight used by the pricing model.
export const EFFECT_KINDS = {
  damage:  { w: 1.0 },
  drain:   { w: 1.4 },  // damage + heal user for half
  heal:    { w: 1.0 },
  shield:  { w: 0.8 },
  status:  { w: 0.8 },  // needs `status`
  push:    { w: 0.5 },
  pull:    { w: 0.5 },
  blink:   { w: 0.6 },  // user teleports to the target tile
  summon:  { w: 2.8 },
  terrain: { w: 0.7 },  // needs `terrain`: fire | cloud | ice
};
export const EFFECT_KEYS = Object.keys(EFFECT_KINDS);
export const TERRAIN_FX = ['fire', 'cloud', 'ice'];

// enemy roles: stat multipliers + default behaviour. cost feeds the encounter budget.
export const ROLES = {
  brute:      { hp: 1.3, atk: 1.25, def: 0,  ai: 'chase',  range: 1, cost: 1.3 },
  tank:       { hp: 1.8, atk: 0.8,  def: 2,  ai: 'chase',  range: 1, cost: 1.4 },
  skirmisher: { hp: 0.8, atk: 1.0,  def: 0,  ai: 'flank',  range: 1, cost: 1.0, haste: true },
  archer:     { hp: 0.7, atk: 0.95, def: 0,  ai: 'kite',   range: 5, cost: 1.2 },
  caster:     { hp: 0.7, atk: 0.9,  def: 0,  ai: 'kite',   range: 4, cost: 1.3 },
  swarm:      { hp: 0.4, atk: 0.6,  def: 0,  ai: 'chase',  range: 1, cost: 0.45 },
  lurker:     { hp: 0.9, atk: 1.5,  def: 0,  ai: 'ambush', range: 1, cost: 1.2 },
};
export const ROLE_KEYS = Object.keys(ROLES);

export const TRAIT_TRIGGERS = ['on_death', 'on_hit', 'low_hp', 'aura'];

export const OBJECTIVES = ['slay', 'retrieve', 'activate', 'rescue'];
export const TWISTS = ['ambush', 'reinforce', 'collapse', 'betrayal', 'revelation'];
export const REWARDS = ['boon', 'item', 'heal', 'gold', 'spark', 'ally'];
export const ITEM_TYPES = ['weapon', 'charm', 'consumable'];
export const CHARM_PASSIVES = ['vigor', 'might', 'guard', 'thorns', 'leech', 'mending', 'ward', 'swift', 'insight'];
export const WEAPON_REACH = ['melee', 'reach', 'ranged'];

export const DIFFICULTIES = {
  story:     { label: 'Story',     budget: 0.8,  dmg: 0.85, floor: 0.85, heal: 1.3, onDeath: 'retry',   desc: 'Forgiving. Falling costs little.' },
  adventure: { label: 'Adventure', budget: 1.0,  dmg: 1.0,  floor: 0.95, heal: 1.0, onDeath: 'toll',    desc: 'A fair fight. Falling costs gold and momentum.' },
  veteran:   { label: 'Veteran',   budget: 1.25, dmg: 1.12, floor: 1.05, heal: 0.8, onDeath: 'toll',    desc: 'Enemies in numbers. Healing is scarce.' },
  nightmare: { label: 'Nightmare', budget: 1.5,  dmg: 1.25, floor: 1.15, heal: 0.6, onDeath: 'permadeath', desc: 'One life. The world does not wait.' },
};

export const MOOD_KEYS = ['calm', 'eerie', 'tense', 'heroic', 'melancholy', 'mystic', 'grim', 'whimsical'];
export const SCALE_KEYS = ['minor', 'major', 'dorian', 'phrygian', 'lydian', 'pentatonic', 'harmonic_minor', 'whole_tone'];
// instrument sets the director can score a world for (played by src/audio.js)
export const VOICE_GLOSS = { chip: 'retro game console', bells: 'bells and chimes', strings: 'bowed strings', flute: 'breathy flute', pluck: 'harp or lute', organ: 'pipe organ', drone: 'low ominous reeds' };
export const VOICE_KEYS = Object.keys(VOICE_GLOSS);

export const SPRITE_SIZE = 16;
export const PALETTE_CHARS = '0123456789abcdef';
