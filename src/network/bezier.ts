export interface Vec2 {
  x: number;
  z: number;
}

export interface CubicBezier2D {
  p0: Vec2;
  c1: Vec2;
  c2: Vec2;
  p3: Vec2;
}

export interface BezierSample {
  t: number;
  s: number; // cumulative arc length in meters
  x: number;
  z: number;
  tx: number; // unit tangent x
  tz: number; // unit tangent z
  rx: number; // unit right x (cross(tangent, UP) = (-tz, tx))
  rz: number; // unit right z
}

export function evalBezier2D(b: CubicBezier2D, t: number): Vec2 {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * b.p0.x + 3 * uu * t * b.c1.x + 3 * u * tt * b.c2.x + ttt * b.p3.x,
    z: uuu * b.p0.z + 3 * uu * t * b.c1.z + 3 * u * tt * b.c2.z + ttt * b.p3.z,
  };
}

export function evalBezierTangent2D(b: CubicBezier2D, t: number): Vec2 {
  const u = 1 - t;
  const dx =
    3 * u * u * (b.c1.x - b.p0.x) +
    6 * u * t * (b.c2.x - b.c1.x) +
    3 * t * t * (b.p3.x - b.c2.x);
  const dz =
    3 * u * u * (b.c1.z - b.p0.z) +
    6 * u * t * (b.c2.z - b.c1.z) +
    3 * t * t * (b.p3.z - b.c2.z);
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) {
    const fx = b.p3.x - b.p0.x;
    const fz = b.p3.z - b.p0.z;
    const fLen = Math.hypot(fx, fz) || 1;
    return { x: fx / fLen, z: fz / fLen };
  }
  return { x: dx / len, z: dz / len };
}

/**
 * Exact De Casteljau subdivision of a cubic Bezier curve at parameter t in (0, 1).
 * Preserves 100% geometric equivalence with zero drift when splitting existing roads.
 */
export function splitCubicBezier2D(
  b: CubicBezier2D,
  t: number,
): [CubicBezier2D, CubicBezier2D] {
  const lerpPt = (a: Vec2, c: Vec2): Vec2 => ({
    x: a.x + (c.x - a.x) * t,
    z: a.z + (c.z - a.z) * t,
  });

  const p01 = lerpPt(b.p0, b.c1);
  const p12 = lerpPt(b.c1, b.c2);
  const p23 = lerpPt(b.c2, b.p3);
  const p012 = lerpPt(p01, p12);
  const p123 = lerpPt(p12, p23);
  const mid = lerpPt(p012, p123);

  return [
    { p0: { ...b.p0 }, c1: p01, c2: p012, p3: mid },
    { p0: { ...mid }, c1: p123, c2: p23, p3: { ...b.p3 } },
  ];
}

/**
 * Constructs a straight cubic Bezier from A to B with evenly spaced control points.
 */
export function makeStraightBezier(a: Vec2, b: Vec2): CubicBezier2D {
  return {
    p0: { ...a },
    c1: { x: a.x + (b.x - a.x) / 3, z: a.z + (b.z - a.z) / 3 },
    c2: { x: a.x + ((b.x - a.x) * 2) / 3, z: a.z + ((b.z - a.z) * 2) / 3 },
    p3: { ...b },
  };
}

/**
 * Degree-elevates a Cities: Skylines 3-point quadratic curve (Start A -> Bend B -> End C)
 * into an exact cubic Bezier curve.
 */
export function makeQuadraticCurveBezier(a: Vec2, bend: Vec2, c: Vec2): CubicBezier2D {
  return {
    p0: { ...a },
    c1: { x: a.x + ((bend.x - a.x) * 2) / 3, z: a.z + ((bend.z - a.z) * 2) / 3 },
    c2: { x: c.x + ((bend.x - c.x) * 2) / 3, z: c.z + ((bend.z - c.z) * 2) / 3 },
    p3: { ...c },
  };
}

/**
 * Builds a C1-continuous cubic Bezier departing A along unit tangent dirA and arriving at B.
 */
export function makeTangentBezier(a: Vec2, dirA: Vec2, b: Vec2): CubicBezier2D {
  const dist = Math.hypot(b.x - a.x, b.z - a.z);
  const handle = dist * 0.38;
  const c1: Vec2 = { x: a.x + dirA.x * handle, z: a.z + dirA.z * handle };
  // Mirror angle subtly toward target for smooth S/C curves
  const toTargetX = b.x - c1.x;
  const toTargetZ = b.z - c1.z;
  const tLen = Math.hypot(toTargetX, toTargetZ) || 1;
  const c2: Vec2 = {
    x: b.x - (toTargetX / tLen) * handle * 0.85,
    z: b.z - (toTargetZ / tLen) * handle * 0.85,
  };
  return { p0: { ...a }, c1, c2, p3: { ...b } };
}

export function approximateBezierLength(b: CubicBezier2D, steps = 28): number {
  let len = 0;
  let prev = b.p0;
  for (let i = 1; i <= steps; i++) {
    const pt = evalBezier2D(b, i / steps);
    len += Math.hypot(pt.x - prev.x, pt.z - prev.z);
    prev = pt;
  }
  return len;
}

/**
 * Samples a cubic Bezier uniformly by arc-length between [startDist, endDist].
 */
