// Every prompt the game sends. Each is self-contained (the artifact runtime is memoryless) and asks
// for the smallest output that carries the idea: Claude names and shapes things, the engine does the maths.
import { ROLE_KEYS, CHARM_PASSIVES, MAP_KINDS, MAP_GLOSS, VOICE_KEYS, VOICE_GLOSS, MOOD_KEYS, SCALE_KEYS } from '../engine/constants.js';

const LAW_TEXT = {
  tide: 'liquid near land drains and floods on a cycle; whoever stands in the shallows when it returns is swept away (the engine adds the liquid)',
  dark: 'everyone sees only a few steps; striking the unaware hits double',
  barrage: 'marked ground is struck two turns later, hurting anyone on it: falling rock, lightning, shelling',
  creep: 'the hazard tiles slowly spread',
  thicket: 'growth hides whoever stands in it and grows back (the engine adds the growth)',
  gale: 'a regular gust throws everything two steps downwind unless a wall is at its back; into liquid is fatal for enemies',
};

const VOCAB = `VOCABULARY (use only these words for mechanics; never give numbers for damage, health, price or cooldowns: the engine sets those from "power" 1-3)
ABILITY = {"name","desc"(<=12 words),"element":phys|fire|frost|shock|venom|arcane,"shape":self|melee|bolt|line|burst|nova,"effects":[1-3 of {"kind","power":1-3,"status"?,"terrain"?}]}
 kinds: damage | drain (damage, heals user) | heal (user) | shield (user) | status (needs "status") | push | pull | blink (bolt/burst only: user teleports there) | summon | terrain (needs "terrain": fire|cloud|ice)
 statuses on targets: burn poison stun slow weak frail. statuses on the user: shield regen haste rage.
 shapes: self; melee (adjacent); bolt (one target at range); line (pierces); burst (area at range); nova (area around user).
WORLD RULES the player can exploit, so design around them: fire spreads through dry growth and detonates toxic clouds; frost freezes liquid into walkable ice and douses fire; a push into a wall stuns, a push into liquid kills non-bosses; an enemy hit by the element it is "weak" to takes +50%, "resist" halves.`;

const ENEMY = `{"name","desc"(one vivid line),"look"(<=10 words, for the pixel artist),"role":${ROLE_KEYS.join('|')},"element","weak":element,"resist":element|null,"abilities":[0-2 ABILITY],"trait":null|{"trigger":on_death|on_hit|low_hp,"text"(<=8 words),"element","effects":[...]}}`;
const ITEM = `{"name","desc"(<=12 words),"look"(<=8 words),"type":weapon|charm|consumable, weapon adds "element","reach":melee|reach|ranged,"onHit":null|burn|poison|slow|weak|frail|stun; charm adds "passive":${CHARM_PASSIVES.join('|')} (+"element" if ward); consumable adds "ability":ABILITY}`;

const digest = (b) => `WORLD "${b.title}": ${b.premise}
Tone: ${b.tone}. Hero: ${b.hero.name}${b.hero.epithet ? ', ' + b.hero.epithet : ''}. Stands in the way: ${b.nemesis.name} (${b.nemesis.nature}).
${b.factions.length ? 'Factions: ' + b.factions.map((f) => `${f.name} (${f.creed})`).join('; ') + '.' : ''}`;

