// The director: turns prompts into validated content. It never touches game state directly;
// it returns packs that the engine then prices and plays. Every call is logged so the player
// can see exactly what the world cost to generate.
import { RNG } from '../engine/rng.js';
import { DIFFICULTIES } from '../engine/constants.js';
import * as P from './prompts.js';
import { extractJson, normBible, normRegion, parseSprites, normDialogue, normImprov } from '../content/schema.js';
import { fallbackBible, fallbackRegion } from '../content/fallback.js';

const approxTokens = (chars) => Math.round(chars / 3.6);

const SPRITE_BATCH = 6, SPRITE_TIMEOUT = 70000;

export class Director {
  // transport: { name, complete(prompt, { tier, onText, signal }) -> Promise<{ text, usage? }> } or null for offline
  constructor(transport) { this.t = transport; this.calls = []; this.listeners = new Set(); this.coolUntil = 0; this.denied = false; }
  get live() { return !!this.t; }
  setTransport(t) { this.t = t; this.denied = false; }
  onCall(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  totals() {
    let tin = 0, tout = 0, ms = 0; for (const c of this.calls) { tin += c.tin; tout += c.tout; ms += c.ms; }
    return { calls: this.calls.length, tin, tout, ms, failed: this.calls.filter((c) => !c.ok).length };
  }

  async ask(kind, prompt, opts = {}) {
    if (!this.t) throw new Error('offline');
    if (this.coolUntil > Date.now() && opts.optional) throw Object.assign(new Error('cooling down'), { code: 'rate_limited' });
    const t0 = Date.now();
    const rec = { kind, tier: opts.tier || 'default', tin: approxTokens(prompt.length), tout: 0, ms: 0, ok: false, pending: true, at: t0 };
    this.calls.push(rec);
    try {
      const r = await this.t.complete(prompt, { tier: rec.tier, onText: opts.onText, signal: opts.signal, timeoutMs: opts.timeoutMs });
      rec.ok = true; rec.tout = approxTokens((r.text || '').length);
      if (r.usage) { rec.tin = r.usage.input ?? rec.tin; rec.tout = r.usage.output ?? rec.tout; rec.exact = true; }
      return r.text || '';
    } catch (e) {
      rec.error = String(e?.code || e?.message || e);
      if (e?.code === 'not_granted') { this.t = null; this.denied = true; }        // the viewer said no: stop asking
      if (e?.code === 'rate_limited') this.coolUntil = Date.now() + 60000;         // back off, never loop
      throw e;
    }
    finally { rec.pending = false; rec.ms = Date.now() - t0; for (const fn of this.listeners) fn(rec); }
  }
  // ask for JSON; one retry on unparseable output, then give up (the caller falls back)
  async askJson(kind, prompt, opts = {}) {
    let last;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return extractJson(await this.ask(kind, attempt ? prompt + '\n\nReturn valid JSON only.' : prompt, opts)); }
      catch (e) { last = e; if (e?.name === 'AbortError' || e?.code === 'not_granted' || e?.code === 'rate_limited' || e?.message === 'offline') break; }
    }
    throw last;
  }

  async world(ctx) { // ctx: { theme, goal, length, diffKey, seed }
    const rng = new RNG(ctx.seed + ':bible');
    try {
      const raw = await this.askJson('world', P.biblePrompt({ ...ctx, diffLabel: DIFFICULTIES[ctx.diffKey].label }), { tier: 'default' });
      return { bible: normBible(raw, ctx), source: 'claude' };
    } catch (e) { return { bible: normBible(fallbackBible(ctx, rng), ctx), source: 'fallback', error: String(e?.message || e) }; }
  }

  async region(run, tier, chosen = '') {
    const act = run.bible.acts[tier - 1], final = tier === run.length;
    const ctx = { tier, final, kind: act.kind, nemesisName: run.bible.nemesis.name, actName: act.name };
    const form = run.lastPerf ? (run.lastPerf.deaths ? 'struggling (fell last region)' : run.lastPerf.minHpFrac > 0.55 ? 'cruising, wants a sharper challenge' : 'holding on') : 'fresh';
    try {
      const raw = await this.askJson('region', P.regionPrompt({ bible: run.bible, tier, length: run.length, act, ledger: run.ledger, hero: run.heroSummary, chosen, diffLabel: DIFFICULTIES[run.diffKey].label, form, seed: run.seed }), { tier: 'default' });
      return { pack: normRegion(raw, ctx), source: 'claude' };
    } catch (e) { return { pack: normRegion(fallbackRegion(ctx, new RNG(run.seed + ':pack' + tier)), ctx), source: 'fallback', error: String(e?.message || e) }; }
  }

  // returns { key: rows[16] } for whichever sprites came back well-formed; the renderer covers the rest procedurally
  // Sprites are drawn in small parallel batches: one large request is slow and erratic, a batch of
  // six is quick and predictable. `onBatch` hands back each batch as it lands so art can pop in early.
  // Anything that did not come back usable gets one more try.
  async sprites(bible, wanted, onBatch) {
    if (!wanted.length || !this.t) return {};
    const got = {};
    const round = async (list) => {
      const batches = []; for (let i = 0; i < list.length; i += SPRITE_BATCH) batches.push(list.slice(i, i + SPRITE_BATCH));
      await Promise.all(batches.map(async (b) => {
        const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), SPRITE_TIMEOUT);
        try {
          const text = await this.ask('sprites', P.spritePrompt({ palette: bible.palette, tone: bible.tone, wanted: b }), { tier: 'art', signal: ctl.signal, timeoutMs: SPRITE_TIMEOUT, optional: true });
          const m = parseSprites(text, b.map((w) => w.key)); Object.assign(got, m); if (onBatch && Object.keys(m).length) onBatch(m);
        } catch { /* missing ones are retried below, then fall back to stand-in art */ }
        finally { clearTimeout(timer); }
      }));
    };
    await round(wanted);
    const missing = wanted.filter((w) => !got[w.key]);
    if (missing.length) await round(missing);
    return got;
  }

  async talk(args) { return normDialogue(await this.askJson('talk', P.talkPrompt(args), { tier: 'quick' })); }
  async improvise(args) { const raw = await this.askJson('improvise', P.improvPrompt(args), { tier: 'quick' }); return { ...normImprov(raw), target: typeof raw.target === 'string' ? raw.target : 'ground' }; }
  async epilogue(args, onText) { return (await this.ask('epilogue', P.epiloguePrompt(args), { tier: 'default', onText })).trim(); }
  async idea() { const r = await this.askJson('idea', P.ideaPrompt(), { tier: 'quick' }); return { theme: String(r.theme || '').slice(0, 120), goal: String(r.goal || '').slice(0, 120) }; }
}

