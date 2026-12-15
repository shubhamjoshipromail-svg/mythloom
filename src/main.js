// The game shell: owns the run (a sequence of regions), talks to the director, feeds the
// engine, and drives the UI. The engine and director know nothing about each other.
import { DIFFICULTIES, STATUSES, T, LAWS, MOOD_KEYS } from './engine/constants.js';
import { Game, newHero, heroStats } from './engine/game.js';
import { findPath } from './engine/path.js';
import { isWalkableTile } from './engine/mapgen.js';
import * as B from './engine/balance.js';
import { Director, spriteWants } from './director/director.js';
import { watchTransport } from './director/transport.js';
import { Art, ELEMENT_COLOR } from './render/art.js';
import { Renderer } from './render/renderer.js';
import { audio } from './audio.js';
import { $, el, openModal, closeModal, modalOpen, escapeModal, screen, screenOpen, banner, addLog, tip, hoverTip, abilityTip, itemTip, itemLine, effectText, rewardLabel } from './ui/ui.js';

const SAVE_KEY = 'mythloom.save.v1';
const app = { director: new Director(null), transport: undefined, art: new Art(), renderer: null, run: null, game: null, targeting: null, auto: null, modalQueue: [], pending: {}, busy: false };
const clone = (o) => JSON.parse(JSON.stringify(o));
const store = { get() { try { return JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); } catch { return null; } }, set(v) { try { localStorage.setItem(SAVE_KEY, JSON.stringify(v)); } catch { /* storage may be unavailable */ } }, clear() { try { localStorage.removeItem(SAVE_KEY); } catch { /* ignore */ } } };

// ---------------------------------------------------------------- boot
async function boot() {
  app.renderer = new Renderer($('view'), app.art);
  window.addEventListener('resize', () => app.renderer.resize());
  bindInput();
  titleScreen();
  let last = performance.now(), n = 0;
  const loop = (now) => { const dt = Math.min(0.05, (now - last) / 1000); last = now; if (app.game && !screenOpen()) { app.renderer.frame(dt); if (++n % 12 === 0) app.renderer.minimap($('minimap')); } requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  app.director.onCall((rec) => { const u = app.run && !app.run.ended && (app.run.usage ||= { calls: 0, tin: 0, tout: 0 }); if (u) { u.calls++; u.tin += rec.tin; u.tout += rec.tout; } if (app.onUsage) app.onUsage(); });
  watchTransport((t) => { app.transport = t; app.director.setTransport(t); if (app.onTransport) app.onTransport(); if (app.game) { ensureSprites(app.run.tier); drawBar(); } });
}

function save() { const r = app.run; if (!r || r.ended || r.finished) return; store.set({ ...r, hero: r.entry || r.hero }); }
function theme(bible) { const s = document.documentElement.style; s.setProperty('--accent', bible.ui.accent); app.art.setPalette(bible.palette); }

// ---------------------------------------------------------------- title
function titleScreen() {
  const saved = store.get();
  let diffKey = 'adventure', length = 3;
  const themeIn = el('textarea', { rows: 2, maxlength: 160, placeholder: 'A place, a mood, a genre. Anything.', autofocus: true });
  const goalIn = el('textarea', { rows: 2, maxlength: 160, placeholder: 'What are you there to do?' });
  const diffRow = el('div', { class: 'choices' }), lenRow = el('div', { class: 'choices' });
  const drawChoices = () => {
    diffRow.replaceChildren(...Object.entries(DIFFICULTIES).map(([k, d]) => el('button', { class: 'choice' + (k === diffKey ? ' on' : ''), onclick: () => { diffKey = k; drawChoices(); } }, d.label, el('small', { text: d.desc }))));
    lenRow.replaceChildren(...[[3, 'Short', 'Three regions, about half an hour'], [4, 'Standard', 'Four regions'], [5, 'Long', 'Five regions, a full evening']].map(([n, name, d]) => el('button', { class: 'choice' + (n === length ? ' on' : ''), onclick: () => { length = n; drawChoices(); } }, name, el('small', { text: d }))));
  };
  drawChoices();
  const status = el('div', { class: 'status' }, el('span', { class: 'dot off' }), 'Looking for Claude…');
  const begin = el('button', { class: 'primary', text: 'Begin', disabled: true, onclick: () => { audio.init(); startRun({ theme: themeIn.value.trim() || 'somewhere strange', goal: goalIn.value.trim() || 'find a way home', diffKey, length }); } });
  const surprise = el('button', { text: 'Surprise me', disabled: true, onclick: async () => { surprise.disabled = true; surprise.textContent = 'Thinking…'; try { const i = await app.director.idea(); themeIn.value = i.theme; goalIn.value = i.goal; } catch { /* leave fields as they are */ } surprise.textContent = 'Surprise me'; surprise.disabled = false; } });
  const cont = saved && saved.bible ? el('button', { disabled: true, text: `Continue: ${saved.bible.title} (region ${saved.tier} of ${saved.length})`, onclick: () => { audio.init(); resumeRun(saved); } }) : null;
  app.onTransport = () => {
    begin.disabled = false;
    if (cont) cont.disabled = false;
    if (app.transport) { status.replaceChildren(el('span', { class: 'dot' }), app.transport.label + '. Each world is written as you play; nothing here is pre-authored.'); surprise.disabled = false; }
    else status.replaceChildren(el('span', { class: 'dot off' }), 'Claude is not reachable from this page, so worlds will be unscripted: built from dice, without story or dialogue.');
  };
  if (app.transport !== undefined) app.onTransport();
  screen(el('div', { class: 'wrap' },
    el('h1', { class: 'logo', text: 'Mythloom' }),
    el('p', { class: 'tag', text: 'Name a world and a reason to be in it. The rest is written while you play.' }),
    el('label', { text: 'Theme' }), themeIn, el('label', { text: 'Your goal' }), goalIn,
    el('label', { text: 'Difficulty' }), diffRow, el('label', { text: 'Length' }), lenRow,
    el('div', { class: 'actions' }, begin, surprise, cont, document.createElement('claude-share')), status));
  $('hud').hidden = true;
}

// ---------------------------------------------------------------- run lifecycle
function runView() { const r = app.run, h = r.hero; return { bible: r.bible, length: r.length, diffKey: r.diffKey, seed: r.seed, ledger: r.ledger, lastPerf: r.lastPerf, heroSummary: { level: h.level, weapon: h.weapon?.name || 'bare hands', abilities: h.abilities.map((a) => a.name), ally: h.ally?.name || null } }; }
function addSprites(map) { if (!app.run || !map) return; Object.assign(app.run.sprites, map); app.art.addRows(map); if (app.game) drawBar(); save(); }

// Ask Claude to draw whatever this region still lacks (first visit, a failed batch, or a resumed save).
const drawing = new Set();
function ensureSprites(tier) {
  const r = app.run, pack = tier ? r.packs[tier] : null; if ((tier && !pack) || !app.director.live) return;
  // tier 0: just the hero and starting kit, so they are ready before the first region is
  const all = tier ? spriteWants(r.bible, pack, 'r' + tier, true) : spriteWants(r.bible, { enemies: [], boss: {}, npcs: [], items: [], objective: { kind: 'slay' } }, 'x', true).filter((w) => !w.key.startsWith('x'));
  const want = all.filter((w) => !app.art.has(w.key) && !drawing.has(r.seed + w.key));
  if (!want.length) return;
  for (const w of want) drawing.add(r.seed + w.key);
  app.director.sprites(r.bible, want, (m) => { if (app.run === r) addSprites(m); }).finally(() => { for (const w of want) drawing.delete(r.seed + w.key); });
}

function ensureRegion(tier, chosen = '') {
  const r = app.run;
  if (r.packs[tier]) return Promise.resolve();
  if (!app.pending[tier]) app.pending[tier] = (async () => {
    const res = await app.director.region(runView(), tier, chosen);
    if (app.run !== r) return;
    r.packs[tier] = res.pack; r.sources[tier] = res.source; save();
    ensureSprites(tier);
  })();
  return app.pending[tier];
}

async function startRun({ theme: th, goal, diffKey, length }) {
  const run = app.run = { v: 1, seed: Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36), theme: th, goal, diffKey, length, tier: 1, ledger: [], notes: [], pressure: 1, packs: {}, sprites: {}, sources: {}, retries: 0, stats: { turns: 0, kills: 0, deaths: 0, started: Date.now() }, lastPerf: null };
  app.pending = {}; app.game = null; store.clear();
  const steps = el('ul', { class: 'steps' }), body = el('div', { class: 'prose' }), go = el('div', { class: 'actions' });
  const step = (text) => { for (const li of steps.children) if (li.className === 'now') li.className = 'done'; const li = el('li', { class: 'now', text }); steps.append(li); return li; };
  screen(el('div', { class: 'wrap' }, el('h2', { class: 'accent', text: 'Weaving a world' }), el('p', { class: 'dim', text: `“${th}” · “${goal}”` }), el('div', { class: 'loom' }, el('i'), el('i'), el('i'), el('i')), steps, body, go));
  step(app.director.live ? 'Claude is imagining the world…' : 'Rolling an unscripted world…');
  const w = await app.director.world({ theme: th, goal, length, diffKey, seed: run.seed });
  if (app.run !== run) return;
  run.bible = w.bible; run.source = w.source; run.hero = newHero(w.bible); theme(w.bible);
  if (w.source === 'fallback' && app.transport) { steps.lastChild.className = 'fail'; steps.append(el('li', { class: 'fail', text: app.director.denied ? 'Claude was not given permission on this page, so this world is unscripted: built from dice, without story or dialogue.' : 'Claude could not be reached just now, so this world is unscripted.' })); }
  ensureSprites(0);
  body.append(el('h2', { text: w.bible.title }), el('p', { text: w.bible.premise }), w.bible.opening ? el('p', { class: 'dim', text: w.bible.opening }) : null);
  step(`Building the first region: ${w.bible.acts[0].name}…`);
  await ensureRegion(1);
  if (app.run !== run) return;
  step('Ready.').className = 'done';
  document.querySelector('.loom')?.remove();
  go.append(el('button', { class: 'primary', text: `Step into ${run.packs[1].name}`, autofocus: true, onclick: () => enterRegion(1) }));
  go.firstChild.focus();
}

