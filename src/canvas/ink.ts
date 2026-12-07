// Helpers for freehand strokes. Points are stored as a flat array [x0,y0,x1,y1,...]
// relative to the stroke item's (x, y).

export function pathFromPoints(p: number[]): string {
  if (p.length < 2) return '';
  if (p.length === 2) return `M${p[0]} ${p[1]} l0.01 0`;
  let d = `M${p[0]} ${p[1]}`;
  for (let i = 2; i < p.length - 2; i += 2) {
    const mx = (p[i] + p[i + 2]) / 2;
    const my = (p[i + 1] + p[i + 3]) / 2;
    d += ` Q${p[i]} ${p[i + 1]} ${mx} ${my}`;
  }
  d += ` L${p[p.length - 2]} ${p[p.length - 1]}`;
  return d;
}

/** Drop points closer than `minDist` to the previous kept point. */
export function simplify(p: number[], minDist: number): number[] {
  if (p.length <= 4) return p;
  const out = [p[0], p[1]];
  const m2 = minDist * minDist;
  for (let i = 2; i < p.length - 2; i += 2) {
    const dx = p[i] - out[out.length - 2];
    const dy = p[i + 1] - out[out.length - 1];
    if (dx * dx + dy * dy >= m2) out.push(p[i], p[i + 1]);
  }
  out.push(p[p.length - 2], p[p.length - 1]);
  return out;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  let t = len ? ((px - ax) * dx + (py - ay) * dy) / len : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx - px;
  const cy = ay + t * dy - py;
  return Math.sqrt(cx * cx + cy * cy);
}

export function strokeHit(s: { x: number; y: number; w: number; h: number; points: number[]; width: number }, wx: number, wy: number, r: number) {
  const rr = r + s.width / 2;
  if (wx < s.x - rr || wy < s.y - rr || wx > s.x + s.w + rr || wy > s.y + s.h + rr) return false;
  const px = wx - s.x;
  const py = wy - s.y;
  const p = s.points;
  if (p.length === 2) return Math.hypot(px - p[0], py - p[1]) <= rr;
  for (let i = 0; i < p.length - 2; i += 2) if (distToSegment(px, py, p[i], p[i + 1], p[i + 2], p[i + 3]) <= rr) return true;
  return false;
}

/** Normalize absolute world points into a stroke item (origin at bbox top-left). */
export function makeStroke(abs: number[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < abs.length; i += 2) {
    minX = Math.min(minX, abs[i]); maxX = Math.max(maxX, abs[i]);
    minY = Math.min(minY, abs[i + 1]); maxY = Math.max(maxY, abs[i + 1]);
  }
  const prec = Math.max(0.01, (maxX - minX + maxY - minY) / 20000);
  const round = (v: number) => Math.round(v / prec) * prec;
  const points = abs.map((v, i) => +round(v - (i % 2 ? minY : minX)).toFixed(3));
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY, points };
}
