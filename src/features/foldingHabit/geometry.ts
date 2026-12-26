/**
 * Plane geometry for folding a flat sheet. A fold line is a point P and a
 * unit normal n; the flap is the part of the sheet where (p - P) . n < 0.
 */
export interface Point {
  x: number;
  y: number;
}

export interface FoldLine {
  px: number;
  py: number;
  nx: number;
  ny: number;
}

export function signedDistance(line: Readonly<FoldLine>, x: number, y: number): number {
  return (x - line.px) * line.nx + (y - line.py) * line.ny;
}

/** Line through (x, y) running at `angle` radians (its direction). */
export function lineThrough(x: number, y: number, angle: number): FoldLine {
  return { px: x, py: y, nx: -Math.sin(angle), ny: Math.cos(angle) };
}

/** The same line with its sides swapped. */
export function flipped(line: Readonly<FoldLine>): FoldLine {
  return { px: line.px, py: line.py, nx: -line.nx, ny: -line.ny };
}

/** Direction angle of a line, folded into [0, pi). */
export function lineAngle(line: Readonly<FoldLine>): number {
  const angle = Math.atan2(line.nx, -line.ny);
  return ((angle % Math.PI) + Math.PI) % Math.PI;
}

export function rectangle(width: number, height: number): Point[] {
  return [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
}

/**
 * Keeps the part of a convex polygon on one side of a line: side -1 keeps
 * the flap side, +1 the rest.
 */
export function clipPolygon(
  polygon: readonly Point[],
  line: Readonly<FoldLine>,
  side: 1 | -1,
): Point[] {
  const result: Point[] = [];
  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index]!;
    const b = polygon[(index + 1) % polygon.length]!;
    const da = signedDistance(line, a.x, a.y) * side;
    const db = signedDistance(line, b.x, b.y) * side;
    if (da >= 0) result.push(a);
    if (da >= 0 !== db >= 0) {
      const t = da / (da - db);
      result.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return result;
}

export function polygonArea(polygon: readonly Point[]): number {
  let area = 0;
  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index]!;
    const b = polygon[(index + 1) % polygon.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) / 2;
}

export function polygonCentroid(polygon: readonly Point[]): Point {
  let x = 0;
  let y = 0;
  for (const point of polygon) {
    x += point.x;
    y += point.y;
  }
  const count = Math.max(1, polygon.length);
  return { x: x / count, y: y / count };
}

/** The part of a line inside the sheet, or null if it misses. */
export function segmentInRectangle(
  line: Readonly<FoldLine>,
  width: number,
  height: number,
): [Point, Point] | null {
  const dx = -line.ny;
  const dy = line.nx;
  let t0 = -Infinity;
  let t1 = Infinity;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    return true;
  };
  if (
    !clip(-dx, line.px) ||
    !clip(dx, width - line.px) ||
    !clip(-dy, line.py) ||
    !clip(dy, height - line.py)
  ) {
    return null;
  }
  if (!(t1 - t0 > 1e-6)) return null;
  return [
    { x: line.px + dx * t0, y: line.py + dy * t0 },
    { x: line.px + dx * t1, y: line.py + dy * t1 },
  ];
}

/** Where two lines cross, or null if they are (nearly) parallel. */
export function intersectLines(a: Readonly<FoldLine>, b: Readonly<FoldLine>): Point | null {
  // a: n_a . p = c_a, b: n_b . p = c_b
  const determinant = a.nx * b.ny - a.ny * b.nx;
  if (Math.abs(determinant) < 1e-9) return null;
  const ca = a.nx * a.px + a.ny * a.py;
  const cb = b.nx * b.px + b.ny * b.py;
  return {
    x: (ca * b.ny - a.ny * cb) / determinant,
    y: (a.nx * cb - ca * b.nx) / determinant,
  };
}

/**
 * The fold that brings `from` onto `to`: the perpendicular bisector, with
 * the flap on the side of `from`. That is how a hand folds paper.
 */
export function bisectorFold(from: Point, to: Point): FoldLine | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length < 1e-6) return null;
  return {
    px: (from.x + to.x) / 2,
    py: (from.y + to.y) / 2,
    nx: dx / length,
    ny: dy / length,
  };
}

/**
 * Where a flap point lands, seen from above, when the flap is lifted by
 * `angle` around the fold line: p - n d (1 - cos angle). It is affine, so a
 * canvas can draw the whole flap with one transform [a, b, c, d, e, f].
 */
export function foldTransform(
  line: Readonly<FoldLine>,
  angle: number,
): [number, number, number, number, number, number] {
  const k = 1 - Math.cos(angle);
  const { nx, ny } = line;
  const offset = nx * line.px + ny * line.py;
  return [1 - k * nx * nx, -k * nx * ny, -k * nx * ny, 1 - k * ny * ny, k * nx * offset, k * ny * offset];
}

export function applyTransform(
  transform: readonly [number, number, number, number, number, number],
  point: Point,
): Point {
  const [a, b, c, d, e, f] = transform;
  return { x: a * point.x + c * point.y + e, y: b * point.x + d * point.y + f };
}

/** True when two lines are the same crease, within the given tolerances. */
export function sameLine(
  a: Readonly<FoldLine>,
  b: Readonly<FoldLine>,
  angleTolerance: number,
  distanceTolerance: number,
): boolean {
  let difference = Math.abs(lineAngle(a) - lineAngle(b));
  difference = Math.min(difference, Math.PI - difference);
  if (difference > angleTolerance) return false;
  return Math.abs(signedDistance(a, b.px, b.py)) <= distanceTolerance;
}