// which sprites a region needs drawn
export function spriteWants(bible, pack, prefix, includeHero = false) {
  const w = [];
  if (includeHero) {
    w.push({ key: 'hero', kind: 'the player character', desc: `${bible.hero.name}: ${bible.hero.look}` });
    w.push({ key: 'k_w', kind: 'weapon item', desc: `${bible.kit.weapon.name}: ${bible.kit.weapon.look || bible.kit.weapon.desc}` });
    w.push({ key: 'k_c', kind: 'consumable item', desc: `${bible.kit.consumable.name}: ${bible.kit.consumable.look || bible.kit.consumable.desc}` });
  }
  pack.enemies.forEach((e, i) => w.push({ key: `${prefix}e${i}`, kind: `enemy (${e.role})`, desc: `${e.name}: ${e.look || e.desc}` }));
  w.push({ key: `${prefix}boss`, kind: 'BOSS', desc: `${pack.boss.name}: ${pack.boss.look || pack.boss.desc}` });
  pack.npcs.forEach((n, i) => w.push({ key: `${prefix}n${i}`, kind: 'person', desc: `${n.name}, ${n.role}: ${n.look}` }));
  pack.items.forEach((it, i) => w.push({ key: `${prefix}i${i}`, kind: `${it.type} item`, desc: `${it.name}: ${it.look || it.desc}` }));
  (pack.landmarks || []).forEach((l, i) => w.push({ key: `${prefix}l${i}`, kind: 'scenery (fills the tile, stands on the ground)', desc: `${l.name}: ${l.look}` }));
  if (pack.objective.kind !== 'slay') w.push({ key: `${prefix}obj`, kind: pack.objective.kind === 'rescue' ? 'captive person' : 'object', desc: `${pack.objective.target}: ${pack.objective.targetLook}` });
  return w;
}