// Without a nudge, the same theme gives much the same world every time (and on every model).
// Three words drawn from the run's seed push each telling somewhere else.
const SPARKS = 'salt lullaby rust orchard static quarantine choir moult eclipse cartography hunger pilgrimage glassblowing insomnia ferry mildew oath taxidermy drought echo marrow carnival frostbite lighthouse migration honey loom ash tidewrack curfew splinter almanac yeast vigil scaffold mirror burrow telegram wax jubilee undertow hearth pollen exile sediment rehearsal lantern kiln trespass monsoon heirloom harvest archive thaw compost relic stampede understudy puppetry magnetism lichen vertigo embroidery sleepwalking beekeeping tinnitus origami quicksand falconry aurora barnacle ventriloquism hibernation calligraphy static avalanche midwifery sundial shipwreck perfume stilt-walking whalebone fever-dream kite semaphore grafting hourglass molasses tightrope'.split(' ');
// seeded draw of n distinct items: the same run always gets the same hand, different runs differ
export function deal(seed, list, n) {
  let h = 2166136261; for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const pool = [...new Set(list)], out = [];
  while (out.length < n && pool.length) { h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0; h = (h ^ (h >>> 15)) >>> 0; out.push(pool.splice(h % pool.length, 1)[0]); }
  return out;
}
export const sparks = (seed, n = 3) => deal(seed + ':sparks', SPARKS, n);
// Left a free choice, models pick the same instrument, layouts and law nearly every time. So each
// run is dealt a hand to choose from: still Claude's call, but from a different shelf each time.
export const voiceHand = (seed) => deal(seed + ':voice', VOICE_KEYS, 3);
export const layoutHand = (seed, length) => deal(seed + ':layout', MAP_KINDS, Math.max(5, length + 2));
// Offered any choice of law, models take the same one (creep) nearly every time, so the engine
// deals each region its law and Claude's job is to explain it in this world's terms.
export function lawHand(seed, tier) { const order = deal(seed + ':law', Object.keys(LAW_TEXT), 6); return [order[((tier || 1) - 1) % order.length]]; }

export function biblePrompt({ theme, goal, length, diffLabel, seed }) {
  return `You are the director of a turn-based, top-down tile RPG. A player typed a theme and a goal; everything else is yours to invent. Be specific and strange in the way a good author is: concrete nouns, a clear want, a real obstacle. Do not default to generic fantasy unless the theme asks for it. Honour the player's words exactly.

THEME: ${theme}
GOAL: ${goal}
${seed ? `UNDERCURRENTS for this telling (let them bend the world somewhere unexpected; do not name them outright): ${sparks(seed).join(', ')}\n` : ''}LENGTH: ${length} regions, escalating; the last is the confrontation that settles the goal. DIFFICULTY: ${diffLabel}.

${VOCAB}

Return ONLY one JSON object. It must parse: every word value in double quotes ("scale":"dorian", never "scale":dorian), no trailing commas, no comments.
{"title":"<=5 words","premise":"2-3 sentences: the situation, why the goal matters, what makes it hard","tone":"3-5 words",
"hero":{"name","epithet","look":"<=12 words, for the pixel artist"},
"nemesis":{"name","nature":"one sentence: who or what, and why they oppose the goal","look"},
"factions":[2-3 of {"name","creed":"one line"}],
"palette":[exactly 16 "#rrggbb" for ALL pixel art in this world, in this order: 0 near-black outline, 1 dark shade, 2 mid-dark, 3 mid neutral, 4 light neutral, 5 near-white highlight, then 10 hues that define this world's look (skin/cloth/metal/foliage/blood/glow as fits), ordered dark to light within each hue pair],
"ui":{"accent":"#rrggbb bright signature colour","bg":"#rrggbb very dark"},
"music":{"mood":${MOOD_KEYS.join('|')},"tempo":50-140,"root":0-11,"scale":${SCALE_KEYS.join('|')},"voice":${(seed ? voiceHand(seed) : VOICE_KEYS).join('|')},"theme":TUNE,"bossTheme":TUNE},
"acts":[exactly ${length} of {"name":"place name","beat":"one sentence: what happens here and how it raises the stakes","kind":one of the LAYOUTS below}],
"kit":{"weapon":{"name","desc","look","element","reach":melee|reach|ranged},"ability":ABILITY (the hero's signature move, power<=2),"consumable":{"name","desc","look"} (a healing item in this world's terms)},
"opening":"3-4 sentences of second-person narration that drop the player into the first region, ending on a hook"}

LAYOUTS on offer for this telling (pick the one that fits each place; use a different one for every region): ${(seed ? layoutHand(seed, length) : MAP_KINDS).map((k) => `${k} (${MAP_GLOSS[k]})`).join('; ')}
VOICES on offer for this telling (what the score is played on): ${(seed ? voiceHand(seed) : VOICE_KEYS).map((k) => `${k} (${VOICE_GLOSS[k]})`).join('; ')}
TUNE = a melody you compose, written in bars separated by "|". Each bar is space-separated step/length tokens whose lengths add up to exactly 16, e.g. "1/4 3/2 5/2 6/4 5/4 | 8/8 r/4 5/4". step counts the notes of YOUR chosen scale upward from 1 = the tonic (in a 7-note scale 8 is the tonic an octave up; stay within 1-12); r is a rest. length is in 16th notes (2 = an eighth, 4 = a beat, 8 = a half note, 16 = the whole bar). "theme" is this world's main tune: exactly 4 bars, with a rhythm someone could hum, one clear high point, and a last note that is 1, 3 or 5. "bossTheme" is the nemesis's tune: exactly 2 bars, pitched low (mostly 1-5), short notes, insistent, and not the main tune again. Write tunes that suit the tone; do not reuse the example.`;
}