export function sampleBezierUniform(
  b: CubicBezier2D,
  stepMeters = 4,
  trimStart = 0,
  trimEnd = 0,
): BezierSample[] {
  const lutSteps = 64;
  const lutT = new Float32Array(lutSteps + 1);
  const lutS = new Float32Array(lutSteps + 1);
  let totalLen = 0;
  let prev = b.p0;

  for (let i = 1; i <= lutSteps; i++) {
    const t = i / lutSteps;
    const pt = evalBezier2D(b, t);
    totalLen += Math.hypot(pt.x - prev.x, pt.z - prev.z);
    lutT[i] = t;
    lutS[i] = totalLen;
    prev = pt;
  }

  if (totalLen < 1e-4) return [];

  const sStart = Math.max(0, Math.min(totalLen, trimStart));
  const sEnd = Math.max(sStart, totalLen - Math.max(0, trimEnd));
  const span = sEnd - sStart;
  if (span < 0.25) return [];

  const sampleCount = Math.max(2, Math.ceil(span / Math.max(1.5, stepMeters)) + 1);
  const out: BezierSample[] = [];

  const sToT = (targetS: number): number => {
    let lo = 0;
    let hi = lutSteps;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (lutS[mid]! <= targetS) lo = mid;
      else hi = mid;
    }
    const segLen = lutS[hi]! - lutS[lo]!;
    const frac = segLen > 1e-6 ? (targetS - lutS[lo]!) / segLen : 0;
    return lutT[lo]! + (lutT[hi]! - lutT[lo]!) * frac;
  };

  for (let i = 0; i < sampleCount; i++) {
    const s = sStart + (span * i) / (sampleCount - 1);
    const t = sToT(s);
    const pt = evalBezier2D(b, t);
    const tan = evalBezierTangent2D(b, t);
    // Right vector in right-handed Y-up: cross(tangent, +Y) = (-tan.z, 0, tan.x)
    out.push({
      t,
      s,
      x: pt.x,
      z: pt.z,
      tx: tan.x,
      tz: tan.z,
      rx: -tan.z,
      rz: tan.x,
    });
  }

  return out;
}

/**
 * Finds the closest point on a cubic Bezier curve to queryXZ using coarse LUT + golden-section search.
 */
export function closestPointOnBezier2D(
  b: CubicBezier2D,
  query: Vec2,
): { t: number; point: Vec2; distance: number } {
  const coarseSteps = 28;
  let bestT = 0;
  let bestDistSq = Infinity;

  for (let i = 0; i <= coarseSteps; i++) {
    const t = i / coarseSteps;
    const pt = evalBezier2D(b, t);
    const dx = pt.x - query.x;
    const dz = pt.z - query.z;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestT = t;
    }
  }

  // Refine inside [bestT - step, bestT + step] via golden-section minimization
  let lo = Math.max(0, bestT - 1 / coarseSteps);
  let hi = Math.min(1, bestT + 1 / coarseSteps);
  const invPhi = 0.6180339887498949;

  const distSqAt = (t: number): number => {
    const pt = evalBezier2D(b, t);
    const dx = pt.x - query.x;
    const dz = pt.z - query.z;
    return dx * dx + dz * dz;
  };

  for (let iter = 0; iter < 12; iter++) {
    const c = hi - (hi - lo) * invPhi;
    const d = lo + (hi - lo) * invPhi;
    if (distSqAt(c) < distSqAt(d)) {
      hi = d;
    } else {
      lo = c;
    }
  }

  const finalT = 0.5 * (lo + hi);
  const pt = evalBezier2D(b, finalT);
  return {
    t: finalT,
    point: pt,
    distance: Math.hypot(pt.x - query.x, pt.z - query.z),
  };
}

/**
 * Checks whether two 2D polyline approximations of Bezier curves intersect cleanly
 * (ignoring shared endpoints within epsilon).
 */
export function findFirstBezierIntersection2D(
  a: CubicBezier2D,
  b: CubicBezier2D,
  steps = 18,
): { tA: number; tB: number; point: Vec2 } | null {
  const ptsA: Vec2[] = [];
  const ptsB: Vec2[] = [];
  for (let i = 0; i <= steps; i++) {
    ptsA.push(evalBezier2D(a, i / steps));
    ptsB.push(evalBezier2D(b, i / steps));
  }

  for (let i = 0; i < steps; i++) {
    const a0 = ptsA[i]!;
    const a1 = ptsA[i + 1]!;
    const dax = a1.x - a0.x;
    const daz = a1.z - a0.z;

    for (let j = 0; j < steps; j++) {
      const b0 = ptsB[j]!;
      const b1 = ptsB[j + 1]!;
      const dbx = b1.x - b0.x;
      const dbz = b1.z - b0.z;

      const denom = dax * dbz - daz * dbx;
      if (Math.abs(denom) < 1e-6) continue;

      const rx = b0.x - a0.x;
      const rz = b0.z - a0.z;
      const u = (rx * dbz - rz * dbx) / denom;
      const v = (rx * daz - rz * dax) / denom;

      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
        const tA = (i + u) / steps;
        const tB = (j + v) / steps;
        // Ignore shared endpoints
        if ((tA < 0.04 || tA > 0.96) && (tB < 0.04 || tB > 0.96)) continue;
        return {
          tA,
          tB,
          point: { x: a0.x + dax * u, z: a0.z + daz * u },
        };
      }
    }
  }

  return null;
}