function resumeRun(saved) {
  const run = app.run = saved; app.pending = {}; run.hero = clone(saved.hero); run.entry = null;
  theme(run.bible); app.art.addRows(run.sprites || {});
  if (!run.packs[run.tier]) { screen(el('div', { class: 'wrap' }, el('h2', { class: 'accent', text: run.bible.title }), el('div', { class: 'loom' }, el('i'), el('i'), el('i'), el('i')), el('p', { class: 'dim', text: 'Picking up the thread…' }))); ensureRegion(run.tier, run.chosen || '').then(() => enterRegion(run.tier)); }
  else enterRegion(run.tier);
}

function enterRegion(tier) {
  const run = app.run, pack = run.packs[tier];
  run.tier = tier; run.entry = clone(run.hero); save();
  ensureSprites(tier);
  const game = app.game = new Game({ pack, tier, final: tier === run.length, diffKey: run.diffKey, pressure: run.pressure, seed: `${run.seed}:${tier}:${run.retries}`, hero: run.hero, prefix: 'r' + tier });
  app.art.buildTiles(pack, run.seed + tier); app.renderer.setGame(game); app.renderer.resize();
  app.targeting = null; app.auto = null; app.modalQueue = [];
  app.bossOn = false; regionMusic();
  screen(null); closeModal(); $('hud').hidden = false; $('log').replaceChildren();
  banner(pack.name, pack.intro);
  if (pack.recap) addLog(pack.recap, 'story');
  addLog(`${pack.objective.title}: ${pack.objective.brief}`, 'story');
  if (game.law !== 'none') { addLog(`${pack.law.name || 'The law of this place'}${pack.law.text ? ': ' + pack.law.text : ''}`, 'story'); addLog(LAWS[game.law].rule); }
  if (run.sources[tier] === 'fallback') addLog('Claude could not be reached for this region, so it is unscripted.', 'bad');
  pump();
}

// The world's own score: its instruments and main tune in the region's mood. While the region's boss
// is up and aware of you, its tune takes over, faster and insistent.
function regionMusic() {
  const run = app.run, game = app.game, pack = game.pack, m = run.bible.music;
  const base = { ...m, seed: run.seed, mood: MOOD_KEYS.includes(pack.music.mood) ? pack.music.mood : m.mood, intensity: pack.music.intensity };
  audio.setMusic(app.bossOn ? { ...base, mood: ['calm', 'whimsical', 'melancholy', 'mystic'].includes(base.mood) ? 'tense' : base.mood, tempo: Math.min(140, Math.round(m.tempo * 1.15) + 6), theme: m.bossTheme || m.theme, insistent: true, intensity: 0.9 } : base);
}