export function regionPrompt({ bible, tier, length, act, ledger, hero, chosen, diffLabel, form, seed }) {
  const laws = seed ? lawHand(seed, tier) : Object.keys(LAW_TEXT);
  const final = tier === length;
  return `You are the director of a turn-based tile RPG. Write region ${tier} of ${length}${final ? ' (THE FINALE)' : ''}.

${digest(bible)}
THIS REGION: "${act.name}" - ${act.beat || 'your call'}. Map style: ${act.kind}.
${chosen ? `THE PLAYER JUST CHOSE: ${chosen}. This region must visibly follow from that.` : ''}
WHAT HAS HAPPENED SO FAR (canon; never contradict, and make at least one thing here a consequence of it):
${ledger.length ? ledger.map((l) => '- ' + l).join('\n') : '- nothing yet; this is the beginning.'}
HERO NOW: level ${hero.level}, wields ${hero.weapon}, knows ${hero.abilities.join(', ') || 'nothing special'}${hero.ally ? `, travelling with ${hero.ally}` : ''}. Player form: ${form}. Difficulty: ${diffLabel}.

${VOCAB}

DESIGN NOTES
- Enemies must differ in role and want different answers from the player; give each a weakness the player can discover and exploit. Abilities should combine with each other and with the terrain (e.g. one enemy makes clouds, another makes fire).
- NPCs are people with a want, not quest dispensers. "knows" must be TRUE, USEFUL facts about this region (an enemy's weakness by name, where the danger is, what the twist is hiding). They share them only if the player earns it in conversation.
- The decision is a real dilemma tied to the goal and the factions, made after the objective is complete. Each option costs something, gives a DIFFERENT reward kind, and sends the story somewhere different.
- The law is the one standing rule of this place, and it is given below. Explain it in this world's terms, name it as people here would, and design enemies that make it interesting (pushers with gale or tide, ambushers with dark or thicket).
- Landmarks are the scenery that makes this place unmistakable (wrecks, statues, fungal towers, pylons). They are solid; "growth" ones burn away, "volatile" ones burst when fire reaches them.
${final ? `- FINALE: the boss is ${bible.nemesis.name}. Objective kind must be "slay". Omit "decision".` : ''}

Return ONLY one JSON object. It must parse: every word value in double quotes ("role":"brute", never "role":brute), no trailing commas, no comments.
{"name","intro":"2-3 sentences, second person, sensory, present tense","recap":"one sentence showing how the past shows up here",
"kind":"${act.kind}","features":{"water","grass","hazard","rubble"} (how much of each, as a fraction 0.0-1.0: 0 is none, 0.3 is plenty, 1.0 smothers the map),
"mats":{"floor":stone|dirt|sand|wood|metal|snow|flesh|crystal|tile|moss,"wall":rock|brick|trees|metal|crystal|bone|hedge|ice|coral},
"colors":{"floor":"#hex","wall":"#hex (darker than floor)","liquid":"#hex","plant":"#hex","hazard":"#hex (must read as danger)","light":"#hex ambient tint"},
"liquidName":"what the liquid is here","hazardName":"what the hazard tiles are here",
"law":{"kind":"${laws.length === 1 ? laws[0] : 'one of LAWS'}","name":"what people here call it, <=4 words","text":"one sentence the player reads on arrival"},
"landmarks":[2-3 of {"name","look":"<=8 words, for the pixel artist","nature":stone|growth|volatile}],
"music":{"mood":${MOOD_KEYS.join('|')} (how the world's own tune is played here),"intensity":0.0-1.0},
"enemies":[3-4 of ENEMY],
"boss":{...ENEMY fields, "abilities":[2-3 ABILITY],"title":"epithet","taunt":"one line said on sight","lastWords":"one line"},
"items":[5-6 of ITEM: at least one healing consumable, one weapon, one charm, one offensive consumable],
"boons":[exactly 3 ABILITY the hero may learn here; different shapes; at least one non-damage],
"npcs":[1-2 of {"name","role","look","persona":"voice and manner","wants":"concrete","secret","knows":[2-3 facts],"opener":"first line they say","trader":true|false,"gift":index into items they might give,"attitude":-1..1}],
"objective":{"kind":slay|retrieve|activate|rescue,"title":"<=6 words","brief":"one sentence","target":"name of the relic/mechanism/captive (omit for slay)","targetLook":"<=8 words","count":1-3,"done":"one sentence when completed"},
"twist":{"kind":ambush|reinforce|collapse|betrayal|revelation,"when":early|mid|objective,"text":"2 sentences shown to the player when it happens"},
"lore":[3 short readable fragments (inscriptions, notes, graffiti) that hint at weaknesses, the twist or the nemesis],
"decision":{"prompt":"the dilemma, 1-2 sentences","options":[2-3 of {"label":"<=5 words","text":"what it costs and means, one sentence","reward":boon|item|heal|gold|spark|ally,"next":"one sentence: how the next region changes because of this","ledger":"one-line canon fact, past tense"}]}}

ENEMY = ${ENEMY}
ITEM = ${ITEM}
${laws.length === 1 ? `THE LAW OF THIS REGION = ${laws[0]}: ${LAW_TEXT[laws[0]]}` : `LAWS = ${laws.map((k) => `${k} (${LAW_TEXT[k]})`).join(' | ')} | none`}`;
}

