// Small DOM toolkit and the text descriptions the UI shows for engine objects.
// Everything that came from the model is inserted with textContent, never as markup.
import { STATUSES } from '../engine/constants.js';
import { RARITY } from '../engine/balance.js';

export const $ = (id) => document.getElementById(id);
export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'style') n.style.cssText = v; else n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return n;
}

// ----- modal (one at a time; callers queue) -----
let onClose = null;
export function openModal(node, { wide = false, closable = false, onclose = null } = {}) {
  const box = $('modal-box'); box.className = wide ? 'wide' : ''; box.replaceChildren(node);
  $('modal').hidden = false; onClose = closable ? (onclose || (() => {})) : null;
  const f = box.querySelector('[autofocus]') || box.querySelector('button, input'); if (f) { f.focus(); setTimeout(() => f.focus(), 30); }
}
export function closeModal() { $('modal').hidden = true; $('modal-box').replaceChildren(); onClose = null; }
export const modalOpen = () => !$('modal').hidden;
export function escapeModal() { if (!modalOpen() || !onClose) return false; const fn = onClose; closeModal(); fn(); return true; }

export function screen(node) { const s = $('screen'); if (node) { s.replaceChildren(node); s.classList.add('on'); s.scrollTop = 0; } else { s.classList.remove('on'); s.replaceChildren(); } }
export const screenOpen = () => $('screen').classList.contains('on');

export function banner(title, text) {
  const old = $('banner'), b = old.cloneNode(false); b.hidden = false;
  b.append(el('h2', { text: title }), text ? el('p', { text }) : null); old.replaceWith(b);
  clearTimeout(banner.t); banner.t = setTimeout(() => { b.hidden = true; }, 5600);
}
export function addLog(text, tone = '') { const log = $('log'); log.append(el('div', { class: tone, text })); while (log.children.length > 7) log.firstChild.remove(); }

export function tip(node, x, y) {
  const t = $('tip'); if (!node) { t.hidden = true; return; }
  t.replaceChildren(node); t.hidden = false;
  const r = t.getBoundingClientRect(); t.style.left = Math.min(window.innerWidth - r.width - 8, x + 16) + 'px'; t.style.top = Math.max(8, Math.min(window.innerHeight - r.height - 8, y + 16)) + 'px';
}
export function hoverTip(node, make) { node.addEventListener('mouseenter', (e) => tip(make(), e.clientX, e.clientY)); node.addEventListener('mousemove', (e) => tip(make(), e.clientX, e.clientY)); node.addEventListener('mouseleave', () => tip(null)); }

// ----- descriptions -----
const PIPS = ['', '●○○', '●●○', '●●●'];
const SHAPE = { self: () => 'On yourself', melee: () => 'Adjacent target', bolt: (a) => `One target, range ${a.range}`, line: (a) => `Line of ${a.range}, pierces`, burst: (a) => `Blast (radius ${a.radius}) within ${a.range}`, nova: (a) => `Everything within ${a.radius} of you` };
const TERRAIN = { fire: 'sets the ground alight', cloud: 'leaves a toxic cloud', ice: 'freezes the ground and liquid' };
export function effectText(e) {
  switch (e.kind) {
    case 'damage': return `Damage ${PIPS[e.power]}`;
    case 'drain': return `Drain ${PIPS[e.power]} (heals you)`;
    case 'heal': return `Heal ${PIPS[e.power]}`;
    case 'shield': return `Shield ${PIPS[e.power]}`;
    case 'status': return `${STATUSES[e.status].bad ? 'Inflicts' : 'Grants'} ${STATUSES[e.status].label.toLowerCase()} ${PIPS[e.power]}`;
    case 'push': return `Push ${e.power} (walls stun, liquid drowns)`;
    case 'pull': return `Pull ${e.power}`;
    case 'blink': return 'You teleport to the target';
    case 'summon': return 'Summons aid';
    case 'terrain': return TERRAIN[e.terrain][0].toUpperCase() + TERRAIN[e.terrain].slice(1);
  }
  return e.kind;
}
export function abilityTip(ab, extra) {
  return el('div', {}, el('b', { text: ab.name }), ab.desc ? el('div', { text: ab.desc }) : null,
    el('div', { class: 'tag', text: `${ab.element} · ${SHAPE[ab.shape](ab)}` }),
    ...ab.effects.map((e) => el('div', { text: '• ' + effectText(e) })),
    el('div', { class: 'tag', text: extra || `Recharges in ${ab.cooldown} turns` }));
}
const PASSIVE = { vigor: (n) => `+${n.maxHp} max health`, might: (n) => `+${n.atk} attack`, guard: (n) => `+${n.def} defense`, thorns: (n) => `Attackers take ${n.thorns}`, leech: (n) => `Heal ${Math.round(n.leech * 100)}% of damage dealt`, mending: (n) => `Mend 1 health every ${n.mend} turns`, ward: () => 'Halves damage of its element', swift: (n) => `${Math.round(n.swift * 100)}% chance of a free extra action`, insight: (n) => `+${Math.round(n.insight * 100)}% experience` };
export function itemLine(it) {
  if (it.type === 'weapon') return `${it.element} · +${it.nums.atk} attack · ${it.reach === 'melee' ? 'melee' : it.reach === 'reach' ? 'reach 2' : 'range 5'}${it.onHit ? ` · may ${it.onHit}` : ''}`;
  if (it.type === 'charm') return (PASSIVE[it.passive]?.(it.nums) || it.passive) + (it.passive === 'ward' ? ` (${it.element})` : '');
  return it.ability.effects.map(effectText).join(', ') + ` · ${SHAPE[it.ability.shape](it.ability).toLowerCase()}`;
}
export function itemTip(it) {
  return el('div', {}, el('b', { class: 'r' + it.rarity, text: it.name }), el('div', { class: 'tag', text: `${RARITY[it.rarity]} ${it.type}` }), it.desc ? el('div', { text: it.desc }) : null, el('div', { text: itemLine(it) }));
}
export const rewardLabel = { boon: 'Learn a new power', item: 'A fine piece of gear', heal: 'Full recovery', gold: 'A purse of gold', spark: 'Sparks restored', ally: 'A companion joins you' };