function leaveRegion() {
  const run = app.run, game = app.game, pack = game.pack, tier = run.tier;
  run.ledger.push(`${pack.name}: ${game.facts.join('; ') || 'passed through'}`.slice(0, 360)); if (run.ledger.length > 10) run.ledger.splice(0, run.ledger.length - 10);
  run.lastPerf = { ...game.perf, consumablesLeft: run.hero.consumables.reduce((a, c) => a + c.qty, 0) };
  run.pressure = B.updatePressure(run.pressure, run.diffKey, run.lastPerf);
  run.hero.hp = game.player.hp; run.stats.turns += game.turn; run.stats.kills += game.perf.kills; run.retries = 0;
  app.game = null; $('hud').hidden = true; audio.setIntensity(0.2);
  const next = tier + 1, act = run.bible.acts[next - 1];
  const go = el('div', { class: 'actions' }, el('div', { class: 'loom' }, el('i'), el('i'), el('i'), el('i')));
  screen(el('div', { class: 'wrap' }, el('h2', { class: 'accent', text: `Onward to ${act.name}` }), el('div', { class: 'prose' }, el('p', { text: pack.objective.done || '' }), run.chosenText ? el('p', { class: 'dim', text: run.chosenText }) : null), go, el('p', { class: 'status', text: app.director.live ? 'Claude is writing what your choice set in motion.' : 'Rolling the next region.' })));
  ensureRegion(next, run.chosen || '').then(() => { if (app.run !== run) return; go.replaceChildren(el('button', { class: 'primary', text: `Enter ${run.packs[next].name}`, onclick: () => enterRegion(next) })); go.firstChild.focus(); });
}

function onDeath() {
  const run = app.run, game = app.game, mode = game.diff.onDeath;
  run.stats.deaths++; audio.sfx('defeat');
  if (mode === 'permadeath') { run.ledger.push(`Fell in ${game.pack.name}, and did not rise.`); return ending('fell'); }
  const toll = mode === 'toll' ? B.deathToll(run.entry.gold) : 0;
  openModal(el('div', {}, el('h3', { text: 'You fall' }), el('p', { text: toll ? `You wake where you entered ${game.pack.name}, ${toll} gold lighter, and the place has rearranged itself against you.` : `You wake where you entered ${game.pack.name}. It is not as you left it.` }),
    el('div', { class: 'actions' }, el('button', { class: 'primary', text: 'Rise', autofocus: true, onclick: () => {
      run.hero = clone(run.entry); run.hero.gold -= toll; run.retries++; run.lastPerf = { deaths: 1, minHpFrac: 0, consumablesLeft: 0 };
      run.pressure = B.updatePressure(run.pressure, run.diffKey, run.lastPerf);
      if (!run.ledger.some((l) => l.startsWith('Fell once in ' + game.pack.name))) run.ledger.push(`Fell once in ${game.pack.name} and had to try again.`);
      enterRegion(run.tier);
    } }))));
}

