// Grid pathfinding: A* (4-directional, Manhattan heuristic, binary heap) and BFS distance maps.
// `passable(i)` receives a cell index (y*w+x), not a tile type.

export function findPath(map, from, to, passable, opts = {}) {
  const { maxNodes = 4000, allowAdjacent = false } = opts, { w, h } = map;
  const inside = (p) => p.x >= 0 && p.y >= 0 && p.x < w && p.y < h;
  if (!inside(from) || !inside(to)) return [];
  const start = from.y * w + from.x, goal = to.y * w + to.x;
  const man = (i) => Math.abs((i % w) - to.x) + Math.abs(((i / w) | 0) - to.y);
  // with allowAdjacent any neighbour of `to` is a goal, so the heuristic is one step shorter
  const hOf = allowAdjacent ? (i) => Math.max(0, man(i) - 1) : man;
  const done = allowAdjacent ? (i) => man(i) === 1 : (i) => i === goal;
  if (start === goal || done(start) || (!allowAdjacent && !passable(goal))) return [];

  const gs = new Int32Array(w * h).fill(-1), parent = new Int32Array(w * h).fill(-1), closed = new Uint8Array(w * h);
  const K = w + h + 1; // heap key = f*K + h: lowest f first, ties to the node nearest the goal
  const keys = [], ids = [];
  const push = (key, id) => {
    let i = keys.length; keys.push(key); ids.push(id);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      keys[i] = keys[p]; ids[i] = ids[p]; i = p;
    }
    keys[i] = key; ids[i] = id;
  };
  const pop = () => {
    const top = ids[0], key = keys.pop(), id = ids.pop(), n = keys.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= key) break;
        keys[i] = keys[c]; ids[i] = ids[c]; i = c;
      }
      keys[i] = key; ids[i] = id;
    }
    return top;
  };

  gs[start] = 0;
  push(hOf(start) * (K + 1), start);
  for (let expanded = 0; keys.length && expanded < maxNodes;) {
    const cur = pop();
    if (closed[cur]) continue; // stale heap entry
    if (done(cur)) {
      const path = [];
      for (let c = cur; c !== start; c = parent[c]) path.push({ x: c % w, y: (c / w) | 0 });
      return path.reverse();
    }
    closed[cur] = 1; expanded++;
    const x = cur % w, y = (cur / w) | 0;
    for (let k = 0; k < 4; k++) {
      const nx = x + (k === 0) - (k === 1), ny = y + (k === 2) - (k === 3);
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const n = ny * w + nx, ng = gs[cur] + 1;
      if (closed[n] || !passable(n) || (gs[n] >= 0 && gs[n] <= ng)) continue;
      gs[n] = ng; parent[n] = cur;
      const hh = hOf(n);
      push((ng + hh) * K + hh, n);
    }
  }
  return [];
}

// Multi-source step distances (BFS). Sources are 0 even if not passable; -1 = unreachable
// or farther than maxDist.
export function dijkstraMap(map, sources, passable, maxDist = 255) {
  const { w, h } = map, dist = new Int16Array(w * h).fill(-1), queue = [];
  for (const s of sources) {
    if (s.x < 0 || s.y < 0 || s.x >= w || s.y >= h) continue;
    const i = s.y * w + s.x;
    if (dist[i] < 0) { dist[i] = 0; queue.push(i); }
  }
  for (let q = 0; q < queue.length; q++) {
    const cur = queue[q], x = cur % w, y = (cur / w) | 0;
    if (dist[cur] >= maxDist) continue;
    for (let k = 0; k < 4; k++) {
      const nx = x + (k === 0) - (k === 1), ny = y + (k === 2) - (k === 3);
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const n = ny * w + nx;
      if (dist[n] < 0 && passable(n)) { dist[n] = dist[cur] + 1; queue.push(n); }
    }
  }
  return dist;
}
