// Procedural audio: synthesised sound effects + endless generative music.
// No assets, no dependencies. Everything is wrapped in try/catch because audio
// may be unavailable (sandboxed iframes, autoplay policy, headless tests).

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = (v, lo, hi, d) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : d);
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
const pick = (r, a) => a[Math.floor(r() * a.length)];
const mod = (a, n) => ((a % n) + n) % n;

function rng32(seed) { // mulberry32: small seeded PRNG so a given spec always yields the same "composition"
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- sfx table
// Each sfx is a list of layers: [wave, f0, f1, dur, vol, delay = 0, attack = 0.005].
// wave is an oscillator type, or 'lp' | 'bp' | 'hp' for filtered white noise.
// Frequency glides f0 -> f1 (Hz) over dur (s). Everything finishes within ~400 ms.
const FILT = { lp: 'lowpass', bp: 'bandpass', hp: 'highpass' };
const arp = (wave, freqs, gap, tail, vol) =>
  freqs.map((f, i) => [wave, f, f, i === freqs.length - 1 ? tail : gap * 1.6, vol, i * gap]);
const SFX = {
  step: [['lp', 520, 180, 0.06, 0.28]],
  hit: [['bp', 1300, 300, 0.1, 0.5], ['square', 190, 60, 0.1, 0.28]],
  crit: [['bp', 2600, 400, 0.14, 0.5], ['sawtooth', 320, 70, 0.16, 0.28], ['square', 1320, 1760, 0.14, 0.14, 0.04]],
  hurt: [['sawtooth', 260, 90, 0.2, 0.28], ['lp', 900, 200, 0.12, 0.3]],
  miss: [['hp', 3200, 900, 0.16, 0.22, 0, 0.05], ['sine', 720, 300, 0.13, 0.1]],
  die: [['sawtooth', 220, 40, 0.38, 0.28], ['lp', 700, 80, 0.38, 0.3], ['square', 110, 30, 0.3, 0.12, 0.06]],
  pickup: [['square', 660, 660, 0.06, 0.18], ['square', 990, 990, 0.11, 0.18, 0.06]],
  gold: [['triangle', 1568, 1568, 0.06, 0.26], ['triangle', 2093, 2093, 0.18, 0.26, 0.06], ['sine', 3136, 3136, 0.14, 0.09, 0.06]],
  equip: [['bp', 3000, 1500, 0.05, 0.3], ['triangle', 330, 440, 0.12, 0.3, 0.04], ['bp', 4200, 4200, 0.04, 0.2, 0.13]],
  heal: [['sine', 440, 880, 0.32, 0.28, 0, 0.06], ['triangle', 660, 1320, 0.3, 0.14, 0.07, 0.06]],
  levelup: [...arp('square', [523, 659, 784, 1047], 0.07, 0.19, 0.16), ...arp('triangle', [262, 330, 392, 523], 0.07, 0.19, 0.2)],
  door: [['lp', 320, 120, 0.12, 0.45], ['square', 90, 60, 0.14, 0.22, 0.08], ['sawtooth', 140, 185, 0.2, 0.08, 0, 0.05]],
  ui: [['square', 880, 880, 0.05, 0.14]],
  uiBack: [['square', 660, 440, 0.07, 0.14]],
  talk: [['square', 520, 560, 0.04, 0.09]],
  spell_fire: [['lp', 400, 2600, 0.32, 0.42, 0, 0.1], ['sawtooth', 120, 330, 0.28, 0.18, 0, 0.08]],
  spell_frost: [['hp', 6500, 3000, 0.25, 0.18], ['sine', 1760, 1320, 0.3, 0.2], ['triangle', 2637, 2093, 0.25, 0.12, 0.05]],
  spell_shock: [['square', 1400, 200, 0.07, 0.22], ['hp', 4000, 4000, 0.05, 0.3, 0.07], ['square', 1800, 150, 0.1, 0.2, 0.11], ['sawtooth', 90, 60, 0.2, 0.18]],
  spell_venom: [['sawtooth', 200, 130, 0.3, 0.16], ['bp', 700, 1800, 0.3, 0.3, 0, 0.08], ['sine', 300, 600, 0.08, 0.2, 0.1], ['sine', 380, 760, 0.08, 0.2, 0.21]],
  spell_arcane: [['sine', 400, 1600, 0.3, 0.24, 0, 0.05], ['triangle', 1600, 800, 0.3, 0.14, 0.03], ['sine', 2400, 2420, 0.25, 0.1, 0.1]],
  spell_phys: [['hp', 1500, 5000, 0.1, 0.25, 0, 0.06], ['bp', 900, 300, 0.1, 0.45, 0.1], ['square', 150, 70, 0.1, 0.28, 0.1]],
  shield: [['triangle', 330, 330, 0.32, 0.25], ['triangle', 495, 495, 0.3, 0.2, 0.03], ['bp', 2000, 2600, 0.2, 0.14, 0, 0.05]],
  stun: [['square', 900, 880, 0.06, 0.18], ['square', 1100, 1080, 0.06, 0.18, 0.09], ['square', 900, 880, 0.06, 0.18, 0.18], ['sine', 1400, 600, 0.32, 0.12]],
  summon: [['sine', 110, 440, 0.4, 0.3, 0, 0.15], ['lp', 200, 1800, 0.38, 0.25, 0, 0.2], ['triangle', 880, 1320, 0.15, 0.15, 0.25]],
  objective: [['triangle', 784, 784, 0.1, 0.25], ['triangle', 1175, 1175, 0.28, 0.25, 0.1], ['sine', 1568, 1568, 0.28, 0.1, 0.1]],
  twist: [['sawtooth', 110, 104, 0.4, 0.26, 0, 0.04], ['sawtooth', 155.6, 147, 0.4, 0.2, 0.02, 0.04], ['lp', 300, 100, 0.4, 0.25]], // tritone, sagging
  victory: [...arp('square', [523, 659, 784, 1047, 1319], 0.055, 0.18, 0.15), ...arp('triangle', [131, 196, 262, 330, 523], 0.055, 0.18, 0.22)],
  defeat: [...arp('triangle', [392, 370, 311, 262], 0.085, 0.14, 0.26), ['sawtooth', 98, 62, 0.4, 0.14, 0, 0.05]],
  spark: [['sine', 1200, 2400, 0.08, 0.2], ['sine', 1800, 3200, 0.08, 0.2, 0.07], ['triangle', 2400, 4200, 0.12, 0.18, 0.14], ['hp', 7000, 9000, 0.22, 0.08]],
};

// --------------------------------------------------------------- music data
const SCALES = {
  minor: [0, 2, 3, 5, 7, 8, 10], major: [0, 2, 4, 5, 7, 9, 11], dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10], lydian: [0, 2, 4, 6, 7, 9, 11], pentatonic: [0, 2, 4, 7, 9],
  harmonic_minor: [0, 2, 3, 5, 7, 8, 11], whole_tone: [0, 2, 4, 6, 8, 10],
};
// Chord progressions as 0-based scale degrees (triads are built by stacking scale thirds).
const PROGS = {
  minor: [[0, 5, 2, 6], [0, 3, 5, 4], [0, 6, 5, 6], [0, 3, 0, 4]],
  major: [[0, 4, 5, 3], [0, 3, 4, 0], [0, 5, 3, 4], [0, 2, 3, 4]],
  dorian: [[0, 3, 0, 3], [0, 2, 3, 0], [0, 6, 3, 0]],
  phrygian: [[0, 1, 0, 6], [0, 1, 2, 1]],
  lydian: [[0, 1, 0, 4], [0, 1, 5, 0]],
  pentatonic: [[0, 3, 2, 0], [0, 2, 3, 4]],
  harmonic_minor: [[0, 3, 4, 0], [0, 5, 3, 4], [0, 4, 0, 4]],
  whole_tone: [[0, 1, 0, 2], [0, 2, 1, 0]],
};
// Per-mood timbre: pad/lead/bass oscillators, filter cutoff (Hz), pad detune (cents), pad & lead register
// (MIDI), melody density (0..1), note lengths (16ths), gate (legato<->staccato), reverb send, defaults.
const MOODS = {
  calm:       { pad: 'triangle', lead: 'triangle', bass: 'sine', cut: 1500, det: 5, padReg: 57, leadReg: 72, dens: 0.55, durs: [4, 4, 8, 8, 12], gate: 0.9, wet: 0.35, padVol: 0.13, sev: 1, tempo: 72, scale: 'major', int: 0.2 },
  eerie:      { pad: 'sawtooth', lead: 'sine', bass: 'sine', cut: 650, det: 16, padReg: 55, leadReg: 79, dens: 0.4, durs: [8, 12, 16], gate: 1, wet: 0.55, padVol: 0.08, tempo: 58, scale: 'whole_tone', int: 0.3 },
  tense:      { pad: 'sawtooth', lead: 'square', bass: 'triangle', cut: 1100, det: 9, padReg: 53, leadReg: 67, dens: 0.7, durs: [2, 2, 4, 4], gate: 0.6, wet: 0.2, padVol: 0.07, perc: 1, tempo: 112, scale: 'harmonic_minor', int: 0.7 },
  heroic:     { pad: 'sawtooth', lead: 'square', bass: 'triangle', cut: 2300, det: 7, padReg: 57, leadReg: 72, dens: 0.75, durs: [2, 4, 4, 8], gate: 0.8, wet: 0.25, padVol: 0.07, perc: 1, tempo: 116, scale: 'major', int: 0.7 },
  melancholy: { pad: 'triangle', lead: 'sine', bass: 'sine', cut: 1200, det: 6, padReg: 55, leadReg: 69, dens: 0.5, durs: [4, 8, 8, 12], gate: 1, wet: 0.45, padVol: 0.13, sev: 1, tempo: 62, scale: 'minor', int: 0.2 },
  mystic:     { pad: 'sine', lead: 'triangle', bass: 'sine', cut: 1900, det: 10, padReg: 60, leadReg: 76, dens: 0.55, durs: [2, 4, 6, 8], gate: 0.9, wet: 0.6, padVol: 0.15, sev: 1, tempo: 70, scale: 'lydian', int: 0.3 },
  grim:       { pad: 'sawtooth', lead: 'triangle', bass: 'sawtooth', cut: 520, det: 8, padReg: 48, leadReg: 60, dens: 0.5, durs: [4, 8, 8, 12], gate: 1, wet: 0.3, padVol: 0.1, perc: 1, tempo: 64, scale: 'phrygian', int: 0.6 },
  whimsical:  { pad: 'triangle', lead: 'square', bass: 'triangle', cut: 2600, det: 4, padReg: 60, leadReg: 76, dens: 0.8, durs: [2, 2, 2, 4], gate: 0.45, wet: 0.25, padVol: 0.1, tempo: 108, scale: 'major', int: 0.3 },
};