async function ending(outcome) {
  const run = app.run, game = app.game; run.ended = run.finished = true; store.clear();
  if (game) { run.stats.turns += game.turn; run.stats.kills += game.perf.kills; if (outcome === 'won') run.ledger.push(`${game.pack.name}: ${game.facts.join('; ')}`.slice(0, 360)); }
  app.game = null; $('hud').hidden = true; closeModal(); audio.sfx(outcome === 'won' ? 'victory' : 'defeat'); audio.setIntensity(0.1);
  const text = el('p', { text: '' }), stats = el('p', { class: 'status' }), mins = Math.max(1, Math.round((Date.now() - run.stats.started) / 60000));
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const drawStats = () => { const u = run.usage || { calls: 0, tin: 0, tout: 0 }; stats.textContent = `${DIFFICULTIES[run.diffKey].label} · level ${run.hero.level} · ${plural(run.stats.kills, 'foe')} · ${plural(run.stats.turns, 'turn')} · ${plural(run.stats.deaths, 'fall')} · ${mins} min. Claude was asked ${plural(u.calls, 'time')} for this world: about ${u.tin.toLocaleString()} tokens read and ${u.tout.toLocaleString()} written.`; };
  drawStats();
  screen(el('div', { class: 'wrap' }, el('h1', { class: 'logo', style: 'font-size:clamp(2rem,6vw,3.2rem)', text: outcome === 'won' ? run.bible.title : 'The thread is cut' }), el('p', { class: 'tag', text: outcome === 'won' ? `“${run.goal}”` : `“${run.goal}” was not to be.` }),
    el('div', { class: 'prose' }, text), stats,
    el('div', { class: 'actions' }, el('button', { class: 'primary', text: 'Weave another world', onclick: () => { app.run = null; titleScreen(); } }))));
  const plain = (t) => String(t || '').replace(/[*_#`]/g, '');
  if (!app.director.live) { text.textContent = outcome === 'won' ? 'It is done.' : 'The road ends here.'; return; }
  run.ended = false; // let the epilogue count toward this world's usage
  try { const t = await app.director.epilogue({ bible: run.bible, ledger: run.ledger, hero: { name: run.hero.name, level: run.hero.level, ally: run.hero.ally?.name }, outcome: outcome === 'won' ? `the hero prevailed over ${run.bible.nemesis.name}` : 'the hero fell before the end', goal: run.goal }, ({ text: t }) => { text.textContent = plain(t); }); text.textContent = plain(t); }
  catch { text.textContent = outcome === 'won' ? 'It is done.' : 'The road ends here.'; }
  run.ended = true; drawStats();
}

// ---------------------------------------------------------------- turn pump
const SFX = { hit: 'hit', hurt: 'hurt' };
function pump() {
  const game = app.game; if (!game) return;
  const evs = game.drain(); app.renderer.consume(evs);
  for (const e of evs) {
    switch (e.type) {
      case 'log': addLog(e.text, e.tone); break;
      case 'dmg': audio.sfx(e.player ? 'hurt' : e.crit ? 'crit' : 'hit'); break;
      case 'die': if (!e.quiet) audio.sfx('die'); break;
      case 'heal': if (!e.quiet) audio.sfx('heal'); break;
      case 'cast': audio.sfx('spell_' + e.element); break;
      case 'levelup': audio.sfx('levelup'); banner(`Level ${e.level}`, ''); break;
      case 'sfx': audio.sfx(e.name); break;
      case 'status': if (e.status === 'stun') audio.sfx('stun'); else if (e.status === 'shield') audio.sfx('shield'); break;
      case 'spawn': audio.sfx('summon'); break;
      case 'alert': audio.sfx('ui', { pitch: 1.6 }); break;
      case 'bark': addLog(e.text, 'story'); break;
      case 'modal': app.modalQueue.push(e); break;
    }
  }
  drawHud(); drawBar();
  const bossOn = !!(game.boss && game.boss.awake && game.boss.hp > 0);
  if (bossOn !== app.bossOn) { app.bossOn = bossOn; regionMusic(); }
  audio.setIntensity(game.inCombat() ? 0.85 : game.pack.music.intensity);
  if (game.over === 'dead') { app.auto = null; app.targeting = null; setTimeout(onDeath, 650); return; }
  nextModal();
}
function nextModal() {
  if (modalOpen() || !app.modalQueue.length || !app.game) return;
  const e = app.modalQueue.shift(), game = app.game, pack = game.pack;
  app.auto = null; cancelTargeting();
  const done = () => { closeModal(); pump(); };
  switch (e.kind) {
    case 'talk': return talkModal(game.actors.find((a) => a.id === e.id));
    case 'lore': audio.sfx('ui'); return openModal(el('div', {}, el('h3', { text: 'An inscription' }), el('p', { class: 'prose', text: e.text }), el('div', { class: 'actions' }, el('button', { text: 'Step back', autofocus: true, onclick: done }))), { closable: true, onclose: pump });
    case 'twist': audio.sfx('twist'); return openModal(el('div', {}, el('h3', { text: 'Something changes' }), el('p', { class: 'prose', text: e.text }), el('div', { class: 'actions' }, el('button', { class: 'primary', text: 'Face it', autofocus: true, onclick: done }))));
    case 'boon': return boonModal(e);
    case 'decision': return decisionModal();
    case 'exit': return openModal(el('div', {}, el('h3', { text: `Leave ${pack.name}?` }), el('p', { text: 'There is no coming back. Anything you have not picked up stays here.' }), el('div', { class: 'actions' }, el('button', { class: 'primary', text: 'Go on', autofocus: true, onclick: () => { closeModal(); leaveRegion(); } }), el('button', { text: 'Not yet', onclick: done }))), { closable: true, onclose: pump });
    case 'won': return setTimeout(() => ending('won'), 900);
  }
}

// ---------------------------------------------------------------- HUD
function drawHud() {
  const game = app.game, run = app.run, p = game.player, h = run.hero;
  $('h-name').textContent = h.name; $('h-level').textContent = `Lv ${h.level}`;
  $('h-hp').style.width = Math.max(0, (p.hp / p.maxHp) * 100) + '%'; $('h-hptext').textContent = `${Math.max(0, p.hp)} / ${p.maxHp}`;
  $('h-xp').style.width = (h.xp / B.xpForLevel(h.level)) * 100 + '%';
  $('h-spark').textContent = '✦'.repeat(h.spark) + '✧'.repeat(B.MAX_SPARK - h.spark); $('h-gold').textContent = `${h.gold}g`;
  $('h-status').textContent = Object.keys(p.st).map((s) => STATUSES[s].label).join(' ');
  $('h-region').textContent = `${game.pack.name} · ${run.tier}/${run.length}`;
  const o = game.objective, po = game.pack.objective;
  $('h-objective').textContent = o.done ? (game.exitOpen ? 'Done. Find the way onward.' : 'Done.') : `${po.title}${o.need > 1 ? ` (${o.have}/${o.need})` : ''}`;
  const lawBox = $('h-law'); lawBox.hidden = game.law === 'none';
  if (game.law !== 'none') {
    $('h-lawname').textContent = game.pack.law.name || game.law; $('h-lawstate').textContent = game.lawStatus(); lawBox.title = LAWS[game.law].rule;
    const soon = (game.law === 'tide' && game.tideLow && game.turn % 26 >= 22) || (game.law === 'gale' && (game.gust > 0 || game.turn % 16 >= 13)) || (game.law === 'barrage' && game.falling.length > 0);
    lawBox.className = soon ? 'alarm' : '';
  }
}
function drawBar() {
  const game = app.game, h = app.run.hero, p = game.player, bar = $('bar'), kids = [];
  p.abilities.forEach((ab, i) => {
    const b = el('button', { class: 'slot' + (app.targeting?.kind === 'ability' && app.targeting.index === i ? ' sel' : ''), style: `border-bottom:3px solid ${ELEMENT_COLOR[ab.element]}`, onclick: () => useSlot('ability', i) }, el('span', { class: 'key', text: i + 1 }), el('span', { class: 'glyph', text: ab.name }), ab.cd > 0 ? el('span', { class: 'cd', text: ab.cd }) : null);
    hoverTip(b, () => abilityTip(ab, ab.cd > 0 ? `Ready in ${ab.cd}` : null)); kids.push(b);
  });
  kids.push(el('span', { class: 'sep' }));
  h.consumables.forEach((c, i) => {
    const b = el('button', { class: 'slot' + (app.targeting?.kind === 'item' && app.targeting.index === i ? ' sel' : ''), onclick: () => useSlot('item', i) }, el('span', { class: 'key', text: (i + 5) % 10 }), el('img', { src: app.art.dataUrl(c.key, 'item'), alt: c.name }), el('span', { class: 'qty', text: c.qty }));
    hoverTip(b, () => itemTip(c)); kids.push(b);
  });
  kids.push(el('span', { class: 'sep' }));
  const q = el('button', { class: 'slot spark', disabled: h.spark <= 0 || !app.director.live, onclick: improviseModal }, el('span', { class: 'key', text: 'Q' }), el('span', { class: 'glyph', text: 'Improvise' }));
  hoverTip(q, () => el('div', {}, el('b', { text: 'Improvise' }), el('div', { text: 'Describe anything you want to try with what is around you. Claude judges whether it could work and how risky it is; the dice decide. Costs one spark.' }), !app.director.live ? el('div', { class: 'tag', text: 'Needs Claude.' }) : null)); kids.push(q);
  bar.replaceChildren(...kids);
}
function setHint(t) { $('hint').textContent = t || ''; }

// ---------------------------------------------------------------- acting
function act(fn) { const game = app.game; if (!game || game.over || modalOpen() || screenOpen()) return false; audio.init(); const r = fn(game); pump(); return r; }
function nearestFoe(ab) { const g = app.game, p = g.player; return g.visibleFoes().filter((f) => !ab || g.canTarget(p, ab, f.x, f.y)).sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y))[0] || null; }
function useSlot(kind, index) {
  const game = app.game; if (!game || modalOpen()) return;
  const ab = kind === 'ability' ? game.player.abilities[index] : app.run.hero.consumables[index]?.ability; if (!ab) return;
  if (kind === 'ability' && ab.cd > 0) { addLog(`${ab.name} is not ready (${ab.cd}).`); return; }
  if (ab.shape === 'self' || ab.shape === 'nova') { act((g) => (kind === 'ability' ? g.cast(index, g.player.x, g.player.y) : g.useConsumable(index))); return; }
  const f = nearestFoe(ab), p = game.player;
  app.targeting = { kind, index, ab, x: f ? f.x : p.x + 1, y: f ? f.y : p.y };
  setHint(`${ab.name}: click a target, or move the marker and press Enter. Esc cancels.`); refreshOverlay(); drawBar();
}
function cancelTargeting() { if (!app.targeting) return; app.targeting = null; app.renderer.overlay = null; setHint(''); if (app.game) drawBar(); }
function refreshOverlay() {
  const t = app.targeting, g = app.game; if (!t) { app.renderer.overlay = null; return; }
  const p = g.player, valid = g.canTarget(p, t.ab, t.x, t.y);
  app.renderer.overlay = { cells: valid ? g.area(p, t.ab, t.x, t.y) : [{ x: t.x, y: t.y }], color: ELEMENT_COLOR[t.ab.element], valid, range: t.ab.shape === 'melee' ? null : { x: p.x, y: p.y, r: t.ab.range } };
}
function confirmTarget() {
  const t = app.targeting; if (!t) return;
  if (!app.game.canTarget(app.game.player, t.ab, t.x, t.y)) { addLog('Out of reach.'); return; }
  cancelTargeting(); act((g) => (t.kind === 'ability' ? g.cast(t.index, t.x, t.y) : g.useConsumable(t.index, t.x, t.y)));
}
function step(dx, dy) {
  if (app.targeting) { const t = app.targeting; if (t.ab.shape === 'melee') { t.x = app.game.player.x + dx; t.y = app.game.player.y + dy; return confirmTarget(); } t.x += dx; t.y += dy; return refreshOverlay(); }
  app.auto = null; act((g) => { const moved = g.move(dx, dy); if (moved) audio.sfx('step'); return moved; });
}
function clickTile(x, y) {
  const game = app.game; if (!game || modalOpen() || screenOpen()) return;
  audio.init();
  if (app.targeting) { app.targeting.x = x; app.targeting.y = y; refreshOverlay(); return confirmTarget(); }
  const p = game.player; if (!game.inb(x, y) || !game.seen[game.i(x, y)]) return;
  if (x === p.x && y === p.y) return act((g) => g.wait());
  const a = game.actorAt(x, y);
  if (a && a.side === 'foe' && !a.hidden && game.visible[game.i(x, y)]) { if (act((g) => g.attackAt(x, y))) return; }
  if (Math.abs(x - p.x) + Math.abs(y - p.y) === 1) return step(x - p.x, y - p.y);
  // walk there: only over tiles the player has seen, around fixtures
  const fixed = new Set(game.props.filter((q) => !q.gone).map((q) => game.i(q.x, q.y)));
  for (const n of game.actors) if (n.kind === 'npc' && n.hp > 0) fixed.add(game.i(n.x, n.y));
  const target = game.i(x, y);
  const ok = (k, risky) => k === target || (game.seen[k] && isWalkableTile(game.map.tiles[k]) && !fixed.has(k) && (risky || (game.map.tiles[k] !== T.HAZARD && !game.fire[k] && !game.cloud[k])));
  const needAdj = fixed.has(target) || !isWalkableTile(game.map.tiles[target]) || !!a;
  let path = findPath(game.map, { x: p.x, y: p.y }, { x, y }, (k) => ok(k, false), { maxNodes: 5000, allowAdjacent: needAdj });
  if (!path.length) path = findPath(game.map, { x: p.x, y: p.y }, { x, y }, (k) => ok(k, true), { maxNodes: 5000, allowAdjacent: needAdj });
  if (!path.length) return;
  if (needAdj) path.push({ x, y }); // final bump interacts
  app.auto = { path, hp: p.hp };
  autoStep();
}
function autoStep() {
  const a = app.auto, game = app.game; if (!a || !game || modalOpen() || screenOpen() || game.over) { app.auto = null; return; }
  const p = game.player, n = a.path.shift(); if (!n) { app.auto = null; return; }
  const foesBefore = game.visibleFoes().filter((f) => f.awake).length;
  const moved = act((g) => g.move(n.x - p.x, n.y - p.y)); if (moved) audio.sfx('step');
  if (!moved || !app.game || p.hp < a.hp || game.visibleFoes().filter((f) => f.awake).length > foesBefore || (game.inCombat() && game.visibleFoes().length)) { app.auto = null; return; }
  a.hp = p.hp; setTimeout(autoStep, 70);
}

