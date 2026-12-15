// The trailer, rendered from the real thing: the game's engine, renderer and synthesiser play
// worlds that Claude generated (video/worlds/*.json), a bot holds the controller, and this file
// is the camera, the cut and the title cards. Everything is drawn onto one 1920x1080 canvas and
// recorded in real time (see video/record.mjs).
import { Art } from '../../src/render/art.js';
import { Renderer } from '../../src/render/renderer.js';
import { audio, parseTheme } from '../../src/audio.js';
import { makeGame, playTurn } from '../play.mjs';

const W = 1920, H = 1080, INK = '#efe6d0', DIM = '#9a93a8', BG = '#0b0a12';
const out = document.getElementById('out'), g = out.getContext('2d');
g.imageSmoothingEnabled = false;
const Q = new URLSearchParams(location.search);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const ease = (t) => { t = clamp(t, 0, 1); return 1 - (1 - t) ** 3; };

// ------------------------------------------------------------- pixel text
// Text is set small in a bitmap-friendly face, thresholded to hard pixels, then scaled up by a
// whole number, so lettering has the same grain as the sprites.
const textCache = new Map(), LH = 18, FONT = 'bold 14px Menlo, Monaco, monospace';
const U = (s) => Math.max(2, Math.round(s * 0.72)); // sizes below are in the old 13px-tall units
function pixelText(str, color) {
  const key = color + '|' + str; let c = textCache.get(key); if (c) return c;
  const m = document.createElement('canvas').getContext('2d'); m.font = FONT;
  const w = Math.max(1, Math.ceil(m.measureText(str).width) + 2);
  c = document.createElement('canvas'); c.width = w; c.height = LH;
  const x = c.getContext('2d'); x.font = m.font; x.textBaseline = 'top'; x.fillStyle = '#fff'; x.fillText(str, 1, 1);
  const img = x.getImageData(0, 0, w, LH), d = img.data, r = parseInt(color.slice(1, 3), 16), gg = parseInt(color.slice(3, 5), 16), b = parseInt(color.slice(5, 7), 16);
  for (let i = 0; i < d.length; i += 4) { const on = d[i + 3] > 128; d[i] = r; d[i + 1] = gg; d[i + 2] = b; d[i + 3] = on ? 255 : 0; }
  x.putImageData(img, 0, 0); textCache.set(key, c); return c;
}
const textW = (str, s) => pixelText(str, '#ffffff').width * U(s);
// align: 0 left, 0.5 centre, 1 right. Returns the width drawn.
function text(str, x, y, s, color = INK, align = 0, alpha = 1, shadow = true) {
  if (!str) return 0;
  s = U(s);
  const c = pixelText(str, color), w = c.width * s, dx = Math.round(x - w * align);
  g.globalAlpha = alpha;
  if (shadow) g.drawImage(pixelText(str, '#07060b'), dx + s, Math.round(y) + s, w, c.height * s);
  g.drawImage(c, dx, Math.round(y), w, c.height * s);
  g.globalAlpha = 1; return w;
}
function wrap(str, s, maxW) { const lines = []; let cur = ''; for (const word of str.split(' ')) { const t = cur ? cur + ' ' + word : word; if (textW(t, s) > maxW && cur) { lines.push(cur); cur = word; } else cur = t; } if (cur) lines.push(cur); return lines; }
function panel(x, y, w, h, alpha = 0.82, border = 'rgba(239,230,208,.22)') { g.fillStyle = `rgba(11,10,18,${alpha})`; g.fillRect(x, y, w, h); g.strokeStyle = border; g.lineWidth = 3; g.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3); }
// a title card: big line with a dark band behind it, upper third (the bottom 15% stays free of text)
function card(str, t, dur, accent = '#e9a44c', y = 150, s = 9) {
  const a = Math.min(ease(t / 0.18), ease((dur - t) / 0.25)); if (a <= 0) return;
  const w = textW(str, s), pad = 44, slide = (1 - ease(t / 0.22)) * 40;
  g.globalAlpha = a * 0.86; g.fillStyle = '#0b0a12'; g.fillRect(W / 2 - w / 2 - pad, y - 26 + slide, w + pad * 2, LH * U(s) + 52); g.globalAlpha = a;
  g.fillStyle = accent; g.fillRect(W / 2 - w / 2 - pad, y - 26 + slide, 12, LH * U(s) + 52);
  text(str, W / 2, y + slide, s, INK, 0.5, a);
}