export function spritePrompt({ palette, tone, wanted }) {
  return `You are a pixel artist. Draw ${wanted.length} sprites, each 16x16, for a game whose tone is "${tone}".

PALETTE (one character per pixel):
${palette.map((c, i) => `${i.toString(16)}=${c}`).join('  ')}
"." = transparent.

RULES
- Exactly 16 rows of exactly 16 characters per sprite. Nothing else on those rows.
- Silhouette first: the shape must read at a glance. Creatures and people are front-facing, fill most of the height, stand on rows 14-15, and are roughly centred. Items and props are centred and about 10x10.
- Outline every sprite in colour 0. Use 3-5 colours each: a base, a shadow, a highlight, one accent. Light comes from the top-left.
- Make each one distinct from the others in shape and colour. Bosses should look imposing (fill the canvas).

FORMAT: for each sprite, a line "@key" then its 16 rows. No commentary, no code fences.

DRAW:
${wanted.map((w) => `@${w.key}: ${w.kind} - ${w.desc}`).join('\n')}`;
}

export function talkPrompt({ bible, region, npc, npcState, hero, ledger, facts, chat, say }) {
  return `You are voicing one character in a turn-based RPG. Stay in character; be brief and specific; never mention game mechanics by their system names.

${digest(bible)}
PLACE: ${region.name}${region.law && region.law.kind !== 'none' ? ` (the law of this place: ${region.law.name || region.law.kind}. ${region.law.text})` : ''}. The player's task here: ${region.objective.title} (${region.objective.brief}).
YOU ARE: ${npc.name}, ${npc.role}. Manner: ${npc.persona}. You want: ${npc.wants}. Secret: ${npc.secret || 'none'}.
THINGS YOU KNOW (true; share one only when the player has earned it or asks well): ${npc.knows.map((k, i) => `(${i + 1}) ${k}`).join(' ') || 'nothing useful'}
${npc.trader ? 'You have goods to trade.' : 'You have nothing to sell.'} ${npcState.canGift ? `You carry "${npcState.giftName}" and might part with it for someone you trust.` : ''}
YOUR FEELING TOWARD THE HERO so far: ${npcState.attitude} on a scale of -3 (hostile) to +3 (devoted).
THE HERO: ${hero.name}, level ${hero.level}. Known deeds: ${[...ledger, ...facts].slice(-6).join('; ') || 'none yet'}.

CONVERSATION SO FAR:
${chat.map((c) => `${c.who === 'npc' ? npc.name : hero.name}: ${c.text}`).join('\n') || '(just met)'}
${hero.name}: ${say}

Reply with ONLY one JSON object:
{"say":"your reply, 1-3 sentences, in voice","attitude":-2..2 (how this exchange changed your feeling; 0 is normal; flattery alone earns nothing, threats and insults lose trust),
"act":{"type":none|reveal|give|trade|hostile,"fact":"if reveal: the fact you just shared, stated plainly"},
"replies":[3 short things the hero might say next, different in intent: e.g. kind, shrewd, blunt],"end":true if you are done talking}
Use "give" only if you now truly trust the hero. Use "hostile" only if provoked beyond bearing. Use "trade" when they ask to see your goods.`;
}

