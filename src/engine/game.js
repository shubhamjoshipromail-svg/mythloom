// Deterministic turn-based rules. One Game = one region being played.
// Nothing here calls a model: it consumes a validated region pack and plays it by fixed rules.
import { T, ROLES, STATUSES, DIFFICULTIES, LAWS } from './constants.js';
import { RNG } from './rng.js';
import { generateMap, isWalkableTile } from './mapgen.js';
import { computeFov, hasLineOfSight, lineCells } from './fov.js';
import { dijkstraMap } from './path.js';
import * as B from './balance.js';

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
const manh = (ax, ay, bx, by) => Math.abs(ax - bx) + Math.abs(ay - by);
const GOOD = (s) => !STATUSES[s].bad;
// timings of the region laws, in turns
export const TIDE = { period: 26, high: 14 }, GALE = { period: 16, warn: 13 }, BARRAGE = { period: 10, fuse: 2 };

const p_law = (pack) => (pack.law && LAWS[pack.law.kind] ? pack.law.kind : 'none');

// ---------- hero (persists between regions) ----------
export function makeItem(item, tier, rarity, key) {
  return { ...item, tier, rarity, key, nums: B.itemNumbers(item, tier, rarity), price: B.itemPrice(item, tier, rarity) };
}
export function newHero(bible) {
  return {
    name: bible.hero.name, level: 1, xp: 0, hp: B.playerBase(1).maxHp, gold: 0, spark: 1,
    weapon: makeItem(bible.kit.weapon, 1, 0, 'k_w'), charms: [], bag: [],
    consumables: [{ ...makeItem(bible.kit.consumable, 1, 0, 'k_c'), qty: 2 }],
    abilities: [{ ...bible.kit.ability }], ally: null,
  };
}
export function heroStats(h) {
  const s = { ...B.playerBase(h.level), thorns: 0, leech: 0, mend: 0, swift: 0, insight: 0, ward: null };
  s.atk += h.weapon ? h.weapon.nums.atk : 0;
  for (const c of h.charms) {
    const n = c.nums;
    s.maxHp += n.maxHp || 0; s.atk += n.atk || 0; s.def += n.def || 0; s.thorns += n.thorns || 0;
    s.leech += n.leech || 0; s.swift += n.swift || 0; s.insight += n.insight || 0;
    if (n.mend) s.mend = s.mend ? Math.min(s.mend, n.mend) : n.mend;
    if (n.ward) s.ward = c.element;
  }
  return s;
}

export class Game {
  // opts: { pack, tier, final, diffKey, pressure, seed, hero, prefix }
  constructor(opts) {
    Object.assign(this, { pack: opts.pack, tier: opts.tier, final: !!opts.final, diffKey: opts.diffKey || 'adventure', pressure: opts.pressure || 1, prefix: opts.prefix || `r${opts.tier}` });
    this.diff = DIFFICULTIES[this.diffKey];
    this.rng = new RNG(opts.seed);
    this.hero = opts.hero;
    this.turn = 0; this.nextId = 1; this.events = []; this.over = null;
    this.actors = []; this.items = []; this.props = [];
    this.exitOpen = false; this.twistFired = false; this.decided = false;
    this.perf = { deaths: 0, minHpFrac: 1, kills: 0, consumablesLeft: 0 };
    this.law = p_law(opts.pack); this.lawName = opts.pack.law?.name || ''; this.falling = []; this.gust = 0; this.tideLow = false; this.shoal = null;
    this.codex = {}; // archetype name -> what the player has learned
    this.facts = []; // engine-recorded events for the ledger
    this.build();
  }

