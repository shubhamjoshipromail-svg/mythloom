// Canvas renderer. Reads game state every frame and layers short-lived effects on top
// (tweens, hit flashes, particles, floating numbers) driven by the engine's event stream.
import { T, SPRITE_SIZE as S } from '../engine/constants.js';
import { tileImage, ELEMENT_COLOR, hexToRgb } from './art.js';

const lerp = (a, b, t) => a + (b - a) * t;
const HINT = (a) => (a.rank === 'boss' ? 'boss' : a.kind === 'npc' || a.kind === 'player' || a.kind === 'ally' ? 'person' : 'creature');

export class Renderer {
  constructor(canvas, art) {
    this.cv = canvas; this.g = canvas.getContext('2d'); this.art = art;
    this.game = null; this.scale = 3; this.cam = { x: 0, y: 0 };
    this.disp = new Map();   // actor id -> { x, y, lunge:{dx,dy,t}, flash, alert, bob }
    this.ghosts = [];        // dying actors fading out
    this.fx = []; this.floats = []; this.parts = []; this.shake = 0; this.time = 0;
    this.overlay = null;     // { cells:[{x,y}], color, range:{x,y,r} } targeting preview
    this.hover = null; this.barks = [];
    this.resize();
  }
  setGame(game) { this.game = game; this.disp.clear(); this.ghosts = []; this.fx = []; this.floats = []; this.parts = []; this.barks = []; const p = game.player; this.cam = { x: p.x + 0.5, y: p.y + 0.5 }; }
  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1), w = this.cv.clientWidth, h = this.cv.clientHeight;
    this.cv.width = Math.max(320, w * dpr); this.cv.height = Math.max(240, h * dpr);
    // aim for roughly 19 x 12 tiles on screen, integer scale for crisp pixels
    this.scale = Math.max(2, Math.min(Math.floor(this.cv.width / (17 * S)), Math.floor(this.cv.height / (10.5 * S))));
    this.ts = S * this.scale; this.g.imageSmoothingEnabled = false;
  }
  // screen px (css) -> tile
  pick(cx, cy) {
    const r = this.cv.getBoundingClientRect(), k = this.cv.width / r.width;
    const x = (cx - r.left) * k, y = (cy - r.top) * k;
    return { x: Math.floor((x - this.cv.width / 2) / this.ts + this.cam.x), y: Math.floor((y - this.cv.height / 2) / this.ts + this.cam.y) };
  }
  d(a) { let d = this.disp.get(a.id); if (!d) { d = { x: a.x, y: a.y, flash: 0, alert: 0, lunge: null, spawn: 0 }; this.disp.set(a.id, d); } return d; }

  consume(events) {
    const game = this.game;
    for (const e of events) {
      switch (e.type) {
        case 'attack': { const a = game.actors.find((q) => q.id === e.id); if (a) this.d(a).lunge = { dx: Math.sign(e.tx - a.x), dy: Math.sign(e.ty - a.y), t: 0 }; break; }
        case 'dmg': {
          const a = game.actors.find((q) => q.id === e.id); if (a) this.d(a).flash = 1;
          const col = e.player ? '#ff6b6b' : ELEMENT_COLOR[e.element] || '#fff';
          this.floats.push({ x: e.x + 0.5, y: e.y, text: (e.crit ? '!' : '') + e.amount, color: col, t: 0, big: e.crit || e.tag === 'weak' });
          if (e.tag) this.floats.push({ x: e.x + 0.5, y: e.y - 0.45, text: e.tag === 'weak' ? 'WEAK' : 'resist', color: e.tag === 'weak' ? '#ffe95a' : '#9aa', t: -0.1, small: true });
          this.burst(e.x + 0.5, e.y + 0.5, col, e.crit ? 12 : 6);
          this.shake = Math.max(this.shake, e.player ? 7 : e.crit ? 5 : 2);
          break;
        }
        case 'heal': if (!e.quiet) { this.floats.push({ x: e.x + 0.5, y: e.y, text: '+' + e.amount, color: '#7dff9a', t: 0 }); this.burst(e.x + 0.5, e.y + 0.5, '#7dff9a', 8, -1); } break;
        case 'float': this.floats.push({ x: e.x + 0.5, y: e.y, text: e.text, color: e.color || '#fff', t: 0, small: true }); break;
        case 'status': this.floats.push({ x: e.x + 0.5, y: e.y - 0.3, text: e.status, color: '#d9c8ff', t: -0.15, small: true }); break;
        case 'die': { const dd = this.disp.get(e.id); this.ghosts.push({ key: dd?.key, hint: dd?.hint, x: e.x, y: e.y, t: 0, boss: e.boss }); this.disp.delete(e.id); if (!e.quiet) { this.burst(e.x + 0.5, e.y + 0.5, '#fff', e.boss ? 40 : 12); if (e.boss) this.shake = 14; } break; }
        case 'proj': this.fx.push({ kind: 'proj', ...e, t: 0, dur: 0.14 }); break;
        case 'area': this.fx.push({ kind: 'area', cells: e.cells, color: ELEMENT_COLOR[e.element] || '#fff', t: 0, dur: 0.35 }); break;
        case 'blink': { const a = game.actors.find((q) => q.id === e.id); if (a) { const d = this.d(a); d.x = e.tx; d.y = e.ty; } this.burst(e.fx + 0.5, e.fy + 0.5, '#c58bff', 10); this.burst(e.tx + 0.5, e.ty + 0.5, '#c58bff', 10); break; }
        case 'spawn': { const a = game.actors.find((q) => q.id === e.id); if (a) this.d(a).spawn = 1; this.burst(e.x + 0.5, e.y + 0.5, '#b9f', 10); break; }
        case 'alert': { const a = game.actors.find((q) => q.id === e.id); if (a) this.d(a).alert = 1; break; }
        case 'reveal': { const a = game.actors.find((q) => q.id === e.id); if (a) { this.d(a).alert = 1; this.d(a).spawn = 1; } break; }
        case 'shake': this.shake = Math.max(this.shake, e.amt); break;
        case 'bark': { const a = game.actors.find((q) => q.id === e.id); this.barks.push({ id: e.id, x: a ? a.x : e.x, y: a ? a.y : e.y, text: e.text, t: 0 }); break; }
        case 'cast': { const a = game.actors.find((q) => q.id === e.id); if (a && e.foe) this.floats.push({ x: a.x + 0.5, y: a.y - 0.5, text: e.name, color: ELEMENT_COLOR[e.element] || '#fff', t: -0.05, small: true, slow: true }); break; }
      }
    }
  }
  burst(x, y, color, n, dir = 0) { for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, sp = 1 + Math.random() * 3.5; this.parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp + dir * 2, t: 0, life: 0.25 + Math.random() * 0.3, color }); } }

  frame(dt) {
    const game = this.game, g = this.g; if (!game || !this.art.tiles) return;
    this.time += dt;
    const { w, h, tiles } = game.map, ts = this.ts, W = this.cv.width, H = this.cv.height;
    const p = game.player, pd = this.d(p);
    // tween displayed positions toward real ones
    for (const a of game.actors) {
      const d = this.d(a); d.key = a.key; d.hint = HINT(a);
      const k = 1 - Math.pow(0.0005, dt * (Math.hypot(a.x - d.x, a.y - d.y) > 3 ? 4 : 1.6));
      d.x = lerp(d.x, a.x, k); d.y = lerp(d.y, a.y, k);
      if (Math.abs(d.x - a.x) < 0.01) d.x = a.x; if (Math.abs(d.y - a.y) < 0.01) d.y = a.y;
      d.flash = Math.max(0, d.flash - dt * 5); d.alert = Math.max(0, d.alert - dt * 0.9); d.spawn = Math.max(0, d.spawn - dt * 3);
      if (d.lunge && (d.lunge.t += dt * 7) >= 1) d.lunge = null;
    }
    if (Math.hypot(this.cam.x - pd.x - 0.5, this.cam.y - pd.y - 0.5) > 9) { this.cam.x = pd.x + 0.5; this.cam.y = pd.y + 0.5; } // teleports, tab waking up
    this.cam.x = lerp(this.cam.x, pd.x + 0.5, 1 - Math.pow(0.002, dt)); this.cam.y = lerp(this.cam.y, pd.y + 0.5, 1 - Math.pow(0.002, dt));
    this.shake = Math.max(0, this.shake - dt * 40);
    const sx = (Math.random() - 0.5) * this.shake * this.scale * 0.5, sy = (Math.random() - 0.5) * this.shake * this.scale * 0.5;
    const ox = Math.round(W / 2 - this.cam.x * ts + sx), oy = Math.round(H / 2 - this.cam.y * ts + sy);
    g.fillStyle = '#07060b'; g.fillRect(0, 0, W, H);
    const x0 = Math.max(0, Math.floor(-ox / ts)), y0 = Math.max(0, Math.floor(-oy / ts)), x1 = Math.min(w - 1, Math.ceil((W - ox) / ts)), y1 = Math.min(h - 1, Math.ceil((H - oy) / ts));
    const frame = Math.floor(this.time * 2.2);
    const set = this.art.tiles, liq = hexToRgb(game.pack.colors.liquid), hz = hexToRgb(game.pack.colors.hazard);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const k = y * w + x; if (!game.seen[k]) continue;
      const t = tiles[k], px = ox + x * ts, py = oy + y * ts;
      g.drawImage(tileImage(set, t, x, y, frame, y + 1 >= h || tiles[k + w] === T.WALL), px, py, ts, ts);
      if (game.scorch[k] && t === T.FLOOR) g.drawImage(set.scorch, px, py, ts, ts);
      if (game.shoal && game.shoal[k]) { // shallows: pale under the flood, wet and glinting when drained
        if (t === T.WATER) { g.fillStyle = 'rgba(255,255,255,0.13)'; g.fillRect(px, py, ts, ts); }
        else if (t === T.FLOOR) { g.fillStyle = `rgba(${liq[0]},${liq[1]},${liq[2]},0.38)`; g.fillRect(px, py, ts, ts); g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(px + ((x * 5 + y * 3 + frame) % 11) * this.scale, py + ((x * 7 + y * 11) % 13) * this.scale, this.scale * 3, this.scale); }
      }
      if (t === T.EXIT && !game.exitOpen) { g.fillStyle = 'rgba(8,6,14,0.6)'; g.fillRect(px, py, ts, ts); }
      if (!game.visible[k]) { g.fillStyle = 'rgba(7,6,11,0.62)'; g.fillRect(px, py, ts, ts); continue; }
      if (game.cloud[k]) { g.fillStyle = `rgba(140,220,90,${0.22 + 0.08 * Math.sin(this.time * 3 + x * 2 + y)})`; g.fillRect(px, py, ts, ts); g.fillStyle = 'rgba(200,255,150,0.35)'; const u = this.scale * 2; g.fillRect(px + ((frame * 3 + x * 5) % 12) * this.scale, py + ((y * 7 + frame) % 12) * this.scale, u, u); }
      if (game.fire[k]) this.flame(px, py, x, y);
    }
    // ground that is about to be struck
    for (const f of game.falling) {
      if (!game.seen[game.i(f.x, f.y)]) continue;
      const px = ox + f.x * ts, py = oy + f.y * ts, pulse = 0.35 + 0.25 * Math.sin(this.time * 12), u = Math.max(1, this.scale);
      g.fillStyle = `rgba(${hz[0]},${hz[1]},${hz[2]},${pulse})`; g.fillRect(px, py, ts, ts);
      g.strokeStyle = 'rgba(255,255,255,0.85)'; g.lineWidth = u; g.strokeRect(px + u, py + u, ts - 2 * u, ts - 2 * u);
      g.beginPath(); g.moveTo(px + ts * 0.3, py + ts * 0.3); g.lineTo(px + ts * 0.7, py + ts * 0.7); g.moveTo(px + ts * 0.7, py + ts * 0.3); g.lineTo(px + ts * 0.3, py + ts * 0.7); g.stroke();
    }
    // targeting / hover overlays sit under the actors
    if (this.overlay) {
      const o = this.overlay;
      if (o.range) { g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = this.scale; g.beginPath(); g.arc(ox + (o.range.x + 0.5) * ts, oy + (o.range.y + 0.5) * ts, (o.range.r + 0.5) * ts, 0, Math.PI * 2); g.stroke(); }
      const [r, gg, b] = hexToRgb(o.color || '#ffffff');
      for (const c of o.cells) { g.fillStyle = `rgba(${r},${gg},${b},${o.valid === false ? 0.12 : 0.28 + 0.08 * Math.sin(this.time * 8)})`; g.fillRect(ox + c.x * ts, oy + c.y * ts, ts, ts); g.strokeStyle = `rgba(${r},${gg},${b},0.8)`; g.lineWidth = Math.max(1, this.scale - 1); g.strokeRect(ox + c.x * ts + 1, oy + c.y * ts + 1, ts - 2, ts - 2); }
    } else if (this.hover && game.inb(this.hover.x, this.hover.y) && game.seen[game.i(this.hover.x, this.hover.y)]) {
      g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = Math.max(1, this.scale - 1); g.strokeRect(ox + this.hover.x * ts + 1, oy + this.hover.y * ts + 1, ts - 2, ts - 2);
    }
    // loot and fixtures
    const bob = Math.sin(this.time * 3) * this.scale;
    for (const it of game.items) { if (!game.visible[game.i(it.x, it.y)]) continue; const img = it.gold ? this.art.get('gold', 'item') : this.art.get(it.item.key, 'item'); const s = ts * 0.75; g.drawImage(img, ox + it.x * ts + (ts - s) / 2, oy + it.y * ts + (ts - s) / 2 + bob * 0.5, s, s); }
    for (const pr of game.props) {
      if (pr.gone || !game.seen[game.i(pr.x, pr.y)]) continue;
      const key = pr.key || pr.type, px = ox + pr.x * ts, py = oy + pr.y * ts;
      g.globalAlpha = (pr.used ? 0.45 : 1) * (game.visible[game.i(pr.x, pr.y)] ? 1 : 0.5);
      g.drawImage(this.art.get(key, pr.type === 'captive' ? 'person' : pr.type === 'landmark' ? 'scenery' : 'item'), px, py - this.scale * 2, ts, ts);
      g.globalAlpha = 1;
      if (!pr.used && game.visible[game.i(pr.x, pr.y)] && ['relic', 'device', 'captive', 'shrine'].includes(pr.type)) { g.fillStyle = `rgba(255,240,170,${0.5 + 0.4 * Math.sin(this.time * 4)})`; g.fillRect(px + ts / 2 - this.scale, py - this.scale * 5 + bob, this.scale * 2, this.scale * 2); }
    }
    // actors, back to front
    const list = game.actors.filter((a) => a.hp > 0 && !a.hidden && (a === p || game.visible[game.i(a.x, a.y)])).sort((a, b) => this.d(a).y - this.d(b).y);
    for (const a of list) this.drawActor(a, ox, oy);
    for (const gh of this.ghosts) { gh.t += dt * 2.5; if (gh.t < 1 && gh.key) { g.globalAlpha = 1 - gh.t; const s = ts * (gh.boss ? 1.5 : 1); g.drawImage(this.art.getWhite(gh.key, gh.hint), ox + gh.x * ts + (ts - s) / 2, oy + gh.y * ts - gh.t * ts * 0.4 + (ts - s), s, s); g.globalAlpha = 1; } }
    this.ghosts = this.ghosts.filter((gh) => gh.t < 1);
    // transient effects
    for (const f of this.fx) {
      f.t += dt / f.dur; const t = Math.min(1, f.t);
      if (f.kind === 'proj') { const col = ELEMENT_COLOR[f.element] || '#fff'; const x = lerp(f.fx, f.tx, t) + 0.5, y = lerp(f.fy, f.ty, t) + 0.5; g.fillStyle = col; const u = this.scale * 3; g.fillRect(ox + x * ts - u / 2, oy + y * ts - u / 2, u, u); g.globalAlpha = 0.4; const x2 = lerp(f.fx, f.tx, Math.max(0, t - 0.25)) + 0.5, y2 = lerp(f.fy, f.ty, Math.max(0, t - 0.25)) + 0.5; g.fillRect(ox + x2 * ts - u / 3, oy + y2 * ts - u / 3, u / 1.5, u / 1.5); g.globalAlpha = 1; }
      else { const [r, gg, b] = hexToRgb(f.color); g.fillStyle = `rgba(${r},${gg},${b},${0.55 * (1 - t)})`; for (const c of f.cells) g.fillRect(ox + c.x * ts, oy + c.y * ts, ts, ts); }
    }
    this.fx = this.fx.filter((f) => f.t < 1);
    for (const q of this.parts) { q.t += dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vy += 6 * dt; g.globalAlpha = Math.max(0, 1 - q.t / q.life); g.fillStyle = q.color; const u = this.scale * 1.5; g.fillRect(ox + q.x * ts, oy + q.y * ts, u, u); }
    g.globalAlpha = 1; this.parts = this.parts.filter((q) => q.t < q.life);
    // light falloff around the player, tinted by the region
    const [lr, lg, lb] = hexToRgb(game.pack.colors.light);
    // wind: streaks across the view while a gust blows
    if (game.gust > 0 && game.wind) {
      const [wx, wy] = game.wind, len = ts * 1.6; g.strokeStyle = 'rgba(255,255,255,0.22)'; g.lineWidth = Math.max(1, this.scale);
      g.beginPath();
      for (let n = 0; n < 46; n++) { const sp = 900 + (n % 5) * 160, bx = (((n * 197.3 + this.time * sp * wx) % W) + W) % W, by = (((n * 131.7 + this.time * sp * wy) % H) + H) % H; g.moveTo(bx, by); g.lineTo(bx - wx * len, by - wy * len); }
      g.stroke();
    }
    this.sightR = lerp(this.sightR ?? 9, game.sight(), Math.min(1, dt * 5)); // the dark closes in and lifts smoothly
    const grad = g.createRadialGradient(ox + (pd.x + 0.5) * ts, oy + (pd.y + 0.5) * ts, ts * 2, ox + (pd.x + 0.5) * ts, oy + (pd.y + 0.5) * ts, ts * (this.sightR + 1.5));
    grad.addColorStop(0, `rgba(${lr},${lg},${lb},0.07)`); grad.addColorStop(0.45, 'rgba(0,0,0,0)'); grad.addColorStop(1, 'rgba(4,3,8,0.78)');
    g.fillStyle = grad; g.fillRect(0, 0, W, H);
    // numbers and speech on top of the lighting
    g.textAlign = 'center';
    for (const f of this.floats) {
      f.t += dt * (f.slow ? 0.7 : 1.3); if (f.t < 0) continue;
      const size = Math.round(this.scale * (f.big ? 9 : f.small ? 5.5 : 7));
      g.font = `700 ${size}px "Pixelify Sans", ui-monospace, monospace`;
      const x = ox + f.x * ts, y = oy + (f.y - f.t * 0.9) * ts;
      g.globalAlpha = Math.max(0, 1 - f.t * f.t); g.lineWidth = Math.max(2, this.scale); g.strokeStyle = '#0a0810'; g.strokeText(f.text, x, y); g.fillStyle = f.color; g.fillText(f.text, x, y);
    }
    g.globalAlpha = 1; this.floats = this.floats.filter((f) => f.t < 1);
    for (const bk of this.barks) {
      bk.t += dt; const a = game.actors.find((q) => q.id === bk.id); if (a) { bk.x = this.d(a).x; bk.y = this.d(a).y; }
      g.font = `600 ${Math.round(this.scale * 5)}px "Spectral", Georgia, serif`;
      const words = bk.text.split(' '), lines = []; let cur = '';
      for (const wd of words) { if (g.measureText(cur + ' ' + wd).width > ts * 7 && cur) { lines.push(cur); cur = wd; } else cur = cur ? cur + ' ' + wd : wd; } lines.push(cur);
      const lh = this.scale * 6.5, bw = Math.max(...lines.map((l) => g.measureText(l).width)) + this.scale * 6, bh = lines.length * lh + this.scale * 4;
      const bx = ox + (bk.x + 0.5) * ts - bw / 2, by = oy + bk.y * ts - bh - ts * 0.6;
      g.globalAlpha = Math.min(1, bk.t * 5, (4.5 - bk.t) * 2); g.fillStyle = 'rgba(12,10,20,0.92)'; g.fillRect(bx, by, bw, bh); g.strokeStyle = '#d9c8a0'; g.lineWidth = Math.max(1, this.scale - 1); g.strokeRect(bx, by, bw, bh);
      g.fillStyle = '#f2ead8'; lines.forEach((l, i) => g.fillText(l, bx + bw / 2, by + this.scale * 6 + i * lh)); g.globalAlpha = 1;
    }
    this.barks = this.barks.filter((b) => b.t < 4.5);
  }
  flame(px, py, x, y) {
    const g = this.g, u = this.scale;
    for (let i = 0; i < 5; i++) {
      const ph = this.time * 9 + i * 1.7 + x * 3 + y * 5, fx = ((i * 3 + x) % 5) * 3 + 1, hgt = 4 + Math.floor((Math.sin(ph) + 1) * 3.5);
      g.fillStyle = i % 2 ? '#ffb347' : '#ff5a2c'; g.fillRect(px + fx * u, py + (15 - hgt) * u, 2 * u, hgt * u);
      g.fillStyle = '#ffe98a'; g.fillRect(px + fx * u, py + (15 - Math.floor(hgt / 2)) * u, u, Math.floor(hgt / 2) * u);
    }
  }
  drawActor(a, ox, oy) {
    const g = this.g, ts = this.ts, d = this.d(a), u = this.scale, big = a.rank === 'boss' ? 1.5 : a.rank === 'elite' ? 1.15 : 1;
    let x = d.x, y = d.y;
    if (d.lunge) { const k = Math.sin(Math.min(1, d.lunge.t) * Math.PI) * 0.35; x += d.lunge.dx * k; y += d.lunge.dy * k; }
    const s = ts * big, px = Math.round(ox + x * ts + (ts - s) / 2), py = Math.round(oy + y * ts + (ts - s) - u * 2 - (a.kind !== 'npc' ? Math.abs(Math.sin(this.time * 2.4 + a.id)) * u * 0.9 : 0));
    g.fillStyle = 'rgba(0,0,0,0.38)'; g.beginPath(); g.ellipse(ox + (x + 0.5) * ts, oy + (y + 0.93) * ts, ts * 0.32 * big, ts * 0.11 * big, 0, 0, Math.PI * 2); g.fill();
    const hint = HINT(a);
    if (d.spawn > 0) g.globalAlpha = 1 - d.spawn * 0.7;
    if (!a.awake && a.side === 'foe') g.globalAlpha *= 0.8;
    g.drawImage(d.flash > 0.5 ? this.art.getWhite(a.key, hint) : this.art.get(a.key, hint), px, py, s, s);
    g.globalAlpha = 1;
    if (a.rank === 'elite') { g.fillStyle = '#ffd76a'; g.fillRect(px + s / 2 - u, py - u * 3, u * 2, u * 2); }
    // status tint strip
    const sts = Object.keys(a.st);
    if (sts.length) { const col = { burn: '#ff8a3c', poison: '#9be05a', stun: '#ffe95a', slow: '#8fd8ff', weak: '#b0a0a0', frail: '#ff6b9a', shield: '#9cc8ff', regen: '#7dff9a', haste: '#fff', rage: '#ff5a5a' }; sts.forEach((sk, i) => { g.fillStyle = col[sk] || '#fff'; g.fillRect(px + i * u * 3, py + s + u, u * 2, u * 2); }); }
    if (a.side === 'foe' || a.kind === 'ally') {
      if (a.hp < a.maxHp || a.rank === 'boss') { const bw = s * 0.8, bx = px + s * 0.1, by = py - u * 2; g.fillStyle = '#0a0810'; g.fillRect(bx - 1, by - 1, bw + 2, u * 2 + 2); g.fillStyle = a.kind === 'ally' ? '#6fd08a' : '#e0524a'; g.fillRect(bx, by, bw * Math.max(0, a.hp / a.maxHp), u * 2); if (a.st.shield) { g.fillStyle = '#9cc8ff'; g.fillRect(bx, by - u, bw * Math.min(1, a.st.shield.amount / a.maxHp), u); } }
      if (!a.awake) { g.fillStyle = '#aab'; g.font = `700 ${u * 6}px monospace`; g.textAlign = 'center'; g.fillText('z', px + s * 0.85, py + u * 2 + Math.sin(this.time * 2) * u); }
    }
    if (a.kind === 'npc') { g.fillStyle = `rgba(255,240,170,${0.6 + 0.3 * Math.sin(this.time * 3)})`; g.font = `700 ${u * 7}px "Pixelify Sans", monospace`; g.textAlign = 'center'; g.fillText(a.met ? '…' : '?', px + s / 2, py - u * 2); }
    if (d.alert > 0) { g.fillStyle = '#ffd23c'; g.font = `700 ${u * 9}px "Pixelify Sans", monospace`; g.textAlign = 'center'; g.fillText('!', px + s / 2, py - u * 3 - (1 - d.alert) * u * 4); }
  }
  // small overview for the HUD
  minimap(cv) {
    const game = this.game; if (!game) return; const { w, h, tiles } = game.map, g = cv.getContext('2d'), k = 2;
    if (cv.width !== w * k) { cv.width = w * k; cv.height = h * k; }
    g.fillStyle = '#07060b'; g.fillRect(0, 0, cv.width, cv.height);
    const c = game.pack.colors;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (!game.seen[i]) continue; const t = tiles[i]; g.fillStyle = t === T.WALL ? '#3a3648' : t === T.WATER ? c.liquid : t === T.HAZARD ? c.hazard : t === T.EXIT ? '#fff' : '#8d879c'; g.globalAlpha = game.visible[i] ? 1 : 0.55; g.fillRect(x * k, y * k, k, k); }
    g.globalAlpha = 1;
    for (const pr of game.props) if (!pr.gone && !pr.used && pr.type !== 'landmark' && game.seen[game.i(pr.x, pr.y)]) { g.fillStyle = ['relic', 'device', 'captive'].includes(pr.type) ? '#ffe95a' : pr.type === 'shrine' ? '#c58bff' : '#d9a05a'; g.fillRect(pr.x * k - 1, pr.y * k - 1, k + 2, k + 2); }
    for (const a of game.actors) { if (a.hp <= 0 || a.hidden) continue; if (a !== game.player && !game.visible[game.i(a.x, a.y)]) continue; g.fillStyle = a === game.player ? '#7dff9a' : a.side === 'foe' ? '#ff5a5a' : '#8fd8ff'; g.fillRect(a.x * k - 1, a.y * k - 1, k + 2, k + 2); }
  }
}