// ------------------------------------------------------------------ shots
// A shot is one running game with its own renderer, already played forward to the turn we want.
const worlds = {}, artOf = {};
function artFor(world) {
  if (artOf[world.id]) return artOf[world.id];
  const art = new Art(); art.setPalette(world.bible.palette); art.addRows(world.sprites); art.buildTiles(world.pack, world.seed + 1);
  return (artOf[world.id] = art);
}
class Shot {
  constructor(id, { seed, at = 0, scale = 5, w = W, h = H, tps = 6 }) {
    const world = worlds[id]; this.world = world; this.tps = tps; this.acc = 0; this.done = null; this.sound = false;
    this.game = makeGame(world, seed);
    for (let i = 0; i < at && !this.done; i++) this.done = playTurn(this.game).res;
    this.cv = document.createElement('canvas'); this.cv.width = w; this.cv.height = h;
    Object.defineProperty(this.cv, 'clientWidth', { value: w }); Object.defineProperty(this.cv, 'clientHeight', { value: h });
    this.r = new Renderer(this.cv, artFor(world)); this.setScale(scale); this.r.setGame(this.game);
    this.r.frame(0.016);
  }
  setScale(s) { this.r.cv.width = this.cv.width; this.r.scale = s; this.r.ts = 16 * s; this.r.g.imageSmoothingEnabled = false; }
  update(dt, play = true) {
    if (play && !this.done) {
      this.acc += dt * this.tps;
      while (this.acc >= 1 && !this.done) {
        this.acc -= 1; const { res, events } = playTurn(this.game); this.done = res; this.r.consume(tidy(events));
        if (this.sound) for (const e of events) sfx(e);
      }
    }
    this.r.frame(dt);
  }
  draw(x = 0, y = 0) { g.drawImage(this.cv, x, y); }
}
// The camera's edit of what the renderer labels: speech bubbles and status words are left out and
// one ability name is shown per turn, so a fast cut stays readable. What happens is untouched.
function tidy(events) {
  let named = false;
  return events.filter((e) => e.type !== 'bark' && e.type !== 'status' && e.type !== 'float')
    .map((e) => { if (e.type === 'dmg' && e.tag) return { ...e, tag: undefined }; if (e.type === 'cast' && e.foe) { if (named) return { ...e, foe: false }; named = true; } return e; });
}
let sfxBudget = 0;
function sfx(e) {
  if (sfxBudget <= 0) return; let n = null;
  switch (e.type) {
    case 'dmg': n = e.player ? 'hurt' : e.crit ? 'crit' : 'hit'; break;
    case 'die': if (!e.quiet) n = 'die'; break;
    case 'cast': n = 'spell_' + e.element; break;
    case 'heal': if (!e.quiet) n = 'heal'; break;
    case 'sfx': n = e.name; break;
    case 'levelup': n = 'levelup'; break;
    case 'spawn': n = 'summon'; break;
  }
  if (n) { audio.sfx(n); sfxBudget--; }
}