// Instrument sets. The mood decides how the music moves (tempo, density, register); the voice
// decides what it is played on. Each names a lead and a pad renderer below, plus a bass wave.
export const VOICES = {
  chip:    { lead: 'chip',   pad: 'arp',   bass: 'triangle', wet: 0.08, cut: 1.7 },
  bells:   { lead: 'bell',   pad: 'soft',  bass: 'sine',     wet: 0.6,  cut: 1.4 },
  strings: { lead: 'bowed',  pad: 'saw',   bass: 'sawtooth', wet: 0.4,  cut: 0.9 },
  flute:   { lead: 'breath', pad: 'soft',  bass: 'sine',     wet: 0.45, cut: 1.1 },
  pluck:   { lead: 'pluck',  pad: 'harp',  bass: 'triangle', wet: 0.3,  cut: 1.3 },
  organ:   { lead: 'organ',  pad: 'organ', bass: 'sine',     wet: 0.5,  cut: 1.0 },
  drone:   { lead: 'reed',   pad: 'drone', bass: 'sawtooth', wet: 0.5,  cut: 0.6 },
};

// A written tune: "step/length" tokens separated by spaces. step counts notes of the scale upward
// from 1 = the tonic (r = rest); length is in 16th notes. Returns { notes: [{ off, d, idx }], len }
// padded to whole bars, or null if there is not enough of a tune to play.
// Bars may be marked with "|": each bar is then held to exactly 16 (a long bar is cut, a short
// one rings on), so a composer who miscounts still gets every bar starting on the beat.
export function parseTheme(text, maxLen = 64) {
  if (typeof text !== 'string') return null;
  const notes = []; let off = 0;
  const barred = text.includes('|');
  for (const bar of barred ? text.split('|') : [text]) {
    const start = off, end = barred ? start + 16 : maxLen;
    if (start >= maxLen) break;
    let any = false;
    for (const m of bar.matchAll(/(r|-?\d+)\s*[\/:]\s*(\d+)/gi)) {
      let d = clamp(parseInt(m[2], 10) || 1, 1, 16);
      if (off >= end || (!barred && off + d > end)) break;
      d = Math.min(d, end - off); any = true;
      if (m[1].toLowerCase() !== 'r') notes.push({ off, d, idx: clamp(parseInt(m[1], 10), 1, 14) - 1 });
      off += d;
    }
    if (barred && any) { const last = notes[notes.length - 1]; if (last && last.off >= start && last.off + last.d === off) last.d += end - off; off = end; }
  }
  if (notes.length < 4 || off < 16) return null;
  return { notes, len: Math.ceil(off / 16) * 16 };
}
export const themeText = (th) => { // canonical form, for saving and for telling two tunes apart
  if (!th) return '';
  const out = []; let at = 0;
  for (const n of th.notes) { if (n.off > at) out.push(`r/${n.off - at}`); out.push(`${n.idx + 1}/${n.d}`); at = n.off + n.d; }
  return out.join(' ');
};

