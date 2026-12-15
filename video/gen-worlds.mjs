// Generates the worlds the trailer is cut from, with the same director the game uses.
// Spends real tokens:  node video/gen-worlds.mjs
import { writeFileSync } from 'node:fs';
import { Director, spriteWants } from '../src/director/director.js';
import { complete } from '../server/claude-cli.mjs';
import { newHero } from '../src/engine/game.js';

const PREMISES = [
  ['glass', 'a desert of singing glass dunes under two suns', 'return the stolen star-clock to the sky'],
  ['bells', 'an archipelago of drowned bell towers', 'ferry the last flame to the lighthouse'],
  ['carnival', 'a haunted clockwork carnival frozen at midnight', 'win back my shadow from the ringmaster'],
  ['orbit', 'an orbital greenhouse gone feral after the crew left', 'restart the last seed vault before the orbit decays'],
  ['moths', 'a night market run by moths on the back of a sleeping giant', 'buy back the name I sold'],
  ['fungus', 'a cathedral grown from one enormous mushroom', 'cure the bishop before the spores bloom'],
].filter((p) => !process.argv[2] || process.argv.slice(2).includes(p[0]));

const SEEDS = JSON.parse(process.env.SEEDS || '{}'); // id -> run seed, to pick which law and instruments a world is dealt
await Promise.all(PREMISES.map(async ([id, theme, goal]) => {
  const d = new Director({ name: 'cli', complete });
  const calls = []; d.onCall((c) => calls.push({ kind: c.kind, ms: c.ms, tin: c.tin, tout: c.tout, ok: c.ok }));
  const ctx = { theme, goal, length: 3, diffKey: 'adventure', seed: SEEDS[id] || 'trailer-' + id };
  const { bible, source } = await d.world(ctx);
  const hero = newHero(bible);
  const run = { bible, length: 3, diffKey: 'adventure', seed: ctx.seed, ledger: [], heroSummary: { level: 1, weapon: hero.weapon.name, abilities: hero.abilities.map((a) => a.name), ally: null } };
  const { pack, source: s2 } = await d.region(run, 1);
  const sprites = await d.sprites(bible, spriteWants(bible, pack, 'r1', true));
  writeFileSync(new URL(`./worlds/${id}.json`, import.meta.url), JSON.stringify({ id, theme, goal, seed: ctx.seed, bible, pack, sprites, calls }));
  console.log(id, source, s2, `"${bible.title}"`, pack.name, '| layout', pack.kind, '| law', pack.law.kind, pack.law.name, '| voice', bible.music.voice, bible.music.mood, '| sprites', Object.keys(sprites).length, '| boss', pack.boss.name);
}));