// in-game HUD, redrawn in the trailer's lettering (the real one is HTML)
function hud(shot, a = 1) {
  const gm = shot.game, p = gm.player, b = shot.world.bible;
  g.globalAlpha = a; panel(40, 40, 470, 118);
  text(b.hero.name, 62, 56, 3, INK, 0, a);
  g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(62, 108, 426, 26);
  g.fillStyle = p.hp / p.maxHp > 0.35 ? '#d9534f' : '#ff7a6b'; g.fillRect(62, 108, Math.round(426 * clamp(p.hp / p.maxHp, 0, 1)), 26);
  text(`${Math.max(0, p.hp)} / ${p.maxHp}`, 275, 104, 2, INK, 0.5, a);
  if (gm.law !== 'none') {
    const name = gm.lawName || gm.law, st = gm.lawStatus(), w = Math.max(textW(name, 3), textW(st, 2)) + 44;
    panel(W - 40 - w, 40, w, 118, 0.82, b.ui.accent);
    text(name, W - 62, 56, 3, b.ui.accent, 1, a); text(st, W - 62, 108, 2, INK, 1, a);
  }
  const bs = gm.boss; // a boss gets its own bar, so the last shot reads as the big fight
  if (bs && (bs.awake || bs.hp <= 0)) {
    const bw = 760, bx = W / 2 - bw / 2, f = clamp(bs.hp / bs.maxHp, 0, 1);
    panel(bx - 20, 180, bw + 40, 104, 0.86, '#ff7a6b'); text(bs.name || 'BOSS', W / 2, 190, 3, '#ffb3a8', 0.5, a);
    g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(bx, 244, bw, 22); g.fillStyle = '#ff5a4a'; g.fillRect(bx, 244, Math.round(bw * f), 22);
    if (bs.hp <= 0) text('DEFEATED', W / 2, 330, 8, '#7dff9a', 0.5, a);
  }
  g.globalAlpha = 1;
}
// the typed theme, shown as a prompt chip so every world is tied to the words that made it
function chip(theme, t, y = 880, accent = '#e9a44c') {
  const shown = theme.slice(0, Math.floor(clamp(t / 0.3, 0, 1) * theme.length)), s = 4, w = textW('> ' + theme, s) + 56;
  panel(W / 2 - w / 2, y - 22, w, LH * U(s) + 44, 0.88, accent);
  text('>', W / 2 - w / 2 + 28, y, s, accent); text(shown + (shown.length < theme.length || (t * 3) % 1 < 0.5 ? '_' : ''), W / 2 - w / 2 + 28 + textW('> ', s), y, s, INK);
}
function sprite(world, key, x, y, s, hint = 'creature') { const im = artFor(world).get(key, hint); g.drawImage(im, Math.round(x), Math.round(y), 16 * s, 16 * s); }
function dim(a) { g.fillStyle = `rgba(7,6,11,${a})`; g.fillRect(0, 0, W, H); }

