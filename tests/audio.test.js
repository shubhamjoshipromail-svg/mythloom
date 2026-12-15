// Smoke test for src/audio.js against a minimal fake Web Audio API.
// Verifies nothing throws, nodes get scheduled, and envelopes are well-formed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const SFX_NAMES = ['step', 'hit', 'crit', 'hurt', 'miss', 'die', 'pickup', 'gold', 'equip', 'heal', 'levelup',
  'door', 'ui', 'uiBack', 'talk', 'spell_fire', 'spell_frost', 'spell_shock', 'spell_venom', 'spell_arcane',
  'spell_phys', 'shield', 'stun', 'summon', 'objective', 'twist', 'victory', 'defeat', 'spark'];
const MOODS = ['calm', 'eerie', 'tense', 'heroic', 'melancholy', 'mystic', 'grim', 'whimsical'];
const SCALES = ['minor', 'major', 'dorian', 'phrygian', 'lydian', 'pentatonic', 'harmonic_minor', 'whole_tone'];

const log = { errors: [], starts: [], oscFreqs: [], created: {}, ctxCount: 0 };
let fake = null; // the most recently constructed FakeAudioContext

function check(kind, v, t) {
  if (!Number.isFinite(v) || !Number.isFinite(t)) log.errors.push(`${kind}: non-finite (${v}, ${t})`);
  if (t < 0) log.errors.push(`${kind}: negative time ${t}`);
}
class Param {
  constructor(value = 0, name = '') { this.value = value; this.name = name; this.events = []; }
  setValueAtTime(v, t) {
    check('setValueAtTime', v, t); this.events.push(['set', v, t]);
    if (this.name === 'frequency.osc') log.oscFreqs.push(v);
    return this;
  }
  linearRampToValueAtTime(v, t) { check('linearRamp', v, t); this.events.push(['lin', v, t]); return this; }
  exponentialRampToValueAtTime(v, t) {
    check('expRamp', v, t);
    if (!(v > 0)) log.errors.push(`expRamp to non-positive value ${v}`);
    const prev = this.events.at(-1);
    if (!prev || !(prev[1] > 0)) log.errors.push(`expRamp from non-positive value ${prev?.[1]}`);
    this.events.push(['exp', v, t]);
    return this;
  }
  setTargetAtTime(v, t, tc) {
    check('setTarget', v, t);
    if (!(tc > 0)) log.errors.push(`setTarget with timeConstant ${tc}`);
    this.events.push(['target', v, t]);
    return this;
  }
  cancelScheduledValues(t) { check('cancel', 0, t); return this; }
}
class Node {
  constructor(kind, params = {}) {
    this.kind = kind;
    log.created[kind] = (log.created[kind] || 0) + 1;
    for (const [k, v] of Object.entries(params)) this[k] = new Param(v, kind === 'osc' ? `${k}.osc` : k);
  }
  connect(dest) { if (!dest) log.errors.push(`${this.kind}.connect(${dest})`); return dest; }
  disconnect() {}
  start(t = 0, offset = 0) {
    check('start', offset, t);
    if (t < fake.currentTime - 1e-9) log.errors.push(`${this.kind} started in the past (${t} < ${fake.currentTime})`);
    this.startT = t; log.starts.push(this);
  }
  stop(t = 0) {
    check('stop', 0, t);
    if (!(t > this.startT)) log.errors.push(`${this.kind} stop ${t} <= start ${this.startT}`);
    this.stopT = t;
    // The gain envelope must be (near) silent by the time the source stops, otherwise it clicks.
  }
}
class FakeAudioContext {
  constructor() { fake = this; log.ctxCount++; this.currentTime = 0; this.sampleRate = 8000; this.state = 'suspended'; this.destination = new Node('dest'); }
  resume() { this.state = 'running'; return Promise.resolve(); }
  createOscillator() { const n = new Node('osc', { frequency: 440, detune: 0 }); n.type = 'sine'; return n; }
  createGain() { return new Node('gain', { gain: 1 }); }
  createBiquadFilter() { const n = new Node('filter', { frequency: 350, Q: 1, gain: 0, detune: 0 }); n.type = 'lowpass'; return n; }
  createBufferSource() { const n = new Node('src', { playbackRate: 1, detune: 0 }); n.buffer = null; n.loop = false; return n; }
  createBuffer(ch, len, rate) { const d = new Float32Array(len); return { length: len, sampleRate: rate, numberOfChannels: ch, getChannelData: () => d }; }
  createDelay() { return new Node('delay', { delayTime: 0 }); }
  createDynamicsCompressor() { return new Node('comp', { threshold: -24, knee: 30, ratio: 12, attack: 0.003, release: 0.25 }); }
}