function bindInput() {
  const cv = $('view');
  cv.addEventListener('mousemove', (e) => {
    const game = app.game; if (!game) return; const t = app.renderer.pick(e.clientX, e.clientY); app.renderer.hover = t;
    if (app.targeting) { app.targeting.x = t.x; app.targeting.y = t.y; refreshOverlay(); }
    tip(tileTip(t.x, t.y), e.clientX, e.clientY);
  });
  cv.addEventListener('mouseleave', () => { tip(null); if (app.renderer) app.renderer.hover = null; });
  cv.addEventListener('click', (e) => { const t = app.renderer.pick(e.clientX, e.clientY); clickTile(t.x, t.y); });
  cv.addEventListener('contextmenu', (e) => { e.preventDefault(); cancelTargeting(); app.auto = null; });
  $('b-bag').addEventListener('click', () => packModal()); $('b-journal').addEventListener('click', () => journalModal());
  $('b-sound').addEventListener('click', () => { audio.init(); audio.muted = !audio.muted; $('b-sound').textContent = audio.muted ? 'Muted' : 'Sound'; });
  $('modal').addEventListener('mousedown', (e) => { if (e.target === $('modal')) escapeModal(); });
  let lastKey = 0;
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (escapeModal()) return; cancelTargeting(); app.auto = null; return; }
    const tag = document.activeElement?.tagName; if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (!app.game || modalOpen() || screenOpen() || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase(), now = performance.now();
    const dirs = { arrowup: [0, -1], w: [0, -1], arrowdown: [0, 1], s: [0, 1], arrowleft: [-1, 0], a: [-1, 0], arrowright: [1, 0], d: [1, 0] };
    if (dirs[k]) { e.preventDefault(); if (now - lastKey < 75) return; lastKey = now; return step(...dirs[k]); }
    if (k === ' ' || k === '.') { e.preventDefault(); if (now - lastKey < 75) return; lastKey = now; cancelTargeting(); return act((g) => g.wait()); }
    if (k === 'enter' && app.targeting) { e.preventDefault(); return confirmTarget(); }
    if (k === 'tab' && app.targeting) { e.preventDefault(); const fs = app.game.visibleFoes(); if (fs.length) { const i = fs.findIndex((f) => f.x === app.targeting.x && f.y === app.targeting.y); const f = fs[(i + 1) % fs.length]; app.targeting.x = f.x; app.targeting.y = f.y; refreshOverlay(); } return; }
    if (k >= '1' && k <= '4') return useSlot('ability', +k - 1);
    if ('567890'.includes(k)) return useSlot('item', (+k + 5) % 10);
    if (k === 'q') return improviseModal();
    if (k === 'i') return packModal();
    if (k === 'j' || k === 'm') return journalModal();
  });
}

