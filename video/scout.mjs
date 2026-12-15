// Plays each trailer world with the test bot (deterministic for a given seed) and lists the turns
// where something worth filming happens, so the studio can start a shot just before them.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { makeGame, playTurn } from './play.mjs';

const dir = new URL('./worlds/', import.meta.url), out = {};
for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
  const world = JSON.parse(readFileSync(new URL(f, dir)));
  let best = null;
  for (const seed of [7, 11, 23, 42, 77, 101, 5, 9, 13, 31, 55, 64, 3, 17, 29, 88, 123, 202, 314, 500]) {
    const g = makeGame(world, seed);
    const turns = []; let res = null, n = 0, bossAt = -1, endAt = -1, bossKill = -1;
    while (!res && n < 1500) {
      const r = playTurn(g); res = r.res; const bucket = r.events;
      const c = (t) => bucket.filter((e) => e.type === t).length;
      const sfx = bucket.filter((e) => e.type === 'sfx').map((e) => e.name);
      const score = c('dmg') * 2 + c('die') * 6 + c('cast') * 3 + c('proj') + c('area') * 2 + c('shake') * 2 + c('spawn') * 3 + (g.falling.length ? 1 : 0);
      if (bossAt < 0 && g.boss && g.boss.awake) bossAt = n;
      const kills = bucket.filter((e) => e.type === 'die' && !e.quiet && e.id !== g.player.id).length; if (bucket.some((e) => e.type === 'die' && e.boss)) bossKill = n;
      turns.push({ n, score, kills, hpf: g.player.hp / g.player.maxHp, hp: g.player.hp, kinds: [...new Set(bucket.map((e) => e.type))].join(','), sfx: sfx.join(',') });
      n++;
    }
    endAt = n;
    // best 30-turn windows
    const W = 30, wins = [];
    for (let i = 0; i + W <= turns.length; i += 5) wins.push({ at: i, score: turns.slice(i, i + W).reduce((a, t) => a + t.score, 0) });
    wins.sort((a, b) => b.score - a.score);
    const top = []; for (const w of wins) { if (top.every((t) => Math.abs(t.at - w.at) >= 40)) top.push(w); if (top.length === 5) break; }
    // densest short windows: where to point the camera for a one-second cut (9 turns) or a tour shot (18)
    const dense = (len, n, gap) => { const ws = []; for (let i = 0; i + len <= turns.length; i++) ws.push({ at: i, score: turns.slice(i, i + len).reduce((a, t) => a + t.score, 0) }); ws.sort((a, b) => b.score - a.score); const o = []; for (const w of ws) { if (o.every((t) => Math.abs(t.at - w.at) >= gap)) o.push(w); if (o.length === n) break; } return o; };
    // windows where the hero is seen winning: kills count most, and the hero must come out of it standing
    const wins2 = (len, n, gap) => { const ws = []; for (let i = 0; i + len + 4 <= turns.length; i++) { const sl = turns.slice(i, i + len), k = sl.reduce((a, t) => a + t.kills, 0), last = sl[len - 1].hpf; if (!k || last < 0.4) continue; const firstKill = sl.findIndex((t) => t.kills); ws.push({ at: i, kills: k, score: k * 40 + sl.reduce((a, t) => a + t.score, 0) + last * 30 - Math.abs(firstKill - len * 0.6) * 3 }); } ws.sort((a, b) => b.score - a.score); const o = []; for (const w of ws) { if (o.every((t) => Math.abs(t.at - w.at) >= gap)) o.push(w); if (o.length === n) break; } return o; };
    const cand = { seed, bossKill, win10: wins2(10, 4, 16), win20: wins2(20, 3, 26), result: res || 'unfinished', turns: endAt, bossAt, top, cut: dense(9, 4, 14), tour: dense(18, 2, 30), firstFight: turns.findIndex((t) => t.score >= 2) };
    const val = (c) => (c.win10[0]?.score || 0) + (c.win10[1]?.score || 0) + (c.win20[0]?.score || 0) + (c.win20[1]?.score || 0) + (c.bossKill > 0 ? 150 : 0);
    if (!best || val(cand) > val(best)) best = cand;
  }
  out[world.id] = best;
  console.log(world.id.padEnd(9), 'seed', best.seed, best.result, 'turns', best.turns, 'boss@', best.bossAt, 'first fight@', best.firstFight, 'bossKill@', best.bossKill, 'win10', best.win10.map((t) => `${t.at}:${t.kills}`).join(' '), 'win20', best.win20.map((t) => `${t.at}:${t.kills}`).join(' '));
}
writeFileSync(new URL('./moments.json', import.meta.url), JSON.stringify(out, null, 1));