const saved = {};
let audio, A;
before(async () => {
  for (const k of ['AudioContext', 'webkitAudioContext', 'document']) saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  globalThis.AudioContext = FakeAudioContext;
  globalThis.document = { hidden: false };
  A = await import('../src/audio.js'); ({ audio } = A);
});
after(() => {
  audio.setMusic(null); // stops the scheduler interval
  for (const [k, d] of Object.entries(saved)) {
    if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
  }
});

/** Advance the fake audio clock and the (mocked) scheduler interval together. */
function run(t, seconds) {
  for (let i = 0; i < Math.round(seconds * 10); i++) { fake.currentTime += 0.1; t.mock.timers.tick(100); }
}
const noErrors = () => assert.deepEqual(log.errors, []);

test('is inert before init and init never throws', () => {
  assert.doesNotThrow(() => { audio.sfx('hit'); audio.setVolume({ master: 0.5 }); audio.setIntensity(0.9); audio.muted = false; });
  assert.equal(log.ctxCount, 0);
  const AC = globalThis.AudioContext;
  globalThis.AudioContext = class { constructor() { throw new Error('blocked'); } };
  assert.doesNotThrow(() => audio.init());           // blocked audio must not throw
  assert.doesNotThrow(() => audio.sfx('hit'));
  globalThis.AudioContext = AC;
  audio.init(); audio.init(); audio.init();
  assert.equal(log.ctxCount, 1, 'context is created once');
  assert.equal(fake.state, 'running');
  audio.setVolume({ master: 0.8 });
  noErrors();
});

test('every sfx schedules sound, lasts 60-400 ms, and ignores bad input', () => {
  for (const name of SFX_NAMES) {
    fake.currentTime += 1; // let earlier voices finish
    const n0 = log.starts.length;
    audio.sfx(name);
    const mine = log.starts.slice(n0);
    assert.ok(mine.length > 0, `${name} produced no sound`);
    const len = Math.max(...mine.map((n) => n.stopT)) - fake.currentTime;
    assert.ok(len >= 0.05 && len <= 0.45, `${name} lasts ${len.toFixed(3)}s`);
  }
  fake.currentTime += 1;
  const n0 = log.starts.length;
  for (const bad of ['nope', '__proto__', 'constructor', undefined, null, 42, {}]) audio.sfx(bad);
  assert.equal(log.starts.length, n0, 'unknown names are ignored');
  for (const pitch of [0.5, 2, 0, -3, NaN, Infinity, 'x']) { fake.currentTime += 1; audio.sfx('spell_fire', { pitch }); }
  noErrors();
});

test('sfx pitch option, random detune and polyphony limit', () => {
  const freqOf = (opts) => { fake.currentTime += 1; log.oscFreqs.length = 0; audio.sfx('ui', opts); return log.oscFreqs[0]; };
  const a = freqOf(), b = freqOf(), hi = freqOf({ pitch: 2 });
  assert.notEqual(a, b, 'repeats are detuned');
  assert.ok(Math.abs(a / 880 - 1) < 0.03, 'detune is slight');
  assert.ok(hi / a > 1.9 && hi / a < 2.1, 'pitch multiplies frequency');
  fake.currentTime += 1;
  const n0 = log.starts.length;
  for (let i = 0; i < 30; i++) audio.sfx('ui');
  assert.equal(log.starts.length - n0, 8, 'at most 8 simultaneous sfx');
  noErrors();
});