function tileTip(x, y) {
  const game = app.game; if (!game || !game.inb(x, y) || !game.visible[game.i(x, y)]) return null;
  const a = game.actorAt(x, y);
  if (a && !a.hidden && a !== game.player) {
    const known = game.codex[a.name] || {}, kids = [el('b', { text: a.name + (a.arch?.title ? `, ${a.arch.title}` : '') })];
    if (a.kind === 'npc') { const n = game.pack.npcs[a.npc]; kids.push(el('div', { class: 'tag', text: n.role }), el('div', { text: 'Walk into them to talk.' })); }
    else if (a.kind === 'ally') kids.push(el('div', { class: 'tag', text: 'Fights beside you' }));
    else {
      if (a.arch?.desc) kids.push(el('div', { text: a.arch.desc }));
      kids.push(el('div', { class: 'tag', text: `${a.rank !== 'normal' ? a.rank + ' ' : ''}${a.role} · ${a.element} · health ${a.hp}/${a.maxHp}` }));
      kids.push(el('div', { text: `Weak to: ${known.weak || '?'}${a.resist ? ` · Resists: ${known.resist || '?'}` : ''}` }));
      for (const ab of a.abilities) kids.push(el('div', { class: 'tag', text: `${ab.name}: ${ab.effects.map(effectText).join(', ')}` }));
    }
    const st = Object.keys(a.st); if (st.length) kids.push(el('div', { class: 'accent', text: st.map((s) => STATUSES[s].label).join(', ') }));
    return el('div', {}, ...kids);
  }
  const fall = game.falling.some((f) => f.x === x && f.y === y) ? el('div', { class: 'accent', text: 'About to be struck. Move.' }) : null;
  const pr = game.propAt(x, y); if (pr && pr.type === 'landmark') return el('div', {}, el('b', { text: pr.name }), el('div', { class: 'tag', text: pr.nature === 'volatile' ? 'Solid. Bursts if fire reaches it.' : pr.nature === 'growth' ? 'Solid. Burns away.' : 'Solid. Something thrown against it is stunned.' }));
  if (pr) return el('div', {}, el('b', { text: pr.name }), el('div', { class: 'tag', text: { chest: 'Walk into it to open.', shrine: pr.used ? 'Spent.' : 'Offers a new power.', lore: 'Something is written here.', relic: 'What you came for.', device: pr.used ? 'Already answered.' : 'Walk into it to use it. Expect company.', captive: 'Walk into them to free them.' }[pr.type] }));
  const it = game.items.find((q) => q.x === x && q.y === y); if (it) return it.gold ? el('div', {}, el('b', { text: `${it.gold} gold` })) : itemTip(it.item);
  const k = game.i(x, y), t = game.map.tiles[k];
  const shoal = game.shoal && game.shoal[k];
  const word = game.fire[k] ? 'Fire' : game.cloud[k] ? 'Toxic cloud (fire detonates it)' : shoal && t === T.WATER ? `${game.pack.liquidName}, shallow (drains at low tide; a push into it is fatal)` : shoal && t === T.FLOOR ? 'Drained shallows (will flood again, sweeping away whatever stands here)' : t === T.WATER ? `${game.pack.liquidName} (frost freezes it; a push into it is fatal)` : t === T.HAZARD ? `${game.pack.hazardName} (hurts to stand in)` : t === T.GRASS ? 'Dry growth (burns, and spreads fire)' : t === T.ICE ? 'Ice' : t === T.EXIT ? (game.exitOpen ? 'The way onward' : 'The way onward (sealed)') : null;
  return word || fall ? el('div', {}, word ? el('div', { text: word[0].toUpperCase() + word.slice(1) }) : null, fall) : null;
}

// ---------------------------------------------------------------- modals
function boonModal(e) {
  const game = app.game, h = app.run.hero, boons = game.pack.boons;
  const finish = () => { if (e.prop) e.prop.used = true; closeModal(); pump(); };
  const choose = (ab) => {
    if (h.abilities.length < B.MAX_ABILITIES) { game.learnBoon(ab); addLog(`You learn ${ab.name}.`, 'good'); return finish(); }
    openModal(el('div', {}, el('h3', { text: `Learn ${ab.name} in place of…` }), el('div', { class: 'cards c3' }, ...h.abilities.map((old, i) => { const b = el('button', { class: 'card', onclick: () => { game.learnBoon(ab, i); addLog(`${ab.name} replaces ${old.name}.`, 'good'); finish(); } }, el('b', { text: old.name }), old.effects.map(effectText).join(', ')); return b; })), el('div', { class: 'actions' }, el('button', { text: 'Back', onclick: () => boonModal(e) }))));
  };
  openModal(el('div', {}, el('h3', { text: e.source === 'shrine' ? 'The shrine offers a power' : 'A power is yours to take' }), el('p', { class: 'dim', text: 'Choose one.' }),
    el('div', { class: 'cards c3' }, ...boons.map((ab) => el('button', { class: 'card', onclick: () => choose(ab) }, el('b', { text: ab.name, style: `color:${ELEMENT_COLOR[ab.element]}` }), ab.desc || '', el('span', { class: 'meta', text: ab.effects.map(effectText).join(' · ') }), el('span', { class: 'meta', text: `${ab.shape} · recharges in ${ab.cooldown}` })))),
    e.source === 'shrine' ? el('div', { class: 'actions' }, el('button', { text: 'Leave it for now', onclick: () => { closeModal(); pump(); } })) : null), { wide: true });
}

function decisionModal() {
  const game = app.game, run = app.run, d = game.pack.decision; audio.sfx('objective');
  openModal(el('div', {}, el('h3', { text: game.pack.objective.done || 'It is done' }), el('p', { class: 'prose', text: d.prompt }),
    el('div', { class: 'cards' }, ...d.options.map((op, i) => el('button', { class: 'card', onclick: () => {
      const res = game.decide(i); closeModal();
      run.chosen = `${op.label}. ${op.next}`; run.chosenText = op.text;
      addLog(`You chose: ${op.label}.`, 'story'); if (res.detail && typeof res.detail === 'number') addLog(`+${res.detail} gold.`, 'good');
      addLog('The way onward is open.', 'good');
      ensureRegion(run.tier + 1, run.chosen); // start writing the consequences while the player walks out
      pump();
    } }, el('b', { text: op.label }), op.text, el('span', { class: 'reward', text: rewardLabel[op.reward] }))))), {});
}