  // ---------- construction ----------
  build() {
    const p = this.pack;
    this.map = generateMap({ kind: p.kind, w: 56, h: 40, ...p.features }, this.rng.fork('map'));
    const { w, h } = this.map;
    this.fire = new Uint8Array(w * h); this.cloud = new Uint8Array(w * h); this.iceT = new Uint8Array(w * h);
    this.scorch = new Uint8Array(w * h);
    this.seen = new Uint8Array(w * h); this.visible = new Uint8Array(w * h);
    const zones = this.map.zones;
    const rng = this.rng.fork('place');
    const used = new Set();
    // `open` cells have all 8 neighbours walkable and no other fixture next to them,
    // so a prop or NPC standing there can never plug a corridor.
    const fixtures = new Set();
    const isOpen = (x, y) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const k = (y + dy) * w + x + dx; if (!isWalkableTile(this.map.tiles[k]) || this.map.tiles[k] === T.EXIT || fixtures.has(k)) return false; } return true; };
    const takeCell = (zone, minFromStart = 0, open = false) => {
      const cells = rng.shuffle(zone.cells);
      for (const c of cells) {
        const x = c % w, y = (c / w) | 0;
        if (used.has(c) || this.map.tiles[c] === T.EXIT || this.map.tiles[c] === T.HAZARD) continue;
        if (manh(x, y, this.map.start.x, this.map.start.y) < minFromStart) continue;
        if (open && !isOpen(x, y)) continue;
        used.add(c); if (open) fixtures.add(c); return { x, y };
      }
      return null;
    };
    const anyCell = (fromZone, min = 0, open = false) => { for (let i = fromZone; i < zones.length; i++) { const c = takeCell(zones[i], min, open); if (c) return c; } for (let i = fromZone - 1; i >= 0; i--) { const c = takeCell(zones[i], min, open); if (c) return c; } return null; };
    // anywhere on the map with open ground all round, for when the zones have no room left
    const openCell = (min) => {
      const cands = [];
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const k = y * w + x; if (!used.has(k) && this.map.tiles[k] !== T.HAZARD && manh(x, y, this.map.start.x, this.map.start.y) >= min && isOpen(x, y)) cands.push(k); }
      if (!cands.length) return null;
      const k = rng.pick(cands); used.add(k); fixtures.add(k); return { x: k % w, y: (k / w) | 0 };
    };
    const fixCell = (zi, min) => takeCell(zones[zi], min, true) || anyCell(zi, min, true) || openCell(min) || openCell(2);
    used.add(this.map.start.y * w + this.map.start.x);

    // player
    const hs = heroStats(this.hero);
    this.player = this.addActor({ kind: 'player', side: 'hero', name: this.hero.name, key: 'hero', x: this.map.start.x, y: this.map.start.y, ...hs, hp: Math.min(this.hero.hp, hs.maxHp), abilities: this.hero.abilities.map((a) => ({ ...a, cd: 0 })) });
    if (this.hero.ally) { const a = this.hero.ally; const c = this.freeNear(this.player.x, this.player.y, 2); if (c) this.addActor({ kind: 'ally', side: 'hero', name: a.name, key: a.key, x: c.x, y: c.y, maxHp: 18 + 7 * this.tier, hp: 18 + 7 * this.tier, atk: 3 + this.tier, def: 0, abilities: [] }); }

    const last = zones.length - 1;
    const o = p.objective;
    this.objective = { kind: o.kind, need: o.count, have: 0, done: false };
    const eliteArch = () => p.enemies.reduce((a, b) => (B.enemyCost(b) > B.enemyCost(a) ? b : a));

    // objective pieces sit in the deepest zones, each with a guardian
    if (o.kind === 'slay') {
      const c = takeCell(zones[last], 8) || anyCell(last);
      this.boss = this.spawnEnemy(p.boss, c.x, c.y, 'boss', -1, `${this.prefix}boss`);
    } else {
      for (let i = 0; i < o.count; i++) {
        const zi = Math.max(1, last - i);
        const c = fixCell(zi, 8);
        if (!c) { this.objective.need--; continue; }
        this.props.push({ type: o.kind === 'retrieve' ? 'relic' : o.kind === 'activate' ? 'device' : 'captive', x: c.x, y: c.y, name: o.target, key: `${this.prefix}obj`, used: false });
        const g = this.freeNear(c.x, c.y, 2, used);
        if (g) { const ea = eliteArch(); this.spawnEnemy(ea, g.x, g.y, 'elite', p.enemies.indexOf(ea), null, 900 + i); }
      }
    }
    // regular encounters, cheap near the start and denser deeper in
    const budget = B.regionBudget(this.tier, this.diffKey, this.pressure);
    const slots = B.clamp(Math.round(budget / 2.3), Math.min(3, last), last);
    const groups = B.composeEncounters(p.enemies, budget, slots, rng);
    groups.forEach((g, gi) => {
      // the deepest zone belongs to the objective and its guardian; regular groups stop one zone short
      const deep = Math.max(1, last - 1);
      const zone = zones[Math.min(deep, 1 + Math.round((gi * (deep - 1)) / Math.max(1, slots - 1)))];
      for (const ai of g.members) {
        const c = takeCell(zone, 7) || anyCell(1, 7);
        if (c) this.spawnEnemy(p.enemies[ai], c.x, c.y, 'normal', ai, null, gi);
      }
    });
    // people
    p.npcs.forEach((n, i) => {
      const c = fixCell(Math.min(last, i === 0 ? 0 : Math.ceil(last / 2)), 3);
      if (!c) return;
      const stock = n.trader ? rng.shuffle(p.items.map((_, k) => k)).slice(0, 4).map((k) => this.rollItem(k, 0.1)) : [];
      this.addActor({ kind: 'npc', side: 'neutral', name: n.name, key: `${this.prefix}n${i}`, x: c.x, y: c.y, maxHp: 30 + 10 * this.tier, hp: 30 + 10 * this.tier, atk: 4 + this.tier, def: 1, abilities: [], npc: i, attitude: n.attitude, stock, gifted: false, chat: [], met: false });
    });
    // shrine (boon choice), chests, readable lore
    const mid = Math.max(1, Math.floor(last / 2));
    let c = fixCell(mid, 5);
    if (c) this.props.push({ type: 'shrine', x: c.x, y: c.y, name: 'Shrine', used: false });
    const chests = 2 + (rng.chance(0.5) ? 1 : 0);
    for (let i = 0; i < chests; i++) { c = fixCell(rng.int(1, last), 8); if (c) this.props.push({ type: 'chest', x: c.x, y: c.y, name: 'Cache', used: false }); }
    p.lore.forEach((text, i) => { c = fixCell(Math.min(last, Math.round((i * last) / 3)), 2); if (c) this.props.push({ type: 'lore', x: c.x, y: c.y, name: 'Inscription', text, used: false }); });

    // landmarks: scenery the director named and drew. Solid, never in a corridor (fixCell), and some burn or burst.
    const lm = p.landmarks || [];
    for (let i = 0, n = lm.length ? 10 + rng.int(0, 6) : 0; i < n; i++) {
      const li = i % lm.length; c = openCell(3);
      if (c) this.props.push({ type: 'landmark', x: c.x, y: c.y, name: lm[li].name, key: `${this.prefix}l${li}`, nature: lm[li].nature, used: false });
    }
    if (this.hero.spark < 1) this.hero.spark = 1;
    this.initLaw();
    this.updateFov();
  }

  // ---------- the law of the region ----------
  initLaw() {
    const { w, h, tiles } = this.map, rng = this.rng.fork('law');
    if (this.law === 'tide') {
      // shallows: liquid within two steps of land. They drain at low tide and flood again at high.
      const sh = this.shoal = new Uint8Array(w * h);
      for (let ring = 1; ring <= 2; ring++) for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const k = y * w + x; if (tiles[k] !== T.WATER || sh[k]) continue;
        for (const [dx, dy] of DIRS) { const n = k + dx + dy * w; if (ring === 1 ? isWalkableTile(tiles[n]) : sh[n] === 1) { sh[k] = ring; break; } }
      }
    } else if (this.law === 'thicket') {
      this.grass0 = Uint8Array.from(tiles, (t) => (t === T.GRASS ? 1 : 0));
      for (const a of this.actors) if (a.side === 'foe' && a.rank === 'normal' && !a.hidden && tiles[this.i(a.x, a.y)] === T.GRASS) { a.hidden = true; a.concealed = true; }
    } else if (this.law === 'creep') {
      let n = 0; for (const t of tiles) if (t === T.HAZARD) n++;
      this.hazLeft = Math.round(w * h * 0.035);
      if (!n) { // nothing to spread from: seed a few patches well away from the start
        for (let k = 0; k < 4; k++) { const z = this.map.zones[rng.int(1, this.map.zones.length - 1)], c = rng.pick(z.cells); if (tiles[c] === T.FLOOR && !this.propAt(c % w, (c / w) | 0) && !this.actorAt(c % w, (c / w) | 0)) tiles[c] = T.HAZARD; }
      }
    } else if (this.law === 'gale') {
      this.wind = rng.pick(DIRS);
    }
  }
  sight() { return this.law === 'dark' ? 5 : this.gust > 0 ? 4 : B.FOV_RADIUS; }
  // how close the hero can get before something that is not yet alert notices
  notice() {
    const p = this.player;
    if (this.law === 'dark') return 4;
    if (this.law === 'thicket' && this.tile(p.x, p.y) === T.GRASS) return 2.5;
    return Math.min(7.5, this.sight());
  }
  windName() { const [dx, dy] = this.wind || [0, 0]; return dx > 0 ? 'east' : dx < 0 ? 'west' : dy > 0 ? 'south' : 'north'; }
  // one short line for the HUD: what the law is doing right now
  lawStatus() {
    const t = this.turn;
    if (this.law === 'tide') { const ph = t % TIDE.period; return this.tideLow ? `Shallows open for ${TIDE.period - ph} more turns` : `Flooded. Draws back in ${TIDE.high - ph}`; }
    if (this.law === 'gale') { const ph = t % GALE.period; return this.gust > 0 ? `Blowing ${this.windName()}` : `Blows ${this.windName()} in ${GALE.period - 1 - ph}`; }
    if (this.law === 'barrage') return this.falling.length ? 'Incoming: leave the marked ground' : 'Quiet, for now';
    if (this.law === 'dark') return 'Unseen blows strike twice as hard';
    if (this.law === 'thicket') return this.tile(this.player.x, this.player.y) === T.GRASS ? 'You are hidden in the growth' : 'Growth hides what stands in it';
    if (this.law === 'creep') return 'Spreading';
    return '';
  }
  nearestDry(x, y) {
    for (let r = 1; r <= 9; r++) {
      let best = null;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const nx = x + dx, ny = y + dy;
        if (!this.inb(nx, ny) || !this.free(nx, ny) || this.shoal[this.i(nx, ny)] || this.tile(nx, ny) === T.HAZARD) continue;
        if (!best || Math.abs(dx) + Math.abs(dy) < best.d) best = { x: nx, y: ny, d: Math.abs(dx) + Math.abs(dy) };
      }
      if (best) return best;
    }
    return null;
  }
  setTide(low) {
    const { w, tiles } = this.map, liquid = this.pack.liquidName;
    this.tideLow = low;
    for (let k = 0; k < tiles.length; k++) {
      if (!this.shoal[k]) continue;
      if (low) { if (tiles[k] === T.WATER) tiles[k] = T.FLOOR; continue; }
      if (!isWalkableTile(tiles[k]) || tiles[k] === T.ICE || tiles[k] === T.EXIT) continue;
      tiles[k] = T.WATER; this.fire[k] = 0; this.scorch[k] = 0;
    }
    if (!low) for (const a of this.actors.slice()) {
      if (a.hp <= 0 || !this.shoal[this.i(a.x, a.y)] || this.tile(a.x, a.y) !== T.WATER) continue;
      if (a.kind === 'enemy' && a.rank !== 'boss') { this.log(`${a.name} is swept away by the ${liquid}.`, 'good'); this.kill(a, this.player); continue; }
      const c = this.nearestDry(a.x, a.y);
      if (c) { this.ev('move', { id: a.id, fx: a.x, fy: a.y, tx: c.x, ty: c.y, fast: true }); a.x = c.x; a.y = c.y; }
      if (a.rank !== 'boss' && a.kind !== 'npc') { if (a === this.player) this.log(`The ${liquid} takes your feet and throws you ashore.`, 'bad'); this.damage(a, a.maxHp * 0.15, 'phys', null, { pierce: true, dot: true }); }
    }
    this.log(low ? `The ${liquid} draws back. The shallows lie open.` : `The ${liquid} floods back over the shallows.`, 'story');
    this.ev('law', { kind: 'tide', low }); this.ev('sfx', { name: 'door' });
  }
  blowGust() {
    const [dx, dy] = this.wind, liquid = this.pack.liquidName;
    const sheltered = (a) => { for (let s = 1; s <= 2; s++) { const x = a.x - dx * s, y = a.y - dy * s; if (this.tile(x, y) === T.WALL || this.propAt(x, y)) return true; } return false; };
    const list = this.actors.filter((a) => a.hp > 0 && a.kind !== 'npc' && a.rank !== 'boss').sort((a, b) => (b.x * dx + b.y * dy) - (a.x * dx + a.y * dy));
    for (const a of list) {
      if (a.hp <= 0 || sheltered(a)) continue;
      const sx = a.x, sy = a.y;
      for (let s = 0; s < 2; s++) {
        const nx = a.x + dx, ny = a.y + dy, tl = this.tile(nx, ny);
        if (tl === T.WATER) {
          if (a.kind === 'enemy') { this.ev('move', { id: a.id, fx: sx, fy: sy, tx: nx, ty: ny, fast: true }); a.x = nx; a.y = ny; this.log(`${a.name} is blown into the ${liquid}.`, 'good'); this.kill(a, this.player); }
          else { if (a === this.player) this.log(`The wind drags you through the ${liquid}.`, 'bad'); this.damage(a, a.maxHp * 0.15, 'phys', null, { pierce: true, dot: true }); }
          break;
        }
        if (!this.free(nx, ny)) break;
        a.x = nx; a.y = ny;
      }
      if (a.hp > 0 && (a.x !== sx || a.y !== sy)) this.ev('move', { id: a.id, fx: sx, fy: sy, tx: a.x, ty: a.y, fast: true });
    }
    this.gust = 3; this.ev('law', { kind: 'gale' }); this.ev('shake', { amt: 5 });
    this.log(`${this.lawName || 'The wind'} hits, blowing ${this.windName()}.`, 'story');
    if (this.player.hp > 0) this.pickup();
  }
  tickLaw() {
    const law = this.law; if (law === 'none' || this.over) return;
    const { w, tiles } = this.map, p = this.player, t = this.turn, name = this.lawName;
    if (law === 'tide') {
      const ph = t % TIDE.period;
      if (ph === TIDE.high) this.setTide(true);
      else if (ph === TIDE.period - 3 && this.tideLow) this.log(`The ${this.pack.liquidName} is turning. Get off the shallows.`, 'bad');
      else if (ph === 0) this.setTide(false);
    } else if (law === 'gale') {
      if (this.gust > 0) this.gust--;
      const ph = t % GALE.period;
      if (ph === GALE.warn) { this.log(`${name || 'The wind'} is rising. It will blow ${this.windName()}: get a wall at your back.`, 'bad'); this.ev('sfx', { name: 'ui' }); }
      else if (ph === GALE.period - 1) this.blowGust();
    } else if (law === 'barrage') {
      const amount = (2 + 1.5 * this.tier) * this.diff.dmg;
      for (const f of this.falling) {
        if (f.at !== t) continue;
        const k = this.i(f.x, f.y), a = this.actorAt(f.x, f.y);
        if (a && a.kind !== 'npc') this.damage(a, amount, 'phys', null, { pierce: true, dot: true });
        if (tiles[k] === T.FLOOR || tiles[k] === T.GRASS) tiles[k] = T.RUBBLE;
      }
      const hit = this.falling.filter((f) => f.at === t);
      if (hit.length) { this.ev('area', { cells: hit, element: 'fire' }); this.ev('shake', { amt: 5 }); this.ev('sfx', { name: 'hit' }); }
      this.falling = this.falling.filter((f) => f.at > t);
      if (t % BARRAGE.period === 4) {
        const want = 3 + this.tier, cells = [];
        const ok = (x, y) => this.walkable(x, y) && this.tile(x, y) !== T.EXIT && !this.propAt(x, y) && this.actorAt(x, y)?.kind !== 'npc' && !cells.some((c) => c.x === x && c.y === y);
        if (this.rng.chance(0.25) && ok(p.x, p.y)) cells.push({ x: p.x, y: p.y });
        for (let n = 0; n < 40 && cells.length < want; n++) { const x = p.x + this.rng.int(-5, 5), y = p.y + this.rng.int(-5, 5); if (this.inb(x, y) && ok(x, y)) cells.push({ x, y }); }
        for (const c of cells) this.falling.push({ x: c.x, y: c.y, at: t + BARRAGE.fuse });
        if (cells.length) { if (!this.warned) { this.warned = true; this.log(`${name || 'Something'} is coming down. The marked ground is struck in two turns.`, 'bad'); } this.ev('sfx', { name: 'ui' }); }
      }
    } else if (law === 'creep') {
      if (t % 8 !== 0 || this.hazLeft <= 0) return;
      const src = []; for (let k = 0; k < tiles.length; k++) if (tiles[k] === T.HAZARD) src.push(k);
      let grew = false;
      for (const k of src) {
        if (this.hazLeft <= 0 || !this.rng.chance(0.04)) continue;
        const [dx, dy] = this.rng.pick(DIRS), n = k + dx + dy * w, x = n % w, y = (n / w) | 0;
        if (![T.FLOOR, T.GRASS, T.RUBBLE].includes(tiles[n]) || this.propAt(x, y) || this.actorAt(x, y)?.kind === 'npc') continue;
        if (manh(x, y, this.map.exit.x, this.map.exit.y) < 2) continue;
        tiles[n] = T.HAZARD; this.hazLeft--; grew = true;
      }
      if (grew && !this.warned) { this.warned = true; this.log(`The ${this.pack.hazardName} is spreading.`, 'bad'); }
    } else if (law === 'thicket') {
      if (t % 6 !== 0) return;
      for (let k = 0; k < tiles.length; k++) if (this.grass0[k] && tiles[k] === T.FLOOR && !this.fire[k] && this.rng.chance(0.12)) { tiles[k] = T.GRASS; this.scorch[k] = 0; }
    }
  }

  addActor(a) {
    const actor = { id: this.nextId++, st: {}, abilities: [], awake: a.side !== 'foe', stunGuard: 0, ...a };
    this.actors.push(actor); return actor;
  }
  spawnEnemy(arch, x, y, rank = 'normal', archIdx = -1, key = null, group = -1) {
    const role = ROLES[arch.role];
    const st = B.enemyStats(arch, this.tier, this.diffKey, rank);
    return this.addActor({
      kind: 'enemy', side: 'foe', name: arch.name, key: key || (archIdx >= 0 ? `${this.prefix}e${archIdx}` : `${this.prefix}boss`), x, y,
      ...st, hp: st.maxHp, role: arch.role, ai: role.ai, range: role.range, element: arch.element, weak: arch.weak, resist: arch.resist,
      abilities: arch.abilities.map((a) => ({ ...a, cd: this.rng.int(0, 2) })), trait: arch.trait, rank, arch, group,
      xp: B.enemyXp(arch, this.tier, rank), gold: B.enemyGold(arch, this.tier, rank, this.rng), hidden: role.ai === 'ambush' && rank === 'normal',
      innateHaste: !!role.haste, traitUsed: false,
    });
  }
  rollItem(k, bonus = 0) {
    const rarity = B.rollRarity(this.tier, this.rng, bonus);
    return makeItem(this.pack.items[k], this.tier, rarity, `${this.prefix}i${k}`);
  }
  randomItem(bonus = 0, filter = null) {
    const idxs = this.pack.items.map((_, i) => i).filter((i) => !filter || filter(this.pack.items[i]));
    return this.rollItem(this.rng.pick(idxs.length ? idxs : [0]), bonus);
  }

  // ---------- queries ----------
  i(x, y) { return y * this.map.w + x; }
  inb(x, y) { return x >= 0 && y >= 0 && x < this.map.w && y < this.map.h; }
  tile(x, y) { return this.inb(x, y) ? this.map.tiles[this.i(x, y)] : T.WALL; }
  walkable(x, y) { return isWalkableTile(this.tile(x, y)); } // a sealed exit is still floor: it must never wall anything off
  actorAt(x, y) { for (const a of this.actors) if (a.x === x && a.y === y && a.hp > 0) return a; return null; }
  propAt(x, y) { return this.props.find((p) => p.x === x && p.y === y && !p.gone) || null; }
  free(x, y) { return this.walkable(x, y) && !this.actorAt(x, y) && !this.propAt(x, y); }
  blocksLight = (idx) => this.map.tiles[idx] === T.WALL;
  los(ax, ay, bx, by) { return hasLineOfSight(this.map, ax, ay, bx, by, this.blocksLight); }
  hostile(a, b) { return (a.side === 'hero' && b.side === 'foe') || (a.side === 'foe' && b.side === 'hero'); }
  foesOf(a) { return this.actors.filter((b) => b.hp > 0 && this.hostile(a, b)); }
  visibleFoes() { return this.actors.filter((a) => a.side === 'foe' && a.hp > 0 && !a.hidden && this.visible[this.i(a.x, a.y)]); }
  inCombat() { return this.actors.some((a) => a.side === 'foe' && a.hp > 0 && a.awake && !a.hidden && dist(a.x, a.y, this.player.x, this.player.y) < 10); }
  freeNear(x, y, r, used = null) {
    const cands = [];
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const nx = x + dx, ny = y + dy;
      if ((dx || dy) && this.inb(nx, ny) && this.free(nx, ny) && this.tile(nx, ny) !== T.HAZARD && !(used && used.has(this.i(nx, ny)))) cands.push({ x: nx, y: ny, d: Math.abs(dx) + Math.abs(dy) });
    }
    if (!cands.length) return null;
    cands.sort((a, b) => a.d - b.d);
    const c = cands[this.rng.int(0, Math.min(2, cands.length - 1))];
    if (used) used.add(this.i(c.x, c.y));
    return c;
  }
  ev(type, data = {}) { this.events.push({ type, ...data }); }
  log(text, tone = '') { this.ev('log', { text, tone }); }
  drain() { const e = this.events; this.events = []; return e; }

  updateFov() {
    const p = this.player;
    this.visible = computeFov(this.map, p.x, p.y, this.sight(), this.blocksLight);
    for (let k = 0; k < this.visible.length; k++) if (this.visible[k]) this.seen[k] = 1;
    for (const a of this.actors) {
      if (a.side !== 'foe' || a.hp <= 0) continue;
      const d = dist(a.x, a.y, p.x, p.y);
      if (a.hidden) { if (d <= 2.9 && this.visible[this.i(a.x, a.y)]) { a.hidden = false; a.awake = true; a.ambush = !a.concealed; this.ev('reveal', { id: a.id }); this.log(`${a.name} bursts from hiding!`, 'bad'); } continue; }
      if (!a.awake && this.visible[this.i(a.x, a.y)] && d <= this.notice()) this.wake(a);
    }
  }
  wake(a) {
    if (a.awake) return;
    a.awake = true; this.ev('alert', { id: a.id });
    if (a.rank === 'boss' && a.arch.taunt) this.ev('bark', { id: a.id, text: a.arch.taunt });
    for (const b of this.actors) if (b !== a && b.side === 'foe' && !b.awake && !b.hidden && b.group === a.group && a.group >= 0 && dist(a.x, a.y, b.x, b.y) < 9) { b.awake = true; this.ev('alert', { id: b.id }); }
  }

  // ---------- damage, statuses ----------
  has(a, s) { return !!a.st[s]; }
  addStatus(target, status, turns, src, extra = {}) {
    if (target.hp <= 0) return;
    if (status === 'stun') { if (target.stunGuard > 0 || target.rank === 'boss' && this.rng.chance(0.5)) { this.ev('float', { x: target.x, y: target.y, text: 'resists', color: '#bbb' }); return; } target.stunGuard = turns + 3; }
    if (status === 'burn' && (this.tile(target.x, target.y) === T.ICE)) return;
    const cur = target.st[status];
    target.st[status] = { turns: Math.max(cur?.turns || 0, turns), dot: Math.max(cur?.dot || 0, extra.dot || 0), amount: (cur?.amount || 0) + (extra.amount || 0) };
    this.ev('status', { id: target.id, status, x: target.x, y: target.y });
  }
  damage(target, amount, element, src, opt = {}) {
    if (target.hp <= 0) return 0;
    let dmg = amount;
    if (src) {
      if (this.has(src, 'weak')) dmg *= 0.7;
      if (this.has(src, 'rage')) dmg *= 1.3;
      if (src.ambush) { dmg *= 1.6; src.ambush = false; }
      if (src === this.player && target.side === 'foe' && !target.awake && (this.law === 'dark' || this.law === 'thicket')) { dmg *= 2; this.ev('float', { x: target.x, y: target.y, text: 'unseen!', color: '#ffe95a' }); }
    }
    if (this.has(target, 'frail')) dmg *= 1.35;
    let tag = '';
    if (target.weak === element) { dmg *= 1.5; tag = 'weak'; this.learn(target, 'weak'); }
    else if (target.resist === element) { dmg *= 0.5; tag = 'resist'; this.learn(target, 'resist'); }
    if (target === this.player && heroStats(this.hero).ward === element) dmg *= 0.5;
    const crit = !opt.noCrit && src && this.rng.chance(0.08);
    if (crit) dmg *= 1.6;
    if (!opt.dot) dmg *= this.rng.float(0.85, 1.15);
    dmg = Math.round(dmg);
    if (!opt.pierce) dmg -= target.def;
    dmg = Math.max(1, dmg);
    const sh = target.st.shield;
    if (sh && sh.amount > 0) { const ab = Math.min(sh.amount, dmg); sh.amount -= ab; dmg -= ab; if (sh.amount <= 0) delete target.st.shield; if (dmg <= 0) { this.ev('float', { x: target.x, y: target.y, text: 'blocked', color: '#9cf' }); return 0; } }
    target.hp -= dmg;
    this.ev('dmg', { id: target.id, x: target.x, y: target.y, amount: dmg, element, crit, tag, player: target === this.player });
    if (target.side === 'foe' && !target.awake) this.wake(target);
    if (target.hidden) target.hidden = false;
    if (target === this.player) this.perf.minHpFrac = Math.min(this.perf.minHpFrac, Math.max(0, target.hp) / target.maxHp);
    if (src && src.hp > 0 && !opt.dot && !opt.noReflect) {
      if (src === this.player) { const l = heroStats(this.hero).leech; if (l) this.heal(src, Math.max(1, Math.round(dmg * l)), true); }
      if (target === this.player && manh(src.x, src.y, target.x, target.y) === 1) { const th = heroStats(this.hero).thorns; if (th) this.damage(src, th, 'phys', null, { pierce: true, noCrit: true, dot: true }); }
    }
    if (target.hp <= 0) this.kill(target, src);
    else if (target.trait && !target.traitUsed) {
      if (target.trait.trigger === 'on_hit' && src && this.rng.chance(0.35)) this.fireTrait(target);
      if (target.trait.trigger === 'low_hp' && target.hp < target.maxHp * 0.4) { target.traitUsed = true; this.fireTrait(target); }
    }
    return dmg;
  }
  fireTrait(a) {
    if (a.trait.text) this.log(`${a.name}: ${a.trait.text}`, 'bad');
    this.resolve(a, a.trait.ability, a.x, a.y, 0.8);
  }
  heal(target, amount, quiet = false) {
    if (target.hp <= 0) return;
    const before = target.hp; target.hp = Math.min(target.maxHp, target.hp + amount);
    if (target.hp > before) this.ev('heal', { id: target.id, x: target.x, y: target.y, amount: target.hp - before, quiet });
  }
  learn(a, what) {
    if (a.kind !== 'enemy') return;
    const c = (this.codex[a.name] ||= {});
    if (!c[what]) { c[what] = a[what]; }
  }
  kill(a, src) {
    a.hp = 0;
    this.ev('die', { id: a.id, x: a.x, y: a.y, name: a.name, boss: a.rank === 'boss' });
    if (a === this.player) { this.over = 'dead'; this.perf.deaths++; return; }
    if (a.kind === 'enemy') {
      this.perf.kills++;
      if (a.trait && a.trait.trigger === 'on_death') this.fireTrait(a);
      if (!a.summoned) {
        this.gainXp(a.xp);
        if (a.gold) this.items.push({ x: a.x, y: a.y, gold: a.gold });
        if (a.rank === 'elite' || (a.rank === 'normal' && this.rng.chance(B.healDropChance(this.diffKey) + 0.06))) {
          const heal = this.rng.chance(0.55);
          this.items.push({ x: a.x, y: a.y, item: this.randomItem(a.rank === 'elite' ? 0.25 : 0, heal ? (it) => it.type === 'consumable' : null) });
        }
      }
      if (a.rank === 'boss') {
        if (a.arch.lastWords) this.ev('bark', { id: a.id, text: a.arch.lastWords, x: a.x, y: a.y });
        this.items.push({ x: a.x, y: a.y, item: this.randomItem(0.6, (it) => it.type !== 'consumable') });
        this.facts.push(`slew ${a.name}`);
        if (this.objective.kind === 'slay') this.progress();
      }
    } else if (a.kind === 'npc') { this.facts.push(`${a.name} died`); }
  }
  gainXp(n) {
    const h = this.hero;
    h.xp += Math.round(n * (1 + heroStats(h).insight));
    while (h.xp >= B.xpForLevel(h.level)) {
      h.xp -= B.xpForLevel(h.level); h.level++;
      this.syncPlayer(); this.heal(this.player, Math.ceil(this.player.maxHp * 0.35));
      h.spark = Math.min(B.MAX_SPARK, h.spark + 1);
      this.ev('levelup', { level: h.level });
      this.log(`You reach level ${h.level}.`, 'good');
    }
  }
  syncPlayer() { // re-derive player stats after level/gear changes
    const s = heroStats(this.hero), p = this.player;
    const delta = s.maxHp - p.maxHp;
    p.maxHp = s.maxHp; p.atk = s.atk; p.def = s.def;
    if (delta > 0) p.hp += delta; p.hp = Math.min(p.hp, p.maxHp);
    this.hero.hp = p.hp;
  }

  // ---------- abilities ----------
  // cells an ability would touch if aimed at (tx,ty); used by both resolution and the targeting preview
  area(user, ab, tx, ty) {
    const cells = [];
    const push = (x, y) => { if (this.inb(x, y) && this.tile(x, y) !== T.WALL) cells.push({ x, y }); };
    if (ab.shape === 'self') push(user.x, user.y);
    else if (ab.shape === 'melee') push(tx, ty);
    else if (ab.shape === 'bolt') {
      let end = { x: tx, y: ty };
      for (const c of lineCells(user.x, user.y, tx, ty)) { if (this.tile(c.x, c.y) === T.WALL) break; end = c; const a = this.actorAt(c.x, c.y); if (a && this.hostile(user, a) && !a.hidden) break; }
      push(end.x, end.y);
    } else if (ab.shape === 'line') {
      const dx = tx - user.x, dy = ty - user.y, len = Math.hypot(dx, dy) || 1;
      const ex = Math.round(user.x + (dx / len) * ab.range), ey = Math.round(user.y + (dy / len) * ab.range);
      for (const c of lineCells(user.x, user.y, ex, ey)) { if (this.tile(c.x, c.y) === T.WALL) break; push(c.x, c.y); }
    } else {
      const cx = ab.shape === 'nova' ? user.x : tx, cy = ab.shape === 'nova' ? user.y : ty, r = ab.radius || 1;
      for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
        if (dist(x, y, cx, cy) > r + 0.5) continue;
        if (ab.shape === 'nova' && x === cx && y === cy) continue;
        if (this.inb(x, y) && this.los(cx, cy, x, y)) push(x, y);
      }
    }
    return cells;
  }
  canTarget(user, ab, tx, ty) {
    if (ab.shape === 'self' || ab.shape === 'nova') return true;
    if (!this.inb(tx, ty) || (tx === user.x && ty === user.y)) return false;
    if (ab.shape === 'melee') return manh(user.x, user.y, tx, ty) === 1;
    if (ab.shape === 'line') return true;
    return dist(user.x, user.y, tx, ty) <= ab.range + 0.5 && this.tile(tx, ty) !== T.WALL && this.los(user.x, user.y, tx, ty);
  }
  resolve(user, ab, tx, ty, boost = 1) {
    const cells = this.area(user, ab, tx, ty);
    const el = ab.element;
    if (ab.shape === 'bolt' || ab.shape === 'line') this.ev('proj', { fx: user.x, fy: user.y, tx: cells.length ? cells[cells.length - 1].x : tx, ty: cells.length ? cells[cells.length - 1].y : ty, element: el });
    if (ab.shape !== 'melee' && ab.shape !== 'self') this.ev('area', { cells: ab.shape === 'bolt' ? cells.slice(-1) : cells, element: el });
    else if (ab.shape === 'melee') this.ev('attack', { id: user.id, tx, ty });
    const targets = [];
    for (const c of cells) { const a = this.actorAt(c.x, c.y); if (a && this.hostile(user, a) && !targets.includes(a)) targets.push(a); }
    for (const e of ab.effects) {
      const n = B.effectNumbers(e, ab.shape, user, boost);
      switch (e.kind) {
        case 'damage': for (const t of targets) this.damage(t, n.amount, el, user); break;
        case 'drain': { let total = 0; for (const t of targets) total += this.damage(t, n.amount, el, user); if (total) this.heal(user, Math.ceil(total / 2)); break; }
        case 'heal': this.heal(user, n.amount); break;
        case 'shield': this.addStatus(user, 'shield', n.turns, user, { amount: n.amount }); break;
        case 'status':
          if (GOOD(e.status)) this.addStatus(user, e.status, n.turns, user);
          else for (const t of targets) this.addStatus(t, e.status, n.turns, user, { dot: n.dot });
          break;
        case 'push': case 'pull': for (const t of targets) this.shove(t, user, e.kind === 'push' ? n.dist : -n.dist); break;
        case 'blink': {
          const dest = cells[cells.length - 1];
          const spot = dest && this.free(dest.x, dest.y) ? dest : dest && this.freeNear(dest.x, dest.y, 1);
          if (spot) { this.ev('blink', { id: user.id, fx: user.x, fy: user.y, tx: spot.x, ty: spot.y }); user.x = spot.x; user.y = spot.y; }
          break;
        }
        case 'summon': this.summon(user, n.count); break;
        case 'terrain': {
          const cs = ab.shape === 'self' ? DIRS.map(([dx, dy]) => ({ x: user.x + dx, y: user.y + dy })) : cells;
          for (const c of cs) this.terrain(c.x, c.y, e.terrain, n.turns);
          break;
        }
      }
    }
    return targets.length;
  }
  shove(t, from, d) {
    if (t.hp <= 0 || t.rank === 'boss') return;
    let dx = Math.sign(t.x - from.x), dy = Math.sign(t.y - from.y);
    if (Math.abs(t.x - from.x) >= Math.abs(t.y - from.y)) dy = 0; else dx = 0;
    if (d < 0) { dx = -dx; dy = -dy; d = -d; }
    const sx = t.x, sy = t.y;
    for (let k = 0; k < d; k++) {
      const nx = t.x + dx, ny = t.y + dy;
      if (nx === from.x && ny === from.y) break;
      const tl = this.tile(nx, ny);
      if (tl === T.WATER) { t.x = nx; t.y = ny; this.ev('move', { id: t.id, fx: sx, fy: sy, tx: nx, ty: ny, fast: true }); this.log(`${t.name} is hurled into the ${this.pack.liquidName}!`, 'good'); if (t === this.player) { this.damage(t, t.maxHp * 0.15, 'phys', null, { pierce: true, dot: true }); t.x = sx; t.y = sy; } else this.kill(t, from); return; }
      if (!this.walkable(nx, ny) || this.actorAt(nx, ny) || this.propAt(nx, ny)) { // slammed
        this.damage(t, Math.max(2, from.atk * 0.5), 'phys', null, { dot: true }); this.addStatus(t, 'stun', 1, from); break;
      }
      t.x = nx; t.y = ny;
    }
    if (t.x !== sx || t.y !== sy) this.ev('move', { id: t.id, fx: sx, fy: sy, tx: t.x, ty: t.y, fast: true });
  }
  summon(user, count) {
    const mine = this.actors.filter((a) => a.hp > 0 && a.summoner === user.id).length;
    for (let k = 0; k < count && mine + k < 2; k++) {
      const c = this.freeNear(user.x, user.y, 2); if (!c) return;
      let m;
      if (user.side === 'foe') {
        const arch = this.pack.enemies.find((e) => e.role === 'swarm') || this.pack.enemies[0];
        m = this.spawnEnemy(arch, c.x, c.y, 'minion', this.pack.enemies.indexOf(arch), null, user.group);
        m.awake = true; m.hidden = false;
      } else {
        m = this.addActor({ kind: 'ally', side: 'hero', name: 'Summoned Aid', key: 'ally', x: c.x, y: c.y, maxHp: 8 + 4 * this.hero.level, hp: 8 + 4 * this.hero.level, atk: 2 + this.hero.level, def: 0, ttl: 14 });
      }
      m.summoned = true; m.summoner = user.id;
      this.ev('spawn', { id: m.id, x: c.x, y: c.y });
    }
  }
  // systemic terrain: fire burns grass and spreads, melts ice; frost freezes liquid and douses fire; clouds linger and ignite
  terrain(x, y, kind, turns) {
    if (!this.inb(x, y)) return;
    const k = this.i(x, y), t = this.map.tiles[k];
    if (t === T.WALL || t === T.EXIT) return;
    if (kind === 'fire') {
      if (t === T.WATER) return;
      if (t === T.ICE) { this.map.tiles[k] = T.WATER; this.iceT[k] = 0; this.ev('tile', { x, y }); const a = this.actorAt(x, y); if (a) { const c = this.freeNear(x, y, 1); if (c) { a.x = c.x; a.y = c.y; this.ev('move', { id: a.id, fx: x, fy: y, tx: c.x, ty: c.y, fast: true }); } } return; }
      if (this.cloud[k]) { this.cloud[k] = 0; this.explode(x, y); }
      this.fire[k] = Math.max(this.fire[k], t === T.GRASS ? turns + 2 : turns);
    } else if (kind === 'ice') {
      this.fire[k] = 0;
      if (t === T.WATER) { this.map.tiles[k] = T.ICE; this.iceT[k] = turns * 4 + 6; this.ev('tile', { x, y }); }
      const a = this.actorAt(x, y); if (a) this.addStatus(a, 'slow', 2, null);
    } else if (kind === 'cloud') {
      if (this.fire[k]) { this.explode(x, y); return; }
      this.cloud[k] = Math.max(this.cloud[k], turns + 1);
    }
  }
  explode(x, y, mult = 1) {
    this.ev('area', { cells: [{ x, y }, ...DIRS.map(([dx, dy]) => ({ x: x + dx, y: y + dy }))], element: 'fire' }); this.ev('shake', { amt: 6 });
    for (const [dx, dy] of [[0, 0], ...DIRS]) { const a = this.actorAt(x + dx, y + dy); if (a && a.kind !== 'npc') this.damage(a, (3 + this.tier * 2) * mult, 'fire', null, { dot: true }); }
  }
  tickTerrain() {
    const { w, h, tiles } = this.map; const spread = [];
    for (let k = 0; k < w * h; k++) {
      if (this.fire[k]) {
        const x = k % w, y = (k / w) | 0;
        if (tiles[k] === T.GRASS) { tiles[k] = T.FLOOR; this.scorch[k] = 1; this.ev('tile', { x, y }); }
        for (const [dx, dy] of DIRS) { const nk = k + dx + dy * w; if (tiles[nk] === T.GRASS && !this.fire[nk] && this.rng.chance(0.4)) spread.push(nk); if (this.cloud[nk]) spread.push(nk); }
        for (const [dx, dy] of [[0, 0], ...DIRS]) { // scenery that burns or bursts
          const pr = this.propAt(x + dx, y + dy); if (!pr || pr.type !== 'landmark' || pr.nature === 'stone') continue;
          pr.gone = true;
          if (pr.nature === 'volatile') { this.log(`${pr.name} bursts!`, 'bad'); this.explode(pr.x, pr.y, 1.6); for (const [ex, ey] of DIRS) spread.push(k + dx + ex + (dy + ey) * w); }
          else { this.log(`${pr.name} burns away.`); spread.push(k + dx + dy * w); }
        }
        this.fire[k]--;
      }
      if (this.cloud[k]) this.cloud[k]--;
      if (this.iceT[k] && --this.iceT[k] === 0 && tiles[k] === T.ICE && !this.actorAt(k % w, (k / w) | 0)) { tiles[k] = T.WATER; this.ev('tile', { x: k % w, y: (k / w) | 0 }); }
    }
    for (const nk of spread) this.terrain(nk % w, (nk / w) | 0, 'fire', 3);
  }
  tileEffects(a) { // what standing somewhere does to you
    const k = this.i(a.x, a.y), dot = 2 + this.tier;
    if (this.fire[k]) { this.damage(a, dot, 'fire', null, { dot: true, pierce: true }); this.addStatus(a, 'burn', 2, null, { dot: Math.ceil(dot / 2) }); }
    if (a.hp > 0 && this.cloud[k]) this.addStatus(a, 'poison', 3, null, { dot: Math.ceil(dot / 2) });
    if (a.hp > 0 && this.map.tiles[k] === T.HAZARD) this.damage(a, dot + 1, this.pack.boss.element === 'frost' ? 'frost' : 'fire', null, { dot: true, pierce: true });
  }
  tickStatuses(a) {
    for (const s of Object.keys(a.st)) {
      const st = a.st[s];
      if (!st) continue; // removed by an earlier tick this turn (a broken shield, a cleansing trait)
      if (s === 'burn' || s === 'poison') this.damage(a, st.dot || 1, s === 'burn' ? 'fire' : 'venom', null, { dot: true, pierce: true });
      if (s === 'regen') this.heal(a, Math.max(1, Math.ceil(a.maxHp * 0.05)), true);
      if (a.hp <= 0) return;
      if (a.st[s] === st && --st.turns <= 0) delete a.st[s];
    }
    if (a.stunGuard > 0) a.stunGuard--;
    for (const ab of a.abilities) if (ab.cd > 0) ab.cd--;
  }

  // ---------- player actions (each returns true when a turn was spent) ----------
  basicAttack(user, target) {
    this.ev('attack', { id: user.id, tx: target.x, ty: target.y });
    const w = user === this.player ? this.hero.weapon : null;
    const el = w ? w.element : user.element || 'phys';
    this.damage(target, user.atk, el, user);
    if (w && w.onHit && target.hp > 0 && this.rng.chance(w.nums.procChance)) this.addStatus(target, w.onHit, 2, user, { dot: Math.max(1, Math.round(user.atk * 0.3)) });
  }
  move(dx, dy) {
    if (this.over) return false;
    const p = this.player, nx = p.x + dx, ny = p.y + dy;
    const a = this.actorAt(nx, ny);
    if (a) {
      if (a.side === 'foe') { this.basicAttack(p, a); return this.endTurn(); }
      if (a.kind === 'npc') { this.ev('modal', { kind: 'talk', id: a.id }); return false; }
      a.x = p.x; a.y = p.y; this.ev('move', { id: a.id, fx: nx, fy: ny, tx: a.x, ty: a.y }); // swap with ally
    }
    const prop = this.propAt(nx, ny);
    if (prop) return this.interact(prop);
    if (!this.walkable(nx, ny)) return false;
    this.ev('move', { id: p.id, fx: p.x, fy: p.y, tx: nx, ty: ny });
    p.x = nx; p.y = ny;
    this.pickup();
    if (this.tile(nx, ny) === T.EXIT) { if (this.exitOpen) { this.ev('modal', { kind: 'exit' }); return true; } this.log('The way on is sealed until your task here is done.'); }
    return this.endTurn();
  }
  pickup() {
    const p = this.player, h = this.hero;
    for (let k = this.items.length - 1; k >= 0; k--) {
      const it = this.items[k]; if (it.x !== p.x || it.y !== p.y) continue;
      if (it.gold) { h.gold += it.gold; this.ev('float', { x: p.x, y: p.y, text: `+${it.gold}g`, color: '#f4dc7a' }); this.ev('sfx', { name: 'gold' }); this.items.splice(k, 1); }
      else if (this.give(it.item)) this.items.splice(k, 1);
    }
  }
  give(item) {
    const h = this.hero;
    if (item.type === 'consumable') {
      const stack = h.consumables.find((c) => c.name === item.name && c.rarity === item.rarity);
      if (stack) stack.qty++;
      else if (h.consumables.length < B.MAX_CONSUMABLES) h.consumables.push({ ...item, qty: 1 });
      else { this.log(`No room for ${item.name}.`); return false; }
    } else {
      if (h.bag.length >= 8) { this.log(`Your pack is full; ${item.name} stays where it is.`); return false; }
      h.bag.push(item);
    }
    this.ev('sfx', { name: 'pickup' }); this.log(`Found ${B.RARITY[item.rarity] !== 'common' ? B.RARITY[item.rarity] + ' ' : ''}${item.name}.`, 'good');
    this.ev('got', { item });
    return true;
  }
  equip(bagIdx) {
    const h = this.hero, it = h.bag[bagIdx]; if (!it) return;
    if (it.type === 'weapon') { h.bag[bagIdx] = h.weapon; h.weapon = it; }
    else if (h.charms.length < B.MAX_CHARMS) { h.charms.push(it); h.bag.splice(bagIdx, 1); }
    else { h.bag[bagIdx] = h.charms.shift(); h.charms.push(it); }
    this.syncPlayer(); this.ev('sfx', { name: 'equip' });
  }
  unequipCharm(i) { const h = this.hero; if (h.charms[i] && h.bag.length < 8) { h.bag.push(h.charms.splice(i, 1)[0]); this.syncPlayer(); } }
  interact(prop) {
    const o = this.objective;
    switch (prop.type) {
      case 'chest': prop.gone = true; this.ev('sfx', { name: 'door' }); { const it = this.randomItem(0.25); if (!this.give(it)) this.items.push({ x: prop.x, y: prop.y, item: it }); const g = this.rng.int(4, 8 + 4 * this.tier); this.hero.gold += g; this.ev('float', { x: prop.x, y: prop.y, text: `+${g}g`, color: '#f4dc7a' }); } return this.endTurn();
      case 'landmark': return false;
      case 'lore': if (!prop.used) { prop.used = true; this.gainXp(4 + this.tier); } this.ev('modal', { kind: 'lore', text: prop.text }); return false;
      case 'shrine': if (prop.used) { this.log('The shrine is spent.'); return false; } this.ev('modal', { kind: 'boon', source: 'shrine', prop }); return false;
      case 'relic': prop.gone = true; this.log(`You take the ${prop.name}.`, 'good'); this.progress(); return this.endTurn();
      case 'captive': prop.gone = true; this.log(`${prop.name} is free.`, 'good'); this.facts.push(`freed ${prop.name}`); this.progress(); return this.endTurn();
      case 'device':
        if (prop.used) return false;
        prop.used = true; this.log(`The ${prop.name} answers your touch.`, 'good'); this.progress();
        if (!o.done) this.spawnWave(prop.x, prop.y, 1.6 + 0.4 * this.tier, 4);
        return this.endTurn();
    }
    return false;
  }
  attackAt(x, y) { // weapon attack beyond arm's length (reach / ranged weapons)
    const p = this.player, w = this.hero.weapon, range = w ? w.nums.range : 1;
    const a = this.actorAt(x, y);
    if (!a || a.side !== 'foe' || a.hidden) return false;
    const d = dist(p.x, p.y, x, y);
    if (manh(p.x, p.y, x, y) === 1) { this.basicAttack(p, a); return this.endTurn(); }
    if (range < 2 || d > range + 0.5 || !this.los(p.x, p.y, x, y)) return false;
    this.ev('proj', { fx: p.x, fy: p.y, tx: x, ty: y, element: w.element });
    this.basicAttack(p, a); return this.endTurn();
  }
  cast(slot, x, y) {
    const p = this.player, ab = p.abilities[slot];
    if (!ab || ab.cd > 0 || this.over) return false;
    if (!this.canTarget(p, ab, x, y)) return false;
    this.ev('cast', { id: p.id, name: ab.name, element: ab.element });
    this.resolve(p, ab, x, y);
    ab.cd = ab.cooldown;
    return this.endTurn();
  }
  useConsumable(i, x, y) {
    const h = this.hero, c = h.consumables[i], p = this.player;
    if (!c || this.over) return false;
    if (!this.canTarget(p, c.ability, x ?? p.x, y ?? p.y)) return false;
    this.ev('cast', { id: p.id, name: c.name, element: c.ability.element });
    this.resolve(p, c.ability, x ?? p.x, y ?? p.y, c.nums.boost || 1.15);
    if (--c.qty <= 0) h.consumables.splice(i, 1);
    return this.endTurn();
  }
  wait() { return this.over ? false : this.endTurn(); }
  // an improvised action already judged by the director: engine rolls and applies it
  improvise(spec, x, y) {
    const h = this.hero, p = this.player;
    if (h.spark <= 0 || this.over) return null;
    h.spark--;
    const chance = { safe: 0.85, risky: 0.6, desperate: 0.38 }[spec.risk] - (this.diffKey === 'nightmare' ? 0.05 : 0);
    const ok = this.rng.chance(chance);
    this.ev('sfx', { name: 'spark' });
    if (ok) {
      const ab = { ...spec.success, range: Math.max(spec.success.range, 5) };
      const tx = this.canTarget(p, ab, x, y) ? x : p.x, ty = this.canTarget(p, ab, x, y) ? y : p.y;
      this.resolve(p, ab, tx, ty, { safe: 1.0, risky: 1.35, desperate: 1.75 }[spec.risk]);
    } else {
      if (spec.failHurts) this.damage(p, p.maxHp * 0.07 * spec.failHurts, 'phys', null, { pierce: true, dot: true });
      if (spec.fail && p.hp > 0) this.resolve(p, spec.fail, p.x, p.y, 0.8);
    }
    this.endTurn();
    return { ok, chance };
  }

  // ---------- world turn ----------
  endTurn() {
    const p = this.player;
    if (p.hp > 0 && (this.has(p, 'haste') || (heroStats(this.hero).swift && this.rng.chance(heroStats(this.hero).swift))) && !this.bonusUsed) {
      this.bonusUsed = true; this.updateFov(); this.ev('float', { x: p.x, y: p.y, text: 'swift', color: '#9f9' }); return true;
    }
    this.bonusUsed = false;
    do { this.worldTick(); } while (!this.over && this.player.hp > 0 && this.has(this.player, 'stun') && (this.log('You are stunned.', 'bad'), true));
    return true;
  }
  worldTick() {
    const p = this.player;
    this.turn++;
    if (p.hp > 0) { this.tileEffects(p); if (p.hp > 0) this.tickStatuses(p); }
    this.updateFov();
    // one distance field per turn drives all pursuit
    // fixtures (props, people) are solid: leave them out or pursuers get stuck trying to walk through one
    const fixed = new Set();
    for (const q of this.props) if (!q.gone) fixed.add(this.i(q.x, q.y));
    for (const a of this.actors) if (a.kind === 'npc' && a.hp > 0) fixed.add(this.i(a.x, a.y));
    const open = (k) => isWalkableTile(this.map.tiles[k]) && !fixed.has(k);
    this.dmap = dijkstraMap(this.map, [{ x: p.x, y: p.y }], open, 40);
    // a second field that routes around hazards, fire and gas, so pursuers path around danger instead of stalling at it
    this.dsafe = dijkstraMap(this.map, [{ x: p.x, y: p.y }], (k) => open(k) && this.map.tiles[k] !== T.HAZARD && !this.fire[k] && !this.cloud[k], 60);
    for (const a of this.actors.slice()) {
      if (a === p || a.hp <= 0 || a.kind === 'npc') continue;
      if (a.ttl && --a.ttl <= 0) { a.hp = 0; this.ev('die', { id: a.id, x: a.x, y: a.y, quiet: true }); continue; }
      this.tileEffects(a); if (a.hp <= 0) continue;
      const stunned = this.has(a, 'stun'), slowed = this.has(a, 'slow') && this.turn % 2 === 0;
      this.tickStatuses(a); if (a.hp <= 0 || stunned || slowed) continue;
      const acts = (a.innateHaste && this.turn % 2 === 0) || this.has(a, 'haste') ? 2 : 1;
      for (let n = 0; n < acts && a.hp > 0 && p.hp > 0; n++) a.side === 'foe' ? this.enemyAct(a) : this.allyAct(a);
    }
    this.tickTerrain();
    this.tickLaw();
    this.actors = this.actors.filter((a) => a.hp > 0 || a === p);
    // out-of-combat recovery, capped by difficulty so attrition still matters
    const hs = heroStats(this.hero);
    if (p.hp > 0) {
      if (hs.mend && this.turn % hs.mend === 0) this.heal(p, 1, true);
      if (!this.inCombat() && this.turn % 3 === 0 && p.hp < p.maxHp * B.REGEN_CAP[this.diffKey]) this.heal(p, Math.max(1, Math.round(p.maxHp / 45)), true);
      this.hero.hp = p.hp;
    }
    this.checkTwist();
    this.updateFov();
  }
  stepToward(a, lower = true) {
    const { w } = this.map, here = this.i(a.x, a.y);
    // use the safe field when it reaches this actor; otherwise (standing in danger, or no safe route) take the direct one
    const field = this.dsafe[here] >= 0 && a.rank !== 'boss' ? this.dsafe : this.dmap;
    let best = null, bv = field[here];
    if (bv < 0) return false;
    for (const [dx, dy] of this.rng.shuffle(DIRS)) {
      const nx = a.x + dx, ny = a.y + dy, k = ny * w + nx, v = field[k];
      if (v < 0 || !this.free(nx, ny)) continue;
      if (lower ? v < bv : v > bv) { bv = v; best = { x: nx, y: ny }; }
    }
    if (!best) return false;
    this.ev('move', { id: a.id, fx: a.x, fy: a.y, tx: best.x, ty: best.y }); a.x = best.x; a.y = best.y; return true;
  }
  enemyAct(a) {
    const p = this.player;
    if (!a.awake || a.hidden) return;
    const d = dist(a.x, a.y, p.x, p.y), adj = manh(a.x, a.y, p.x, p.y) === 1, sees = d <= this.sight() + 0.5 && this.los(a.x, a.y, p.x, p.y);
    // prefer the nearest hero-side target when one is adjacent (allies draw attacks)
    let tgt = p; if (!adj) { const near = this.actors.find((b) => b.side === 'hero' && b.hp > 0 && manh(a.x, a.y, b.x, b.y) === 1); if (near) tgt = near; }
    const tAdj = manh(a.x, a.y, tgt.x, tgt.y) === 1;
    for (const ab of a.abilities) {
      if (ab.cd > 0 || !this.rng.chance(a.rank === 'boss' ? 0.85 : 0.65)) continue;
      let use = false;
      const has = (k) => ab.effects.some((e) => e.kind === k);
      if (ab.shape === 'self') use = (has('heal') && a.hp < a.maxHp * 0.55) || (has('shield') && !this.has(a, 'shield') && d < 7) || (has('summon') && d < 8) || (ab.effects.some((e) => e.kind === 'status') && d < 6) || (has('terrain') && adj);
      else if (ab.shape === 'melee') use = adj;
      else if (ab.shape === 'nova') use = d <= ab.radius + 0.5;
      else use = sees && d <= ab.range + 0.5 && (d > 1.5 || ab.shape !== 'burst');
      if (!use) continue;
      this.ev('cast', { id: a.id, name: ab.name, element: ab.element, foe: true });
      this.resolve(a, ab, p.x, p.y); ab.cd = ab.cooldown + (a.rank === 'boss' ? 0 : 1);
      return;
    }
    if (a.ai === 'kite') {
      if (d < 2.5 && this.rng.chance(0.6) && this.stepToward(a, false)) return;
      if (sees && d <= a.range + 0.5) { this.ev('proj', { fx: a.x, fy: a.y, tx: p.x, ty: p.y, element: a.element }); this.basicAttack(a, p); return; }
      this.stepToward(a); return;
    }
    if (tAdj) { this.basicAttack(a, tgt); return; }
    if (a.hp < a.maxHp * 0.25 && a.role === 'skirmisher' && this.rng.chance(0.5)) { if (this.stepToward(a, false)) return; }
    this.stepToward(a);
  }
  allyAct(a) {
    const foe = this.actors.find((b) => b.side === 'foe' && b.hp > 0 && !b.hidden && manh(a.x, a.y, b.x, b.y) === 1);
    if (foe) { this.basicAttack(a, foe); return; }
    if (this.dmap[this.i(a.x, a.y)] > 2) this.stepToward(a);
  }
  spawnWave(x, y, budget, radius, awake = true) {
    const archs = this.pack.enemies; let left = budget, n = 0;
    while (left > 0.3 && n < 6) {
      const arch = this.rng.pick(archs), c = this.freeNear(x, y, radius);
      if (!c) break;
      if (manh(c.x, c.y, this.player.x, this.player.y) < 2) { n++; continue; }
      const e = this.spawnEnemy(arch, c.x, c.y, 'normal', archs.indexOf(arch), null, 500 + this.turn);
      e.awake = awake; e.hidden = false; this.ev('spawn', { id: e.id, x: c.x, y: c.y });
      left -= B.enemyCost(arch); n++;
    }
  }
  checkTwist() {
    if (this.twistFired || this.over) return;
    const t = this.pack.twist, o = this.objective, b = this.boss;
    const fire = t.when === 'early' ? this.turn >= 35
      : t.when === 'mid' ? (o.need > 1 && o.have >= Math.ceil(o.need / 2)) || (b && b.hp > 0 && b.hp < b.maxHp * 0.6) || this.turn >= 260
      : o.done;
    if (!fire) return;
    this.twistFired = true;
    const p = this.player;
    let kind = t.kind;
    const npc = this.actors.find((a) => a.kind === 'npc' && a.hp > 0);
    if (kind === 'betrayal' && !npc) kind = 'ambush';
    if (kind === 'ambush') this.spawnWave(p.x, p.y, 1.8 + 0.5 * this.tier * this.pressure, 5);
    else if (kind === 'reinforce') { const at = b && b.hp > 0 ? b : this.map.exit; this.spawnWave(at.x, at.y, 2 + 0.5 * this.tier, 4); for (const a of this.actors) if (a.side === 'foe' && dist(a.x, a.y, p.x, p.y) < 14) a.awake = true; }
    else if (kind === 'collapse') {
      for (let n = 0; n < 7; n++) { const c = this.freeNear(p.x + this.rng.int(-7, 7), p.y + this.rng.int(-6, 6), 2); if (!c || manh(c.x, c.y, p.x, p.y) < 3) continue; for (const [dx, dy] of [[0, 0], ...DIRS]) { const x = c.x + dx, y = c.y + dy; if (this.tile(x, y) === T.FLOOR && !this.actorAt(x, y) && !this.propAt(x, y) && this.rng.chance(0.7)) { this.map.tiles[this.i(x, y)] = T.HAZARD; this.ev('tile', { x, y }); } } }
      this.ev('shake', { amt: 10 });
    } else if (kind === 'betrayal') { this.turnHostile(npc); }
    else if (kind === 'revelation') { this.seen.fill(1); this.hero.spark = Math.min(B.MAX_SPARK, this.hero.spark + 1); }
    this.facts.push(`twist: ${t.text.slice(0, 80)}`);
    this.ev('modal', { kind: 'twist', text: t.text, twist: kind });
  }
  turnHostile(npc) {
    const arch = { name: npc.name, role: 'brute', element: 'phys', abilities: this.pack.boss.abilities.slice(0, 1), trait: null };
    const st = B.enemyStats(arch, this.tier, this.diffKey, 'elite');
    Object.assign(npc, { kind: 'enemy', side: 'foe', ...st, hp: st.maxHp, role: 'brute', ai: 'chase', range: 1, element: 'phys', abilities: arch.abilities.map((a) => ({ ...a, cd: 1 })), rank: 'elite', arch, group: 777, awake: true, xp: B.enemyXp(arch, this.tier, 'elite'), gold: 10 * this.tier });
    this.facts.push(`${npc.name} turned on you`);
  }
  progress() {
    const o = this.objective;
    o.have = Math.min(o.need, o.have + 1);
    this.ev('sfx', { name: 'objective' });
    if (o.have >= o.need && !o.done) {
      o.done = true; this.facts.push(`completed: ${this.pack.objective.title}`);
      if (this.final) { this.over = 'won'; this.ev('modal', { kind: 'won' }); }
      else this.ev('modal', { kind: 'decision' });
    }
  }
  // the player's end-of-region choice; rewards are engine-defined kinds, flavour is the director's
  decide(i) {
    const op = this.pack.decision.options[i]; if (!op || this.decided) return null;
    this.decided = true; this.exitOpen = true;
    const h = this.hero, p = this.player;
    let detail = null;
    switch (op.reward) {
      case 'heal': this.heal(p, p.maxHp); for (const s of Object.keys(p.st)) if (STATUSES[s].bad) delete p.st[s]; break;
      case 'gold': detail = 25 + 20 * this.tier; h.gold += detail; break;
      case 'spark': h.spark = B.MAX_SPARK; break;
      case 'item': detail = this.randomItem(0.7, (it) => it.type !== 'consumable'); detail.rarity = Math.max(1, detail.rarity); detail.nums = B.itemNumbers(detail, detail.tier, detail.rarity); if (!this.give(detail)) this.items.push({ x: p.x, y: p.y, item: detail }); break;
      case 'ally': { const n = this.pack.npcs[0]; h.ally = { name: n ? n.name : this.pack.objective.target, key: n ? `${this.prefix}n0` : 'ally' }; break; }
      case 'boon': this.ev('modal', { kind: 'boon', source: 'decision' }); break;
    }
    this.facts.push(op.ledger || `chose: ${op.label}`);
    this.hero.hp = p.hp;
    this.ev('tile', { x: this.map.exit.x, y: this.map.exit.y });
    if (this.tile(p.x, p.y) === T.EXIT && op.reward !== 'boon') this.ev('modal', { kind: 'exit' }); // already standing on it
    return { op, detail };
  }
  learnBoon(ab, replace = -1) {
    const p = this.player, h = this.hero, fresh = { ...ab };
    if (replace >= 0 && replace < h.abilities.length) { h.abilities[replace] = fresh; p.abilities[replace] = { ...fresh, cd: 0 }; }
    else if (h.abilities.length < B.MAX_ABILITIES) { h.abilities.push(fresh); p.abilities.push({ ...fresh, cd: 0 }); }
    else return false;
    this.ev('sfx', { name: 'levelup' }); return true;
  }
  buy(npc, k) {
    const it = npc.stock[k], h = this.hero; if (!it || h.gold < it.price) return false;
    if (!this.give(it)) return false; h.gold -= it.price; npc.stock.splice(k, 1); return true;
  }
  sell(bagIdx) { const h = this.hero, it = h.bag[bagIdx]; if (!it) return; h.gold += Math.max(1, Math.round(it.price * 0.4)); h.bag.splice(bagIdx, 1); this.ev('sfx', { name: 'gold' }); }

  // ---------- text views for the director ----------
  describeNearby() {
    const p = this.player, out = [];
    const dir = (x, y) => { const dx = x - p.x, dy = y - p.y; return `${Math.abs(dy) > Math.abs(dx) / 2 ? (dy < 0 ? 'N' : 'S') : ''}${Math.abs(dx) > Math.abs(dy) / 2 ? (dx < 0 ? 'W' : 'E') : ''}`; };
    for (const a of this.actors) {
      if (a === p || a.hp <= 0 || a.hidden || !this.visible[this.i(a.x, a.y)]) continue;
      out.push(`#${a.id} ${a.name} (${a.side === 'foe' ? 'enemy' : a.kind}, ${Math.round(dist(a.x, a.y, p.x, p.y))} tiles ${dir(a.x, a.y)}, ${Math.round((a.hp / a.maxHp) * 100)}% health${Object.keys(a.st).length ? ', ' + Object.keys(a.st).join('/') : ''})`);
    }
    const feats = new Set();
    for (let y = p.y - 4; y <= p.y + 4; y++) for (let x = p.x - 4; x <= p.x + 4; x++) {
      if (!this.inb(x, y) || !this.visible[this.i(x, y)]) continue;
      const t = this.tile(x, y), k = this.i(x, y);
      if (t === T.WATER) feats.add(this.pack.liquidName); if (t === T.GRASS) feats.add('dry growth (flammable)'); if (t === T.HAZARD) feats.add(this.pack.hazardName);
      if (t === T.WALL) feats.add('walls'); if (t === T.RUBBLE) feats.add('rubble'); if (this.fire[k]) feats.add('fire'); if (this.cloud[k]) feats.add('toxic cloud'); if (t === T.ICE) feats.add('ice');
    }
    for (const pr of this.props) if (!pr.gone && this.visible[this.i(pr.x, pr.y)]) feats.add(pr.name);
    if (this.law !== 'none') feats.add(`${this.lawName || this.law} (${this.lawStatus().toLowerCase()})`);
    if (this.shoal && this.tideLow) feats.add('drained shallows that will flood again');
    return { actors: out, features: [...feats] };
  }
  summary() { // compact state for ledger / next-region prompts
    const h = this.hero;
    return { level: h.level, weapon: h.weapon?.name, abilities: h.abilities.map((a) => a.name), charms: h.charms.map((c) => c.name), gold: h.gold, hpFrac: +(this.player.hp / this.player.maxHp).toFixed(2), ally: h.ally?.name || null };
  }
}