test('music generates for every mood and scale without errors', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const layers = {};
  for (const [i, mood] of MOODS.entries()) {
    const n0 = log.starts.length;
    audio.setMusic({ mood, tempo: 50 + i * 12, root: i, scale: SCALES[i], intensity: i / 7 });
    run(t, 12);
    const mine = log.starts.slice(n0);
    layers[mood] = { osc: mine.filter((n) => n.kind === 'osc').length, noise: mine.filter((n) => n.kind === 'src').length };
    assert.ok(layers[mood].osc > 10, `${mood} scheduled only ${layers[mood].osc} notes`);
    // Lookahead: nothing is scheduled absurdly far ahead of the clock.
    assert.ok(mine.every((n) => n.startT <= fake.currentTime + 0.35), `${mood} scheduled beyond the lookahead`);
  }
  assert.equal(layers.calm.noise, 0, 'calm at low intensity has no percussion');
  assert.ok(layers.tense.noise > 0 && layers.heroic.noise > 0 && layers.grim.noise > 0, 'driving moods have percussion');
  // Audible pitch range stays sane (bass C1 .. lead well under 4 kHz).
  for (const f of log.oscFreqs) assert.ok(f >= 20 && f <= 16000, `frequency ${f}`);
  audio.setMusic(null); // the mocked interval dies with this test; make the module drop its handle
  noErrors();
});

test('defaults, intensity, hidden tab, identical spec, stop', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (const spec of [{}, { mood: 'nope', tempo: 'fast', root: -40, scale: 7, intensity: NaN }, 'eerie', { mood: 'calm', tempo: 9999, root: 3.6 }]) {
    audio.setMusic(spec); run(t, 3);
  }
  noErrors();

  audio.setMusic({ mood: 'calm' }); run(t, 4);
  let n0 = log.starts.length; run(t, 6);
  assert.ok(log.starts.length > n0, 'calm music is being scheduled');
  assert.equal(log.starts.slice(n0).filter((n) => n.kind === 'src').length, 0);
  audio.setIntensity(1); audio.setIntensity(NaN); audio.setIntensity(7);
  run(t, 6); n0 = log.starts.length; run(t, 6);
  assert.ok(log.starts.slice(n0).some((n) => n.kind === 'src'), 'high intensity brings in percussion');

  const filters = log.created.filter;
  audio.setMusic({ mood: 'calm' }); // same spec: must not restart
  assert.equal(log.created.filter, filters);

  globalThis.document.hidden = true;
  n0 = log.starts.length; run(t, 5);
  assert.equal(log.starts.length, n0, 'no scheduling while hidden');
  globalThis.document.hidden = false;
  run(t, 3);
  assert.ok(log.starts.length > n0, 'resumes when visible');
  assert.ok(log.starts.slice(n0).length < 80, 'does not burst-schedule the backlog');

  audio.setVolume({ master: 2, music: -1, sfx: 'loud' }); audio.setVolume(); audio.setVolume({ master: 0.8, music: 0.25, sfx: 0.7 });
  audio.muted = true; assert.equal(audio.muted, true);
  audio.muted = false; assert.equal(audio.muted, false);

  audio.setMusic(null);
  n0 = log.starts.length; run(t, 3);
  assert.equal(log.starts.length, n0, 'nothing scheduled after stop');
  audio.setMusic(null);
  noErrors();
});

// ------------------------------------------------------------ composed music
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
const near = (a, b) => Math.abs(a - b) < 0.01;