export const fitChordsFor = (text, scaleLen = 7, unit = 16) => { const th = parseTheme(text); return th ? fitChords(th, scaleLen, unit) : []; };

// -------------------------------------------------------------------- state
const LOOKAHEAD = 0.3, TICK_MS = 100, MAX_SFX = 8;
let ctx = null, master, musicBus, sfxBus, reverbIn, noiseBuf, outNode;
let live = [];                 // end times of sounding sfx (polyphony limit)
let track = null, wanted = null, timer = null;
const vol = { master: 0.8, music: 0.25, sfx: 0.7 };
const inten = { cur: 0.2, target: 0.2 };
let muted = false;

const glide = (param, v) => param.setTargetAtTime(v, ctx.currentTime, 0.03); // click-free param change
function applyVolume() {
  if (!ctx) return;
  glide(master.gain, muted ? 0 : vol.master);
  glide(musicBus.gain, vol.music);
  glide(sfxBus.gain, vol.sfx);
}

function build() {
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  const c = new AC();
  const gain = (v) => { const g = c.createGain(); g.gain.setValueAtTime(v, c.currentTime); return g; };
  const comp = c.createDynamicsCompressor(); // safety limiter so stacked sfx never clip
  master = gain(muted ? 0 : vol.master); musicBus = gain(vol.music); sfxBus = gain(vol.sfx);
  musicBus.connect(master); sfxBus.connect(master); master.connect(comp); comp.connect(c.destination);
  outNode = comp;
  // "Reverb": two damped feedback delays with unrelated times, enough to suggest a room.
  reverbIn = gain(1);
  const wet = gain(0.5); wet.connect(master);
  for (const [time, fb] of [[0.23, 0.38], [0.37, 0.45]]) {
    const d = c.createDelay(1), damp = c.createBiquadFilter(), f = gain(fb);
    d.delayTime.setValueAtTime(time, c.currentTime);
    damp.type = 'lowpass'; damp.frequency.setValueAtTime(2200, c.currentTime);
    reverbIn.connect(d); d.connect(damp); damp.connect(f); f.connect(d); damp.connect(wet);
  }
  const sfxSend = gain(0.15); sfxBus.connect(sfxSend); sfxSend.connect(reverbIn);
  noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate); // 1 s of white noise, looped
  const data = noiseBuf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  ctx = c;
}

