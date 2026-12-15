// One bot turn plus the bookkeeping the real UI would do (modals), returning what happened.
// Shared by the scout (node) and the studio (browser) so both see the same game, turn for turn.
import { Game, newHero } from '../src/engine/game.js';
import { botTurn } from '../tests/bot.js';

export function makeGame(world, seed = 7, diffKey = 'story') {
  return new Game({ pack: world.pack, tier: 1, final: false, diffKey, seed, hero: newHero(world.bible) });
}
export function playTurn(g) {
  let res = g.over || botTurn(g);
  const events = g.drain();
  for (const e of events) {
    if (e.type !== 'modal') continue;
    if (e.kind === 'decision') g.decide(0);
    if (e.kind === 'boon') { const b = g.pack.boons[0]; if (!g.learnBoon(b)) g.learnBoon(b, 0); if (e.prop) e.prop.used = true; }
    if (e.kind === 'exit') res = 'exit';
  }
  return { res: res || g.over || null, events };
}