test('written tunes: parsing keeps what is playable and drops the rest', async () => {
  const th = A.parseTheme('1/4 3/2 5/2 r/4 8/4');
  assert.deepEqual(th.notes.map((n) => [n.off, n.d, n.idx]), [[0, 4, 0], [4, 2, 2], [6, 2, 4], [12, 4, 7]]);
  assert.equal(th.len, 16);
  assert.equal(A.themeText(th), '1/4 3/2 5/2 r/4 8/4');
  assert.equal(A.parseTheme('1:4, 3:4 | 5:4 ... 99/4 -3/90')?.notes.length, 5, 'tolerates other separators, clamps step and length');
  assert.deepEqual(A.parseTheme('1/4 3/4 5/4 99/4').notes.at(-1).idx, 13);
  for (const junk of [null, 42, '', 'la la la', '1/4 2/4', 'r/16 r/16', '1/1 2/1 3/1 4/1']) assert.equal(A.parseTheme(junk), null, String(junk));
  assert.equal(A.parseTheme('1/8 2/8 3/8 4/8 5/8 6/8 7/8 8/8 9/8 10/8', 64).len, 64, 'cut at the longest allowed tune');
  assert.equal(A.parseTheme('1/8 2/8 3/8 4/8 5/8 6/8', 32).notes.length, 4);
  assert.equal(A.themeText(null), '');
  const { VOICE_KEYS } = await import('../src/engine/constants.js');
  assert.deepEqual(Object.keys(A.VOICES).sort(), [...VOICE_KEYS].sort(), 'the director is offered exactly the instruments that exist');
});

test('chords are fitted to the tune: tonic to open, then whatever holds its notes', () => {
  assert.deepEqual(A.fitChordsFor('1/4 3/4 5/4 8/4'), [0]);
  assert.deepEqual(A.fitChordsFor('1/4 3/4 5/4 3/4 4/4 6/4 8/4 6/4 5/4 7/4 9/4 7/4 1/16'), [0, 3, 4, 0]);
  assert.deepEqual(A.fitChordsFor('1/8 3/8 5/8 3/8 4/8 6/8 8/8 6/8', 7, 32), [0, 3], 'fast tempos fit one chord per two bars');
  assert.deepEqual(A.fitChordsFor('nonsense'), []);
});

test('every instrument set plays every mood without errors, and they do not sound alike', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const shape = {};
  for (const voice of Object.keys(A.VOICES)) {
    const n0 = log.starts.length, types = new Set();
    for (const [i, mood] of MOODS.entries()) { audio.setMusic({ mood, voice, root: i, scale: SCALES[i], seed: 'w' + voice, theme: '1/4 3/4 5/4 8/4 5/4 3/4 1/8' }); run(t, 6); }
    const mine = log.starts.slice(n0);
    for (const n of mine) if (n.kind === 'osc') types.add(n.type);
    assert.ok(mine.filter((n) => n.kind === 'osc').length > 60, `${voice} plays`);
    shape[voice] = `${[...types].sort().join('+')}:${Math.round(mine.length / 40)}`;
  }
  assert.ok(new Set(Object.values(shape)).size >= 5, `distinct timbres: ${JSON.stringify(shape)}`);
  for (const f of log.oscFreqs) assert.ok(f >= 4 && f <= 16000, `frequency ${f}`);
  audio.setMusic(null);
  noErrors();
});