// ---------------------------------------------------------- synth primitives
const hz = (f) => clamp(f, 20, 16000);
function decayEnv(g, t, dur, v, atk) { // percussive: quick attack, exponential decay (never to 0: exp ramps need > 0)
  const a = Math.min(atk, dur * 0.5);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(Math.max(v, 0.0002), t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
}
function tone(dest, t, type, f0, f1, dur, v, atk = 0.005) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(hz(f0), t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(hz(f1), t + dur);
  decayEnv(g, t, dur, v, atk);
  o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.02);
}
function noise(dest, t, ftype, f0, f1, dur, v, atk = 0.004) {
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  s.buffer = noiseBuf; s.loop = true;
  f.type = ftype; f.Q.setValueAtTime(ftype === 'bandpass' ? 1.2 : 0.7, t);
  f.frequency.setValueAtTime(hz(f0), t);
  if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(hz(f1), t + dur);
  decayEnv(g, t, dur, v, atk);
  s.connect(f); f.connect(g); g.connect(dest); s.start(t, Math.random() * 0.9); s.stop(t + dur + 0.02);
}
// Sustained musical note: linear attack -> sustain -> linear release to exactly 0 before stopping (no clicks).
function note(dest, type, midi, t, dur, v, atk, rel, sus = 0.8, det = 0, vib = 0) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(mtof(midi), t);
  o.detune.setValueAtTime(det, t);
  if (vib && dur > 0.25) { // vibrato that blooms after the attack, as a player would add it
    const l = ctx.createOscillator(), lg = ctx.createGain();
    l.frequency.setValueAtTime(5.4, t); lg.gain.setValueAtTime(0, t); lg.gain.linearRampToValueAtTime(vib, t + Math.min(0.3, dur * 0.6));
    l.connect(lg); lg.connect(o.detune); l.start(t); l.stop(t + dur + rel + 0.03);
  }
  atk = Math.min(atk, dur * 0.5);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(v, t + atk);
  g.gain.linearRampToValueAtTime(v * sus, t + dur);
  g.gain.linearRampToValueAtTime(0, t + dur + rel);
  o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + rel + 0.03);
}