function talkModal(actor) {
  const game = app.game, run = app.run, npc = game.pack.npcs[actor.npc], live = app.director.live;
  if (!actor.met) { actor.met = true; actor.chat.push({ who: 'npc', text: npc.opener }); }
  const chat = el('div', { class: 'chat' }), replies = el('div', { class: 'replies' }), input = el('input', { type: 'text', maxlength: 200, placeholder: live ? 'Say anything…' : 'They have nothing more to say.', disabled: !live });
  const line = (c) => chat.append(el('div', { class: c.who === 'me' ? 'me' : c.who === 'sys' ? 'sys' : '', text: c.who === 'me' ? `You: ${c.text}` : c.text }));
  actor.chat.forEach(line);
  const close = () => { closeModal(); pump(); };
  const setReplies = (list) => replies.replaceChildren(...list.map((r) => el('button', { text: r, onclick: () => say(r) })));
  const sys = (text) => { const c = { who: 'sys', text }; actor.chat.push(c); line(c); };
  async function say(text) {
    text = text.trim(); if (!text || app.busy) return;
    app.busy = true; input.value = ''; input.disabled = true; setReplies([]);
    const me = { who: 'me', text }; line(me); const wait = el('div', { class: 'dim', text: '…' }); chat.append(wait); chat.scrollTop = chat.scrollHeight; audio.sfx('talk');
    const gift = npc.gift != null && !actor.gifted ? game.pack.items[npc.gift] : null;
    try {
      const r = await app.director.talk({ bible: run.bible, region: game.pack, npc, npcState: { attitude: actor.attitude, canGift: !!gift, giftName: gift?.name }, hero: { name: run.hero.name, level: run.hero.level }, ledger: run.ledger.slice(-4), facts: game.facts, chat: actor.chat.filter((c) => c.who !== 'sys').slice(-8), say: text });
      wait.remove(); actor.chat.push(me); actor.attitude = B.clamp(actor.attitude + r.attitude, -3, 3);
      const reply = { who: 'npc', text: r.say }; actor.chat.push(reply); line(reply); audio.sfx('talk', { pitch: 0.8 });
      if (r.act === 'reveal' && r.fact) {
        sys(`Learned: ${r.fact}`); if (!run.notes.includes(r.fact)) { run.notes.push(r.fact); game.gainXp(3 + game.tier); }
        for (const en of [...game.pack.enemies, game.pack.boss]) if (r.fact.toLowerCase().includes(en.name.toLowerCase().split(' ').pop())) { const c = (game.codex[en.name] ||= {}); c.weak = en.weak; if (en.resist) c.resist = en.resist; }
      } else if (r.act === 'give' && gift && actor.attitude >= 1) { actor.gifted = true; const it = game.rollItem(npc.gift, 0.3); if (game.give(it)) { sys(`${npc.name} gives you ${it.name}.`); game.facts.push(`${npc.name} gave you ${it.name}`); } }
      else if (r.act === 'trade' && npc.trader) { app.busy = false; return shopModal(actor); }
      else if (r.act === 'hostile' && actor.attitude <= -2) { app.busy = false; closeModal(); game.turnHostile(actor); addLog(`${npc.name} attacks!`, 'bad'); return pump(); }
      setReplies(r.end ? [] : r.replies);
    } catch { wait.remove(); sys('They fall silent. (Claude could not be reached just now.)'); }
    app.busy = false; input.disabled = !live; chat.scrollTop = chat.scrollHeight; if (live) input.focus();
  }
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') say(input.value); });
  if (live) setReplies(['Who are you?', 'What should I know about this place?', 'I could use some help.']);
  openModal(el('div', {}, el('div', { class: 'talk' }, el('img', { src: app.art.dataUrl(actor.key, 'person', 6), alt: '' }), el('div', {}, el('h3', { text: npc.name }), el('div', { class: 'dim small', text: npc.role }), chat)),
    replies, el('div', { class: 'sayrow' }, input, el('button', { text: 'Say', disabled: !live, onclick: () => say(input.value) })),
    el('div', { class: 'actions' }, npc.trader ? el('button', { text: 'Trade', onclick: () => shopModal(actor) }) : null, el('button', { text: 'Leave', onclick: close }))), { closable: true, onclose: pump });
  chat.scrollTop = chat.scrollHeight;
}

function itemRow(it, button) { return el('div', { class: 'itemrow' }, el('img', { src: app.art.dataUrl(it.key, 'item'), alt: '' }), el('div', { class: 'grow' }, el('span', { class: 'r' + it.rarity, text: it.name + (it.qty > 1 ? ` ×${it.qty}` : '') }), el('small', { text: itemLine(it) })), button); }
function shopModal(actor) {
  const game = app.game, h = app.run.hero, npc = game.pack.npcs[actor.npc];
  const draw = () => openModal(el('div', {}, el('h3', { text: `${npc.name}'s goods` }), el('p', { class: 'dim', text: `You have ${h.gold} gold.` }),
    el('div', { class: 'grid2' },
      el('div', {}, el('h4', { text: 'For sale' }), ...(actor.stock.length ? actor.stock.map((it, k) => itemRow(it, el('button', { class: 'mini', text: `${it.price}g`, disabled: h.gold < it.price, onclick: () => { if (game.buy(actor, k)) { audio.sfx('gold'); drawHud(); drawBar(); draw(); } } }))) : [el('p', { class: 'dim', text: 'Nothing left.' })])),
      el('div', {}, el('h4', { text: 'Your pack' }), ...(h.bag.length ? h.bag.map((it, k) => itemRow(it, el('button', { class: 'mini', text: `Sell ${Math.max(1, Math.round(it.price * 0.4))}g`, onclick: () => { game.sell(k); drawHud(); draw(); } }))) : [el('p', { class: 'dim', text: 'Nothing to sell.' })]))),
    el('div', { class: 'actions' }, el('button', { text: 'Back', onclick: () => talkModal(actor) }))), { wide: true, closable: true, onclose: pump });
  draw();
}

function packModal() {
  const game = app.game; if (!game || modalOpen()) return; const h = app.run.hero, p = game.player;
  const draw = () => { const s = heroStats(h); drawHud(); openModal(el('div', {}, el('h3', { text: `${h.name}${app.run.bible.hero.epithet ? ', ' + app.run.bible.hero.epithet : ''}` }),
    el('p', { class: 'dim', text: `Level ${h.level} · health ${p.hp}/${s.maxHp} · attack ${s.atk} · defense ${s.def} · ${h.gold} gold` }),
    el('div', { class: 'grid2' },
      el('div', {}, el('h4', { text: 'Wielding' }), h.weapon ? itemRow(h.weapon) : null, el('h4', { text: `Charms (${h.charms.length}/${B.MAX_CHARMS})` }), ...h.charms.map((c, i) => itemRow(c, el('button', { class: 'mini', text: 'Remove', onclick: () => { game.unequipCharm(i); draw(); } }))), el('h4', { text: 'Powers' }), ...p.abilities.map((ab) => el('div', { class: 'itemrow' }, el('div', { class: 'grow' }, el('span', { text: ab.name, style: `color:${ELEMENT_COLOR[ab.element]}` }), el('small', { text: ab.effects.map(effectText).join(', ') + ` · recharges in ${ab.cooldown}` }))))),
      el('div', {}, el('h4', { text: `Pack (${h.bag.length}/8)` }), ...(h.bag.length ? h.bag.map((it, k) => itemRow(it, el('button', { class: 'mini', text: it.type === 'weapon' ? 'Wield' : 'Wear', onclick: () => { game.equip(k); draw(); } }))) : [el('p', { class: 'dim', text: 'Empty.' })]), el('h4', { text: 'Consumables' }), ...h.consumables.map((c) => itemRow(c)))),
    el('div', { class: 'actions' }, el('button', { text: 'Close', autofocus: true, onclick: closeModal }))), { wide: true, closable: true }); };
  draw();
}