test('the written tune is what the lead plays, in order, and a boss tune keeps coming back', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const theme = '1/4 3/4 5/4 8/4 5/4 3/4 1/8';              // C major from C5: 72 76 79 84 79 76 72
  const want = [72, 76, 79, 84, 79, 76, 72].map(mtof);
  const lead = (from) => log.oscFreqs.slice(from).filter((f) => f >= 500).filter((f, i, a) => i % 2 === 0 || !near(f, a[i - 1])); // bowed lead = two detuned oscillators per note
  let f0 = log.oscFreqs.length;
  audio.setMusic({ mood: 'calm', tempo: 120, root: 0, scale: 'major', voice: 'strings', theme, seed: 'a' });
  run(t, 9);
  const got = lead(f0).slice(0, want.length);
  assert.ok(got.length === want.length && got.every((f, i) => near(f, want[i])), `lead played ${got.map((f) => f.toFixed(0))}`);
  run(t, 40);
  const calmTop = lead(f0).filter((f) => near(f, mtof(84))).length;

  const filters = log.created.filter;
  audio.setMusic({ mood: 'calm', tempo: 120, root: 0, scale: 'major', voice: 'strings', theme, seed: 'a' });
  assert.equal(log.created.filter, filters, 'same score: not restarted');
  audio.setMusic({ mood: 'calm', tempo: 120, root: 0, scale: 'major', voice: 'strings', theme, seed: 'another world' });
  assert.ok(log.created.filter > filters, 'same settings in another world: a different piece');

  f0 = log.oscFreqs.length;
  audio.setMusic({ mood: 'calm', tempo: 120, root: 0, scale: 'major', voice: 'strings', theme, seed: 'a', insistent: true });
  run(t, 49);
  const bossTop = lead(f0).filter((f) => near(f, mtof(84))).length;
  assert.ok(bossTop > calmTop, `insistent returns to the tune more often (${bossTop} vs ${calmTop})`);

  // a tune written an octave up is brought down into the lead's register
  f0 = log.oscFreqs.length;
  audio.setMusic({ mood: 'calm', tempo: 120, root: 0, scale: 'major', voice: 'strings', theme: '8/4 10/4 12/4 14/4 12/4 10/4 8/8', seed: 'hi' });
  run(t, 9);
  assert.ok(near(lead(f0)[0], mtof(72)), 'dropped an octave');
  audio.setMusic(null);
  noErrors();
});

test('the validator keeps a world\'s score playable', async () => {
  const { normBible } = await import('../src/content/schema.js');
  const ctx = { theme: 't', goal: 'g', length: 3 };
  const ok = normBible({ music: { mood: 'grim', voice: 'bells', theme: '1/4 3/4 5/4 8/4 5/4 3/4 1/8', bossTheme: '1/2 1/2 2/2 1/2 3/4 1/4' } }, ctx).music;
  assert.equal(ok.voice, 'bells'); assert.equal(ok.theme, '1/4 3/4 5/4 8/4 5/4 3/4 1/8'); assert.equal(ok.bossTheme, '1/2 1/2 2/2 1/2 3/4 1/4');
  const bad = normBible({ music: { voice: 'kazoo', theme: 'da da dum', bossTheme: { notes: 1 } } }, ctx).music;
  assert.deepEqual([bad.voice, bad.theme, bad.bossTheme], ['', '', '']);
  const { normRegion } = await import('../src/content/schema.js');
  assert.equal(normRegion({ music: { mood: 'music box slowly' } }, { kind: 'caves' }).music.mood, '', 'a made-up region mood falls back to the world mood');
  assert.equal(normRegion({ music: { mood: 'grim' } }, { kind: 'caves' }).music.mood, 'grim');
  assert.equal(normBible({ music: { mood: 'spooky', scale: 'blues' } }, ctx).music.mood, 'mystic');
  const { MOOD_KEYS, SCALE_KEYS } = await import('../src/engine/constants.js');
  assert.deepEqual([MOOD_KEYS, SCALE_KEYS], [MOODS, SCALES]);
  const none = normBible({}, ctx).music;
  assert.deepEqual([none.voice, none.theme, none.bossTheme], ['', '', '']);
});

test('tunes written in bars are held to the bar line even when the composer miscounts', () => {
  const t = A.parseTheme('1/4 3/4 5/4 | 8/8 5/4 3/4 1/8 | 2/16 | 1/4 1/4', 64);
  assert.equal(t.len, 64);
  assert.deepEqual(t.notes.map((n) => [n.off, n.d]), [[0, 4], [4, 4], [8, 8], [16, 8], [24, 4], [28, 4], [32, 16], [48, 4], [52, 12]]);
  assert.equal(A.parseTheme('1/4 3/4 5/4 4/4 | 1/4 3/4 5/4 4/4 | 1/16 | 5/16 | 3/16 | 2/16', 64).len, 64, 'extra bars are dropped');
  assert.equal(A.parseTheme('1/4 3/4 5/4 4/4 | | 5/16 |', 64).len, 32, 'empty bars and a trailing bar line are ignored');
});