// ------------------------------------------------------------- instruments
// v is the mood's lead level for a plain sine/triangle; each instrument scales it to sit at the same loudness.
function playLead(tr, midi, t, dur, v, short) {
  const d = tr.filt, f = mtof(midi);
  switch (tr.voice?.lead) {
    case 'chip': note(d, 'square', midi, t, dur * 0.85, v * 0.42, 0.004, 0.03, 0.7); break;
    case 'bell': { const len = Math.max(dur, 1.1); tone(d, t, 'sine', f, f, len, v * 1.1, 0.004); tone(d, t, 'sine', f * 2.76, f * 2.76, len * 0.45, v * 0.3, 0.003); tone(d, t, 'sine', f * 5.4, f * 5.4, len * 0.2, v * 0.12, 0.002); break; }
    case 'bowed': for (const det of [-7, 7]) note(d, 'sawtooth', midi, t, dur, v * 0.3, Math.min(0.09, dur * 0.4), 0.22, 0.9, det, 12); break;
    case 'breath': note(d, 'sine', midi, t, dur, v, 0.05, 0.15, 0.85, 0, 14); note(d, 'triangle', midi + 12, t, dur, v * 0.16, 0.05, 0.12, 0.6); noise(d, t, 'bandpass', f * 2, f * 2, 0.09, v * 0.5, 0.01); break;
    case 'pluck': tone(d, t, 'triangle', f, f, Math.max(dur, 0.55), v * 1.2, 0.003); tone(d, t, 'sawtooth', f, f, 0.1, v * 0.22, 0.002); break;
    case 'organ': [[0, 1], [12, 0.5], [19, 0.28], [24, 0.18]].forEach(([up, lv]) => note(d, 'sine', midi + up, t, dur, v * 0.6 * lv, 0.02, 0.07, 1)); break;
    case 'reed': note(d, 'sawtooth', midi - 12, t, dur, v * 0.34, Math.min(0.12, dur * 0.4), 0.3, 0.9, 0, 8); note(d, 'square', midi - 12, t, dur, v * 0.12, 0.1, 0.3, 0.9); break;
    default: { const m = tr.m; note(d, m.lead, midi, t, dur, m.lead === 'square' ? v * 0.44 : v, short ? 0.008 : 0.03, 0.3, 0.5); }
  }
}
function playChord(tr, voicing, t, dur) {
  const m = tr.m, d = tr.filt, sd = tr.stepDur, atk = Math.min(1.2, dur * 0.3);
  switch (tr.voice?.pad) {
    case 'arp': { // chiptune: the chord is spelled out as a running arpeggio
      const up = [...voicing].sort((a, b) => a - b), n = Math.round(dur / sd / 2);
      for (let k = 0; k < n; k++) note(d, 'square', up[k % up.length] + (Math.floor(k / up.length) % 2 ? 12 : 0), t + k * sd * 2, sd * 1.5, 0.03, 0.004, 0.03, 0.6);
      break;
    }
    case 'soft': for (const n of voicing) note(d, 'triangle', n, t, dur, m.padVol * 0.9, atk, 1.4, 0.85); break;
    case 'saw': for (const n of voicing) for (const sign of [-1, 1]) note(d, 'sawtooth', n, t, dur, 0.055, atk, 1.4, 0.85, sign * 9); break;
    case 'harp': { // rolled chord, struck again halfway through
      const up = [...voicing].sort((a, b) => a - b);
      for (const at of dur > sd * 12 ? [0, dur / 2] : [0]) up.forEach((n, i) => tone(d, t + at + i * 0.07, 'triangle', mtof(n), mtof(n), Math.min(2.4, dur * 0.7), m.padVol * 1.1, 0.004));
      break;
    }
    case 'organ': for (const n of voicing) { note(d, 'sine', n, t, dur, m.padVol * 0.7, 0.08, 0.5, 1); note(d, 'sine', n + 12, t, dur, m.padVol * 0.25, 0.08, 0.5, 1); } break;
    case 'drone': { // root and fifth only, low and beating
      const root = Math.min(...voicing) - 12;
      for (const n of [root, root + 7]) for (const sign of [-1, 1]) note(d, 'sawtooth', n, t, dur, 0.06, Math.min(2, dur * 0.4), 1.8, 0.9, sign * 14);
      break;
    }
    default: for (const n of voicing) for (const sign of [-1, 1]) note(d, m.pad, n, t, dur, m.padVol, atk, 1.4, 0.85, sign * m.det);
  }
}

// -------------------------------------------------------------------- music
function parseSpec(s) {
  const mood = Object.hasOwn(MOODS, s.mood) ? s.mood : 'calm', m = MOODS[mood];
  return {
    mood, m,
    tempo: num(s.tempo, 50, 140, m.tempo),
    root: typeof s.root === 'number' && Number.isFinite(s.root) ? mod(Math.round(s.root), 12) : 0,
    scale: Object.hasOwn(SCALES, s.scale) ? s.scale : m.scale,
    intensity: num(s.intensity, 0, 1, null),
    voiceKey: Object.hasOwn(VOICES, s.voice) ? s.voice : '',
    theme: parseTheme(s.theme), insistent: !!s.insistent,
    seed: typeof s.seed === 'string' ? s.seed.slice(0, 40) : '',
  };
}

