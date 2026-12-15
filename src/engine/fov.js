// Field of view (symmetric shadowcasting, after Albert Ford) and line-of-sight helpers.
// `blocksLight(i)` receives a cell index (y*w+x), not a tile type.

export function computeFov(map, ox, oy, radius, blocksLight) {
  const { w, h } = map, vis = new Uint8Array(w * h);
  if (ox < 0 || oy < 0 || ox >= w || oy >= h) return vis;
  vis[oy * w + ox] = 1;
  const r2 = (radius + 0.5) ** 2; // round the view off into a disc
  for (let q = 0; q < 4; q++) {
    // rows are scanned outward per quadrant; slopes are exact fractions [num, den] so that
    // rounding ties behave identically from both ends (this is what makes the result symmetric)
    const stack = [[1, -1, 1, 1, 1]]; // depth, startNum, startDen, endNum, endDen
    while (stack.length) {
      let [d, sn, sd, en, ed] = stack.pop();
      if (d > radius) continue;
      const min = Math.floor((2 * d * sn + sd) / (2 * sd)); // round(d*start), ties up
      const max = Math.ceil((2 * d * en - ed) / (2 * ed));  // round(d*end), ties down
      let prev = -1; // -1 none, 0 floor, 1 wall
      for (let c = min; c <= max; c++) {
        const x = q === 0 ? ox + c : q === 1 ? ox + d : q === 2 ? ox + c : ox - d;
        const y = q === 0 ? oy - d : q === 1 ? oy + c : q === 2 ? oy + d : oy + c;
        const inside = x >= 0 && y >= 0 && x < w && y < h;
        const wall = !inside || !!blocksLight(y * w + x);
        // walls are shown whenever scanned; floors only if their centre is inside the cone
        if (inside && c * c + d * d <= r2 && (wall || (c * sd >= d * sn && c * ed <= d * en))) vis[y * w + x] = 1;
        if (prev === 1 && !wall) { sn = 2 * c - 1; sd = 2 * d; }
        if (prev === 0 && wall) stack.push([d + 1, sn, sd, 2 * c - 1, 2 * d]);
        prev = wall ? 1 : 0;
      }
      if (prev === 0) stack.push([d + 1, sn, sd, en, ed]);
    }
  }
  return vis;
}

// Bresenham line from (x0,y0) to (x1,y1): excludes the origin, includes the end.
export function lineCells(x0, y0, x1, y1) {
  const out = [], dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx - dy, x = x0, y = y0;
  while (x !== x1 || y !== y1) {
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
    out.push({ x, y });
  }
  return out;
}

// True if no cell strictly between the endpoints blocks light (endpoints never block).
export function hasLineOfSight(map, x0, y0, x1, y1, blocksLight) {
  const cells = lineCells(x0, y0, x1, y1);
  for (let i = 0; i < cells.length - 1; i++) {
    const { x, y } = cells[i];
    if (x < 0 || y < 0 || x >= map.w || y >= map.h || blocksLight(y * map.w + x)) return false;
  }
  return true;
}