// ---------------------------------------------------------------- scenes
const S = {}; let scenes = [];
const fired = new Set();
// play a sound once when a scene's clock passes a mark
const cue = (id, t, when, name, opts) => { if (t >= when && !fired.has(id)) { fired.add(id); audio.sfx(name, opts); } };
function build() {
  const M = S.moments, A = 'glass';
  const full = (id, at, scale = 5, tps = 6) => new Shot(id, { seed: M[id].seed, at, scale, tps });
  const win = (id, k, len = 20) => { const l = M[id]['win' + len]; return Math.max(0, (l[k] || l[0]).at - 1); };
  S.open = full(A, win(A, 1, 10), 6, 5);
  S.main = full(A, win(A, 0), 5, 4); // the hero's first steps and first fight
  S.tour = ['carnival', 'bells', 'moths'].map((id) => full(id, win(id, 0), 5, 7));
  S.grid = [['orbit', 0], ['fungus', 0], ['glass', 2], ['moths', 1]].map(([id, k]) => new Shot(id, { seed: M[id].seed, at: win(id, k), scale: 3, w: W / 2, h: H / 2, tps: 6 }));
  S.arch = full('fungus', 8, 5, 5);
  const en = S.arch.game.actors.find((a) => a.key === 'r1e0') || S.arch.game.actors.find((a) => a !== S.arch.game.player && a.maxHp) || {};
  S.stat = `HP ${en.maxHp ?? 16}  ATK ${Math.round(en.atk ?? 3)}`; // read once: the engine's numbers for this enemy
  // four fights the hero wins, then a boss going down
  S.cuts = [['fungus', 0, 6], ['bells', 0, 6], ['carnival', 1, 6], ['glass', 2, 8]].map(([id, k, sc]) => Object.assign(full(id, win(id, k, 10), sc, 7), { hold: 1.5 })); // none of these fights appears earlier
  S.cuts.push(Object.assign(full('orbit', Math.max(0, M.orbit.bossKill - 10), 8, 7), { hold: 2.5 }));
  S.end = full('bells', 4, 4, 5);
  const w0 = worlds[A], calls = w0.calls, sec = (k) => Math.round(Math.max(...calls.filter((c) => c.kind === k).map((c) => c.ms)) / 1000);
  S.real = sec('world') + sec('region') + sec('sprites');
  S.json = JSON.stringify({ name: w0.pack.name, law: w0.pack.law, enemies: w0.pack.enemies, boss: w0.pack.boss, items: w0.pack.items }).replace(/([,{[])"/g, '$1 "');
  S.keys = Object.keys(w0.sprites);
  S.all = Object.values(worlds).flatMap((w) => Object.keys(w.sprites).map((k) => [w, k]));
  const typed = (str, t, rate = 30) => str.slice(0, Math.max(0, Math.floor(t * rate)));
  const TUNE = 'orbit', wt = worlds[TUNE];
  let lastTyped = 0, lastPop = 0;

  scenes = [
    // 0. cold open: the game, already running, and the whole pitch in one line
    { dur: 2.5, enter() { S.open.sound = true; }, exit() { S.open.sound = false; }, draw(t, dt) {
      S.open.update(dt); S.open.draw(); hud(S.open);
      card('Type a few words. Get a whole RPG.', t + 0.2, 2.9, '#e9a44c', 760, 8);
    } },
    // 1. the verb: type a theme
    { dur: 2.5, enter() { music(A, false, 0.35); }, draw(t) {
      g.fillStyle = BG; g.fillRect(0, 0, W, H);
      const th = w0.theme, bx = 130, bw = W - 260, shown = typed(th, t - 0.1, 40);
      if (shown.length > lastTyped + 1) { lastTyped = shown.length; audio.sfx('talk', { pitch: 0.9 + (shown.length % 5) * 0.06 }); }
      text('MYTHLOOM', W / 2, 110, 7, w0.bible.ui.accent, 0.5);
      text('THEME', bx, 360, 3, DIM); panel(bx, 414, bw, 150, 0.6, w0.bible.ui.accent);
      text(shown + ((t * 3) % 1 < 0.5 ? '_' : ''), bx + 40, 452, 5);
      const hit = t > 1.9; cue('begin', t, 1.9, 'objective');
      g.fillStyle = hit ? '#fff' : w0.bible.ui.accent; g.fillRect(W / 2 - 190, 700, 380, 110); text('BEGIN', W / 2, 722, 6, '#14101c', 0.5, 1, false);
    } },
    // 2. Claude builds it: raw reply on the left becomes sprites on the right; the wait is shown, labelled
    { dur: 5, enter() { audio.setIntensity(0.6); }, draw(t) {
      g.fillStyle = BG; g.fillRect(0, 0, W, H);
      const D = 4.6, s = 2.8, cols = 50, n = Math.floor(ease(t / D) * 2600), lines = [];
      for (let i = 0; i < n; i += cols) lines.push(S.json.slice(i, Math.min(n, i + cols)));
      const vis = lines.slice(-12); vis.forEach((ln, i) => text(ln, 60, 320 + i * 40, s, i === vis.length - 1 ? INK : '#6f8f7a', 0, 1, false));
      text('claude > region.json', 60, 250, 3, DIM);
      const k = Math.floor(clamp((t - 0.4) / 3.8, 0, 1) * S.keys.length), sc = 8, cell = 16 * sc + 16;
      if (k > lastPop) { lastPop = k; audio.sfx('pickup', { pitch: 0.8 + (k % 6) * 0.08 }); }
      S.keys.slice(0, k).forEach((key, i) => { const x = 1000 + (i % 6) * cell, y = 320 + Math.floor(i / 6) * cell, pop = i === k - 1 ? 1.12 : 1; sprite(w0, key, x - (pop - 1) * 64, y - (pop - 1) * 64, sc * pop, key.includes('boss') ? 'boss' : 'creature'); });
      w0.bible.palette.forEach((c, i) => { if (t > 0.2 + i * 0.04) { g.fillStyle = c; g.fillRect(1000 + i * 50, 250, 44, 34); } });
      const shown = Math.min(S.real, Math.floor(t / D * S.real)), lab = `${shown} s of ${S.real} s real time, shown ${Math.round(S.real / D)}x`, lw = textW(lab, 4) + 64;
      panel(60, 836, lw, 86, 0.96, '#7dff9a'); text(lab, 92, 852, 4, '#7dff9a');
      card('Claude builds it. Live.', t - 0.1, 4.9, '#e9a44c', 70, 8);
    } },
    // 3. then you play it
    { dur: 4.5, enter() { S.main.sound = true; audio.setIntensity(0.75); audio.sfx('door'); }, exit() { S.main.sound = false; }, draw(t, dt) {
      const zoom = t > 2 && t < 3.8; if (S.main.r.scale !== (zoom ? 8 : 5)) S.main.setScale(zoom ? 8 : 5);
      S.main.update(dt); S.main.draw(); hud(S.main);
      card('Then you play it.', t - 0.1, 2.0, w0.bible.ui.accent, 760, 8);
    } },
    // 4. different theme, different game: each with the tune Claude wrote for it
    ...S.tour.map((sh, i) => ({ dur: 3, enter() { sh.sound = true; audio.sfx('door'); music(sh.world.id, false, 0.75); }, exit() { sh.sound = false; }, draw(t, dt) { sh.update(dt); sh.draw(); hud(sh); chip(sh.world.theme, t + 1, 800, sh.world.bible.ui.accent); } })),
    { dur: 3, enter() { audio.sfx('objective'); }, draw(t, dt) {
      S.grid.forEach((sh, i) => { sh.update(dt); sh.draw((i % 2) * W / 2, Math.floor(i / 2) * H / 2); });
      g.fillStyle = BG; g.fillRect(W / 2 - 3, 0, 6, H); g.fillRect(0, H / 2 - 3, W, 6);
      card('Different theme. Different game.', t - 0.1, 2.9, '#e9a44c', H / 2 - 60, 8);
    } },
    // 5. what was made on the spot
    { dur: 4.5, enter() { music(TUNE, false, 0.8); }, draw(t) {
      g.fillStyle = BG; g.fillRect(0, 0, W, H);
      const sc = 6, cell = 16 * sc + 10, cols = 18, x0 = (W - cols * cell) / 2, k = Math.floor(ease(t / 2.4) * S.all.length);
      S.all.slice(0, k).forEach(([w, key], i) => sprite(w, key, x0 + (i % cols) * cell, 330 + Math.floor(i / cols) * cell, sc, key.includes('boss') ? 'boss' : 'creature'));
      // the tune Claude wrote for one of these worlds, while it plays
      const th = parseTheme(wt.bible.music.theme, 64); if (th) {
        const bx = 200, bw = W - 400, by = 120, a = ease(t / 0.3), head = (t / 0.125) % th.len, acc = wt.bible.ui.accent;
        text('the tune Claude wrote for this world, playing now', bx, 36, 4, INK, 0, a);
        for (const nt of th.notes) { const on = head >= nt.off && head < nt.off + nt.d; g.globalAlpha = a * (nt.off <= head ? 1 : 0.35); g.fillStyle = on ? '#fff' : acc; g.fillRect(bx + (nt.off / th.len) * bw, by + 150 - nt.idx * 12, (nt.d / th.len) * bw - 4, on ? 14 : 10); }
        g.globalAlpha = 1;
      }
      card(t < 2.2 ? 'Sprites. Enemies. Tunes.' : 'Made on the spot.', t < 2.2 ? t - 0.1 : t - 2.2, t < 2.2 ? 2.1 : 2.3, '#e9a44c', 560, 9);
    } },
    // 6. how it stays a fair game
    { dur: 5.5, draw(t, dt) {
      S.arch.update(dt); S.arch.draw(); dim(0.74);
      const w = worlds.fungus, e = w.pack.enemies[0];
      const box = (x, label, sub, col, at) => { const a = ease((t - at) / 0.25); if (a <= 0) return; g.globalAlpha = a; panel(x, 250, 470, 150, 0.92, col); text(label, x + 235, 270, 5, col, 0.5, a); text(sub, x + 235, 344, 3, INK, 0.5, a); g.globalAlpha = 1; };
      box(120, 'YOUR THEME', 'a few words', DIM, -0.2); box(725, 'CLAUDE', 'writes the world', '#e9a44c', 0.35); box(1330, 'ENGINE', 'keeps score', '#7dff9a', 0.75);
      cue('b1', t, 0.1, 'ui'); cue('b2', t, 0.5, 'ui', { pitch: 1.25 }); cue('b3', t, 0.9, 'ui', { pitch: 1.5 });
      const arrow = (x, at) => { if (t > at) { g.fillStyle = INK; g.fillRect(x, 318, 90, 10); g.beginPath(); g.moveTo(x + 90, 300); g.lineTo(x + 122, 323); g.lineTo(x + 90, 346); g.fill(); } };
      arrow(598, 0.4); arrow(1203, 0.8);
      if (t > 1.3) { // one enemy: what Claude wrote, and what the engine stamped on it
        const a = ease((t - 1.3) / 0.3); g.globalAlpha = a; panel(400, 450, 1120, 440, 0.94); g.globalAlpha = 1;
        sprite(w, 'r1e0', 440, 520, 15);
        text(e.name, 720, 478, 5, '#e9a44c'); wrap(e.desc || '', 2, 760).slice(0, 3).forEach((ln, i) => text(ln, 720, 560 + i * 40, 2, INK));
        text(`${e.role} / ${e.element} / weak to ${e.weak}`, 720, 696, 3, DIM);
        text('written by Claude', 720, 790, 3, '#e9a44c');
        cue('stamp', t, 2.3, 'equip');
        if (t > 2.3) { const k = ease((t - 2.3) / 0.16); g.save(); g.translate(1290, 800); g.rotate(-0.05); g.scale(1 + (1 - k) * 0.5, 1 + (1 - k) * 0.5); panel(-240, -48, 480, 100, 0.96, '#7dff9a'); text(S.stat, 0, -30, 5, '#7dff9a', 0.5); g.restore(); text('set by the engine', 1290, 858, 2, '#7dff9a', 0.5, 1, false); }
      }
      card('Claude writes. The engine keeps score.', t + 0.2, 5.6, '#e9a44c', 84, 7);
    } },
    // 7. the hero winning, in five cuts
    ...S.cuts.map((sh, i) => ({ dur: sh.hold, enter() { sh.sound = true; if (i === 0) { music('bells', true); audio.setVolume({ sfx: 0.17 }); } }, exit() { sh.sound = false; }, draw(t, dt) { sh.update(dt); sh.draw(); hud(sh); } })),
    // 8. where to get it
    { dur: 5, enter() { audio.setVolume({ sfx: 0.3 }); music(A, false, 0.6); audio.sfx('victory'); }, draw(t, dt) {
      cue('url', t, 1.6, 'levelup');
      S.end.update(dt); S.end.draw(); dim(0.78);
      if (t > 4.1) audio.setVolume({ master: 0.9 * clamp((4.95 - t) / 0.85, 0, 1) }); // the music fades rather than stops
      const a = ease(t / 0.35), f = (at) => ease((t - at) / 0.3); text('MYTHLOOM', W / 2, 150 + (1 - a) * 30, 17, '#e9a44c', 0.5, a);
      if (t > 0.6) text('An RPG that Claude writes while you play.', W / 2, 420, 5, INK, 0.5, f(0.6));
      if (t > 1.1) text('No API key. Runs on your own Claude plan.', W / 2, 520, 4, '#7dff9a', 0.5, f(1.1));
      if (t > 1.6) { const u = 'github.com/shubhamjoshipromail-svg/mythloom', s = 5, w = textW(u, s) + 80; g.globalAlpha = f(1.6); panel(W / 2 - w / 2, 640, w, LH * U(s) + 56, 0.95, '#e9a44c'); g.globalAlpha = 1; text(u, W / 2, 668, s, INK, 0.5, f(1.6)); }
      if (t > 2.0) text('Open source (MIT). Plays in your browser.', W / 2, 820, 4, DIM, 0.5, f(2.0));
    } },
  ];
  let at = 0; for (const s of scenes) { s.start = at; at += s.dur; } S.total = at;
}
function music(id, boss, intensity = 0.6) {
  const m = worlds[id].bible.music;
  audio.setMusic(boss ? { ...m, tempo: 160, mood: 'tense', theme: m.bossTheme || m.theme, insistent: true, intensity: 0.95, seed: 'trailer' } : { ...m, tempo: 120, intensity, seed: 'trailer-' + id });
}

// --------------------------------------------------------------- running
async function main() {
  const [w, m] = await Promise.all([fetch('worlds.json').then((r) => r.json()), fetch('moments.json').then((r) => r.json())]);
  for (const x of w) worlds[x.id] = x; S.moments = m;
  build();
  const from = +Q.get('from') || 0, until = Math.min(S.total, +Q.get('until') || S.total), still = Q.get('still');
  audio.init(); audio.setVolume({ master: 0.9, music: 0.55, sfx: 0.26 });
  let rec = null, parts = [];
  if (Q.get('rec')) {
    // ?small=1 records a 960x540, 30 fps review copy (for places with a small upload limit)
    let src = out, fps = 60;
    if (Q.get('small')) { src = document.createElement('canvas'); src.width = W / 2; src.height = H / 2; const sg = src.getContext('2d'); fps = 30; S.mirror = () => sg.drawImage(out, 0, 0, W / 2, H / 2); }
    const stream = new MediaStream([...src.captureStream(fps).getVideoTracks(), ...(audio.tap()?.getAudioTracks() || [])]);
    const type = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus'].find((t) => MediaRecorder.isTypeSupported(t));
    rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: +Q.get('bitrate') || 14e6, audioBitsPerSecond: 192000 });
    rec.ondataavailable = (e) => parts.push(e.data);
    rec.onstop = async () => { await fetch('upload?name=' + (Q.get('name') || 'trailer') + (type.includes('mp4') ? '.mp4' : '.webm'), { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Blob(parts, { type }) }); await fetch('upload?name=done', { method: 'POST', body: JSON.stringify({ frames, seconds: (performance.now() - t0) / 1000, slow }) }); };
  }
  music('glass', false, 0.5);
  let cur = null, frames = 0, slow = 0, last = performance.now(), t0 = last, clock = from;
  if (rec) rec.start(1000);
  const tick = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000); if (now - last > 34) slow++; last = now; clock += still ? 0 : dt; frames++;
    sfxBudget = 2;
    const sc = scenes.findLast((s) => s.start <= clock) || scenes[0];
    if (sc !== cur) { cur?.exit?.(); cur = sc; sc.enter?.(); }
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; sc.draw(clock - sc.start, dt);
    S.mirror?.();
    if (clock < 0.5) { g.fillStyle = `rgba(11,10,18,${1 - clock / 0.5})`; } // (frame 0 stays legible: no black open)
    if (clock >= until) { if (rec && rec.state !== 'inactive') { audio.setVolume({ master: 0 }); rec.stop(); } else if (!rec && !window.__done) { window.__done = true; fetch('upload?name=done', { method: 'POST', body: JSON.stringify({ frames, slow }) }); } return; }
    requestAnimationFrame(tick);
  };
  if (still) { // one frame at a given time, for checking layout: play scenes silently up to it
    const target = +still; clock = 0; const step = 1 / 30; audio.setVolume({ master: 0 });
    while (clock < target) { const sc = scenes.findLast((s) => s.start <= clock); if (sc !== cur) { cur?.exit?.(); cur = sc; sc.enter?.(); } if (clock + step * 40 > target || sc.start + sc.dur > target) sc.draw(clock - sc.start, step); clock += step; }
    out.toBlob(async (b) => { await fetch('upload?name=still-' + still + '.png', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: b }); await fetch('upload?name=done', { method: 'POST', body: '{}' }); });
    return;
  }
  requestAnimationFrame(tick);
}
main().catch((e) => fetch('upload?name=error', { method: 'POST', body: String(e.stack || e) }));
window.addEventListener('error', (e) => fetch('upload?name=error', { method: 'POST', body: String(e.message) + ' ' + (e.error?.stack || '') }));