// The chord (scale degree) that best carries a stretch of a written tune: whichever triad holds the
// most of its notes by length, leaning toward the tonic so the tune sounds at home when it starts.
function fitChords(theme, n, unit) {
  const out = [];
  for (let u = 0; u * unit < theme.len; u++) {
    let best = 0, bs = -1;
    for (let deg = 0; deg < n; deg++) {
      let sc = deg === 0 ? (u === 0 ? 3 : 0.6) : deg === 3 % n || deg === 4 % n ? 0.3 : 0;
      for (const nt of theme.notes) {
        if (nt.off < u * unit || nt.off >= (u + 1) * unit) continue;
        const rel = mod(nt.idx - deg, n);
        if (rel === 0 || rel === 2 || rel === 4) sc += nt.d * (nt.off % 8 === 0 ? 1.5 : 1);
      }
      if (sc > bs) { bs = sc; best = deg; }
    }
    out.push(best);
  }
  return out;
}

function makeTrack(p, key, now) {
  const m = p.m, out = ctx.createGain(), filt = ctx.createBiquadFilter(), send = ctx.createGain();
  out.gain.setValueAtTime(0, now);
  out.gain.setTargetAtTime(1, now, 0.5);            // ~2 s fade-in (crossfades with the outgoing track)
  const voice = VOICES[p.voiceKey] || null, cut = m.cut * (voice ? voice.cut : 1);
  filt.type = 'lowpass'; filt.frequency.setValueAtTime(cut, now);
  send.gain.setValueAtTime(voice ? (m.wet + voice.wet) / 2 : m.wet, now);
  filt.connect(out); out.connect(musicBus); out.connect(send); send.connect(reverbIn);
  let seed = 7;
  for (const ch of key) seed = (Math.imul(seed, 31) + ch.charCodeAt(0)) | 0;
  const scale = SCALES[p.scale], chordSteps = (p.tempo >= 96 ? 2 : 1) * 16;
  // a tune written mostly above the octave is brought down so the lead stays in its register
  let theme = p.theme;
  if (theme) {
    const mean = theme.notes.reduce((a, nt) => a + nt.idx * nt.d, 0) / theme.notes.reduce((a, nt) => a + nt.d, 0);
    const drop = mean > scale.length + 1 ? scale.length : 0, len = Math.ceil(theme.len / chordSteps) * chordSteps;
    theme = { len, notes: theme.notes.map((nt) => ({ ...nt, idx: Math.max(0, nt.idx - drop) })) };
    theme.chords = fitChords(theme, scale.length, chordSteps);
  }
  return {
    voice, cut, theme, insistent: p.insistent, phraseN: 0,
    key, m, out, filt, send, scale, root: p.root, progs: PROGS[p.scale], rng: rng32(seed),
    stepDur: 15 / p.tempo,                          // one step = a 16th note
    chordSteps,                                     // fast tempos hold each chord for two bars
    step: 0, nextT: now + 0.08, padEnd: 0, center: m.padReg, seq: [], prog: null, reps: 0,
    leadBase: m.leadReg - mod(m.leadReg - p.root, 12), // tonic at/below the lead register
    notes: new Map(), nextPhrase: 16, melPos: Math.floor(scale.length * 0.75), motif: null,
  };
}

function fadeOut(tr) {
  if (!tr) return;
  tr.out.gain.setTargetAtTime(0, ctx.currentTime, 0.5);
  const t = setTimeout(() => { try { tr.out.disconnect(); tr.send.disconnect(); } catch { /* gone */ } }, 4000);
  t.unref?.();
}

// Chord degree sounding at a step. The progression list grows lazily; each progression
// is played 2-3 times before another is drawn, so harmony changes slowly but does change.
function chordAt(tr, step) {
  const i = Math.floor(step / tr.chordSteps);
  while (tr.seq.length <= i) {
    if (!tr.prog || --tr.reps <= 0) { tr.prog = pick(tr.rng, tr.progs); tr.reps = 2 + Math.floor(tr.rng() * 2); }
    tr.seq.push(...tr.prog);
  }
  return tr.seq[i] % tr.scale.length;
}
const degSemi = (tr, idx) => { // scale-degree index (may exceed one octave) -> semitones above the tonic
  const n = tr.scale.length;
  return 12 * Math.floor(idx / n) + tr.scale[mod(idx, n)];
};
function snapToChord(tr, idx, deg) { // nearest scale index that is a chord tone (root/third/fifth)
  for (const d of [0, -1, 1, -2, 2]) if (mod(idx + d - deg, tr.scale.length) % 2 === 0 && mod(idx + d - deg, tr.scale.length) <= 4) return idx + d;
  return idx;
}

function playPad(tr, deg, t, dur) {
  const m = tr.m, tones = [0, 2, 4];
  if (m.sev) tones.push(6);
  // Voice leading: put every chord tone in the octave nearest the previous voicing's centre,
  // so successive chords move by small steps instead of jumping in parallel.
  const voicing = tones.map((k) => {
    const pc = mod(tr.root + degSemi(tr, deg + k), 12);
    return pc + 12 * Math.round((tr.center - pc) / 12);
  });
  tr.center = clamp(voicing.reduce((a, b) => a + b, 0) / voicing.length, m.padReg - 3, m.padReg + 3);
  playChord(tr, voicing, t, dur);
}