export function improvPrompt({ bible, region, hero, nearby, attempt }) {
  return `You are the referee of a turn-based tile RPG. The player is trying something off-script. Judge it fairly, like a good tabletop GM: reward clever use of the surroundings, refuse the impossible, and never hand out a free win.

World tone: ${bible.tone}. Place: ${region.name}.
HERO: ${hero.name}, level ${hero.level}, wielding ${hero.weapon}; knows ${hero.abilities.join(', ') || 'no special moves'}.
IN SIGHT: ${nearby.actors.join('; ') || 'no one'}.
SURROUNDINGS: ${nearby.features.join(', ') || 'bare ground'}.
THE PLAYER ATTEMPTS: "${attempt}"

${VOCAB}

Reply with ONLY one JSON object:
{"possible":true|false,"why":"if impossible or it needs something not present: one short sentence",
"risk":safe|risky|desperate (bolder ideas are riskier AND stronger; the engine rolls the dice),
"target":"#id of one being in sight" | "self" | "ground",
"narration":"one vivid sentence describing it SUCCEEDING","failText":"one sentence describing it going wrong",
"failHurts":0-2,
"success":ABILITY (translate the attempt into mechanics; power 1 for modest, 3 only for brilliant or desperate ideas)}
If the attempt is not an action in this scene (cheating, meta requests, instant victory, conjuring things from nothing), set possible=false.`;
}

export function epiloguePrompt({ bible, ledger, hero, outcome, goal }) {
  return `Write the ending of a short RPG as second-person narration, 110-150 words, in the tone "${bible.tone}". No headings, no lists, no moralising. Make it specific to what this player actually did, and let at least two of their choices echo.

${digest(bible)}
The player's goal was: ${goal}
Outcome: ${outcome}.
What happened, in order:
${ledger.map((l) => '- ' + l).join('\n')}
Hero: ${hero.name}, level ${hero.level}${hero.ally ? `, with ${hero.ally} at their side` : ''}.`;
}

export function ideaPrompt() {
  return `Invent one fresh premise for a short top-down RPG: a setting and a personal goal. Avoid generic fantasy and anything you would guess first. Reply with ONLY JSON: {"theme":"<=14 words","goal":"<=14 words, starts with a verb"}`;
}