function journalModal(tab = 'story') {
  const game = app.game, run = app.run; if (!game || (modalOpen() && !journalModal.open)) return;
  journalModal.open = true;
  const tabs = el('div', { class: 'tabs' }, ...[['story', 'Story'], ['foes', 'Bestiary'], ['director', 'Director']].map(([k, name]) => el('button', { class: 'mini' + (k === tab ? ' on' : ''), text: name, onclick: () => journalModal(k) })));
  let body;
  if (tab === 'story') body = el('div', {}, el('p', { text: run.bible.premise }), el('h4', { text: 'Here and now' }), el('p', { text: `${game.pack.objective.title}. ${game.pack.objective.brief}` }), el('h4', { text: 'So far' }), ...(run.ledger.length ? run.ledger.map((l) => el('p', { class: 'small', text: l })) : [el('p', { class: 'dim small', text: 'Nothing yet.' })]), run.notes.length ? el('h4', { text: 'Things you were told' }) : null, ...run.notes.map((n) => el('p', { class: 'small', text: '• ' + n })));
  else if (tab === 'foes') body = el('div', {}, ...[...game.pack.enemies.map((e, i) => [e, `r${run.tier}e${i}`]), [game.pack.boss, `r${run.tier}boss`]].map(([e, key]) => { const k = game.codex[e.name] || {}; return el('div', { class: 'itemrow' }, el('img', { src: app.art.dataUrl(key, 'creature'), alt: '' }), el('div', { class: 'grow' }, el('span', { text: e.name }), el('small', { text: e.desc }), el('small', { text: `${e.role} · ${e.element} · weak to ${k.weak || '?'}${e.resist ? ` · resists ${k.resist || '?'}` : ''}` }))); }));
  else { const t = run.usage || { calls: 0, tin: 0, tout: 0 }; body = el('div', {}, el('p', { class: 'small', text: `${app.transport ? app.transport.label : 'Claude is not connected'}. ${t.calls} calls for this world, about ${t.tin.toLocaleString()} tokens read and ${t.tout.toLocaleString()} written. Difficulty pressure is ${run.pressure.toFixed(2)} (floor ${DIFFICULTIES[run.diffKey].floor}).` }), el('table', { class: 'calls' }, el('tr', {}, ...['Call', 'Seconds', 'In', 'Out', ''].map((x) => el('th', { text: x }))), ...app.director.calls.slice(-14).map((c) => el('tr', {}, el('td', { text: c.kind }), el('td', { text: c.pending ? '' : (c.ms / 1000).toFixed(1) }), el('td', { text: c.tin }), el('td', { text: c.tout }), el('td', { class: c.pending ? 'dim' : c.ok ? 'good' : 'bad', text: c.pending ? 'working…' : c.ok ? 'ok' : c.error || 'failed' }))))); }
  openModal(el('div', {}, el('h3', { text: run.bible.title }), tabs, body, el('div', { class: 'actions' }, el('button', { text: 'Close', onclick: () => { journalModal.open = false; closeModal(); } }))), { wide: true, closable: true, onclose: () => { journalModal.open = false; } });
}

function improviseModal() {
  const game = app.game, run = app.run; if (!game || modalOpen() || game.over) return;
  if (!app.director.live) return addLog('Improvising needs Claude.');
  if (run.hero.spark <= 0) return addLog('No spark left. It returns as you grow.');
  cancelTargeting(); app.auto = null;
  const input = el('input', { type: 'text', maxlength: 160, placeholder: 'Kick the brazier into the dry reeds…', autofocus: true }), out = el('p', { class: 'dim', text: 'Use what is around you. Bolder ideas hit harder and fail more often.' });
  const go = el('button', { class: 'primary', text: 'Try it', onclick: attempt });
  async function attempt() {
    const text = input.value.trim(); if (!text || app.busy) return; app.busy = true; go.disabled = true; input.disabled = true; out.textContent = 'Claude is weighing it…';
    try {
      const spec = await app.director.improvise({ bible: run.bible, region: game.pack, hero: { name: run.hero.name, level: run.hero.level, weapon: run.hero.weapon?.name, abilities: run.hero.abilities.map((a) => a.name) }, nearby: game.describeNearby(), attempt: text });
      app.busy = false;
      if (!spec.possible) { out.textContent = spec.why || 'That cannot work here.'; out.className = 'bad'; go.disabled = false; input.disabled = false; input.focus(); return; }
      const p = game.player; let tx = p.x, ty = p.y;
      const m = /#(\d+)/.exec(spec.target || ''), tgt = m && game.actors.find((a) => a.id === +m[1] && a.hp > 0);
      if (tgt) { tx = tgt.x; ty = tgt.y; } else if (spec.success.shape !== 'self' && spec.success.shape !== 'nova') { const f = nearestFoe(null); if (f) { tx = f.x; ty = f.y; } }
      closeModal();
      const res = game.improvise(spec, tx, ty);
      addLog(res.ok ? spec.narration : spec.failText, res.ok ? 'good' : 'bad');
      banner(res.ok ? 'It works' : 'It goes wrong', `${spec.risk} · ${Math.round(res.chance * 100)}% chance`);
      game.facts.push(`improvised: ${text.slice(0, 60)} (${res.ok ? 'worked' : 'failed'})`);
      pump();
    } catch { app.busy = false; out.textContent = 'Claude could not be reached. Nothing was spent.'; go.disabled = false; input.disabled = false; }
  }
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') attempt(); });
  openModal(el('div', {}, el('h3', { text: 'Improvise' }), el('p', { text: 'What do you try?' }), input, out, el('div', { class: 'actions' }, go, el('button', { text: 'Never mind', onclick: closeModal }))), { closable: true });
}

if (typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) { window.__mythloom = app; app.dev = { clickTile, act, step }; } // dev inspection only
boot();