// State the written tune, starting at `start` (a chord boundary), over chords fitted to it.
function playTheme(tr, start) {
  const th = tr.theme, i0 = start / tr.chordSteps;
  chordAt(tr, start + th.len);                      // make sure the progression list reaches past the tune
  th.chords.forEach((deg, k) => { tr.seq[i0 + k] = deg; });
  for (const nt of th.notes) tr.notes.set(start + nt.off, { idx: nt.idx, d: nt.d });
  tr.melPos = th.notes[th.notes.length - 1].idx;
  tr.motif = null;                                  // the answer that follows is freshly made, not a repeat of an old one
  tr.nextPhrase = start + th.len + (tr.insistent ? 0 : 4 * pick(tr.rng, [1, 2, 2, 4]));
}

// Compose one melodic phrase starting at `start` (a beat boundary) and queue its notes.
function newPhrase(tr, start) {
  const r = tr.rng, m = tr.m, n = tr.scale.length, span = Math.round(n * 1.5); // ~1.5 octaves
  const dens = clamp(m.dens * (0.75 + 0.5 * inten.cur), 0.15, 0.95);
  let motif = tr.motif;
  if (!motif || r() > 0.45) {                       // otherwise repeat the last motif (re-anchored below => a sequence)
    const len = pick(r, [8, 12, 16, 16, 24, 32]);   // varied phrase lengths, in 16ths
    motif = tr.motif = { len, notes: [] };
    for (let off = 0, rel = 0; off < len;) {
      const d = Math.min(pick(r, m.durs), len - off);
      if (!motif.notes.length || r() < dens) motif.notes.push({ off, d, rel }); // else: a rest
      rel += pick(r, [-2, -1, -1, -1, 1, 1, 1, 2, 0]); // mostly stepwise random walk
      off += d;
    }
  }
  // Pull the starting point back toward the middle of the range so the walk does not hug an edge.
  const home = Math.round((tr.melPos + span / 2) / 2);
  const anchor = snapToChord(tr, home, chordAt(tr, start));
  motif.notes.forEach((nt, i) => {
    const at = start + nt.off, last = i === motif.notes.length - 1;
    let idx = anchor + nt.rel;
    if (at % 8 === 0 || last) idx = snapToChord(tr, idx, chordAt(tr, at)); // strong beats & cadences land on chord tones
    idx = clamp(idx, 0, span);
    tr.notes.set(at, { idx, d: last ? Math.max(nt.d, 4) : nt.d });
    tr.melPos = idx;
  });
  tr.nextPhrase = start + motif.len + 4 * pick(r, [1, 1, 2, 2, 3, 4]); // breathe for 1-4 beats
}

function schedStep(tr, step, t) {
  const m = tr.m, pos = step % 16, sd = tr.stepDur, I = inten.cur;
  // Melody first: a written tune brings its own chords, which the pad below must pick up.
  // With a written tune: tune, a made-up answer, tune again... (a boss tune just keeps coming back).
  if (step >= tr.nextPhrase && pos % 4 === 0) {
    const turn = tr.theme && (tr.insistent ? tr.phraseN % 3 !== 2 : tr.phraseN % 2 === 0);
    if (!turn) { newPhrase(tr, step); tr.phraseN++; }
    else if (step % tr.chordSteps === 0) { playTheme(tr, step); tr.phraseN++; } // else wait for the bar line
  }
  const deg = chordAt(tr, step);
  // Pad: new chord at each chord boundary (or immediately after a start/resync gap).
  if (step % tr.chordSteps === 0 || t >= tr.padEnd) {
    const dur = (tr.chordSteps - (step % tr.chordSteps)) * sd;
    tr.padEnd = t + dur - 0.001;
    playPad(tr, deg, t, dur);
  }
  // Bass: chord root on the downbeat, root or fifth mid-bar.
  if (pos === 0 || (pos === 8 && (I > 0.4 || tr.rng() < 0.4))) {
    const k = pos === 8 && tr.rng() < 0.4 ? 4 : 0;
    const pc = mod(tr.root + degSemi(tr, deg + k), 12);
    const bw = tr.voice ? tr.voice.bass : m.bass;
    note(tr.out, bw, (pc > 7 ? 24 : 36) + pc, t, sd * (pos ? 3 : 6), bw === 'sawtooth' ? 0.1 : 0.3, 0.03, 0.25, 0.6);
  }
  // Melody.
  const nt = tr.notes.get(step);
  if (nt) {
    tr.notes.delete(step);
    playLead(tr, tr.leadBase + degSemi(tr, nt.idx), t, nt.d * sd * m.gate, 0.16 * (0.8 + 0.4 * I), m.gate < 0.7);
  }
  // Percussion: soft noise pulse, only for driving moods or high intensity.
  if (m.perc || I > 0.5 || tr.insistent) {
    const lv = 0.1 + 0.3 * I;
    if (pos % 8 === 0) noise(tr.out, t, 'lowpass', 160, 60, 0.18, lv * 3);
    else if (pos % 4 === 0) noise(tr.out, t, 'bandpass', 1700, 1200, 0.08, lv * 0.7);
    else if (pos % 2 === 0 && I > 0.6) noise(tr.out, t, 'highpass', 7000, 7000, 0.03, lv * 0.3);
  }
}

function tick() {
  try {
    if (!ctx || !track || (typeof document !== 'undefined' && document.hidden)) return;
    const now = ctx.currentTime, tr = track;
    inten.cur += (inten.target - inten.cur) * 0.1;  // smooth intensity changes (~1 s)
    tr.filt.frequency.setTargetAtTime(tr.cut * (0.75 + 0.7 * inten.cur), now, 0.3);
    if (tr.nextT < now) tr.nextT = now + 0.05;      // tab was hidden / timer throttled: skip ahead, don't burst
    while (tr.nextT < now + LOOKAHEAD) {
      schedStep(tr, tr.step, tr.nextT);
      tr.step++;
      tr.nextT += tr.stepDur;
    }
  } catch { /* never let audio break the game loop */ }
}

function startMusic(spec) {
  if (!spec) {
    fadeOut(track); track = null;
    if (timer) { clearInterval(timer); timer = null; }
    return;
  }
  const p = parseSpec(spec), key = [p.mood, p.tempo, p.root, p.scale, p.voiceKey, themeText(p.theme), p.insistent ? 'b' : '', p.seed].join('|');
  const same = track && track.key === key;
  if (p.intensity !== null) inten.target = p.intensity;
  else if (!same) inten.target = p.m.int;
  if (same) return;                                 // already playing this: don't restart
  fadeOut(track);
  track = makeTrack(p, key, ctx.currentTime);
  if (!timer) { timer = setInterval(tick, TICK_MS); timer.unref?.(); }
  tick();
}

// ---------------------------------------------------------------------- api
export const audio = {
  /** Call from a user gesture. Creates the AudioContext lazily; safe to call repeatedly; never throws. */
  init() {
    try {
      if (!ctx) { build(); if (wanted) startMusic(wanted); }
      if (ctx.state === 'suspended') ctx.resume()?.catch?.(() => {});
    } catch { ctx = ctx || null; }
  },
  /** One-shot effect. opts.pitch multiplies frequency. Unknown names / calls before init are ignored. */
  sfx(name, opts) {
    try {
      if (!ctx || typeof name !== 'string' || !Object.hasOwn(SFX, name)) return;
      const now = ctx.currentTime;
      live = live.filter((end) => end > now);
      if (live.length >= MAX_SFX) return;
      const p = num(opts?.pitch, 0.25, 4, 1) * 2 ** ((Math.random() - 0.5) * 0.05); // +-30 cents of variation
      let end = 0;
      for (const [w, f0, f1, dur, v, dly = 0, atk = 0.005] of SFX[name]) {
        const t = now + 0.005 + dly;
        if (FILT[w]) noise(sfxBus, t, FILT[w], f0 * p, f1 * p, dur, v, atk);
        else tone(sfxBus, t, w, f0 * p, f1 * p, dur, v, atk);
        end = Math.max(end, t + dur);
      }
      live.push(end);
    } catch { /* ignore */ }
  },
  /** Start/replace the generative music (crossfades ~2 s); null stops. Before init the spec is remembered.
   *  spec: { mood, tempo, root, scale, intensity, voice, theme, insistent, seed }. `theme` is a written tune
   *  (see parseTheme) stated between generated answers; `insistent` (boss music) keeps returning to it. */
  setMusic(spec) {
    try {
      if (typeof spec === 'string') spec = { mood: spec };
      wanted = spec && typeof spec === 'object' ? spec : null;
      if (ctx) startMusic(wanted);
    } catch { /* ignore */ }
  },
  /** Smoothly change intensity (0..1) without restarting, e.g. when combat starts or ends. */
  setIntensity(x) { inten.target = num(x, 0, 1, inten.target); },
  setVolume(v) {
    try {
      for (const k of ['master', 'music', 'sfx']) vol[k] = num(v?.[k], 0, 1, vol[k]);
      applyVolume();
    } catch { /* ignore */ }
  },
  /** A MediaStream of everything the game plays (for recording). Call after init(). */
  tap() { try { const d = ctx.createMediaStreamDestination(); outNode.connect(d); return d.stream; } catch { return null; } },
  get muted() { return muted; },
  set muted(v) { muted = !!v; try { applyVolume(); } catch { /* ignore */ } },
};
