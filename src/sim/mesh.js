// Closed triangulated surfaces for inflatable bodies.
// The tube is a surface of revolution about the x axis. Rings near the poles get
// fewer vertices so element size stays near-uniform (small elements would shrink
// the explicit time step).

/**
 * Build a closed tube mesh with outward-facing (counter-clockwise) triangles.
 * @returns {{positions: Float64Array, triangles: Uint32Array, h: number}}
 */
export function buildTubeMesh({ length, radius: R, caps, circumferentialSegments: nc }) {
  const h = (2 * Math.PI * R) / nc; // target edge length
  const ds = (h * Math.sqrt(3)) / 2; // ring spacing for near-equilateral triangles

  // Profile from pole (x = -L/2) to pole (x = +L/2) as pieces in the (x, r) plane.
  const pieces = [];
  const half = length / 2;
  if (caps === 'hemisphere') {
    const xc = half - R;
    pieces.push({ len: (Math.PI * R) / 2, at: (s) => { const a = s / R; return [-xc - R * Math.cos(a), R * Math.sin(a)]; } });
    pieces.push({ len: 2 * xc, at: (s) => [-xc + s, R] });
    pieces.push({ len: (Math.PI * R) / 2, at: (s) => { const a = s / R; return [xc + R * Math.sin(a), R * Math.cos(a)]; } });
  } else {
    pieces.push({ len: R, at: (s) => [-half, s] });
    pieces.push({ len: length, at: (s) => [-half + s, R] });
    pieces.push({ len: R, at: (s) => [half, R - s] });
  }

  // Sample the profile: each piece gets an integer number of segments.
  const profile = [];
  pieces.forEach((pc, k) => {
    if (pc.len <= 1e-12) return;
    const n = Math.max(1, Math.round(pc.len / ds));
    for (let i = k === 0 ? 0 : 1; i <= n; i++) profile.push(pc.at((pc.len * i) / n));
  });

  const pos = [];
  const tris = [];
  const rings = []; // {start, count, offset}
  let stagger = 0;
  for (const [x, r] of profile) {
    if (r < 1e-9 * R) {
      rings.push({ start: pos.length / 3, count: 1, offset: 0 });
      pos.push(x, 0, 0);
      continue;
    }
    const count = Math.max(3, Math.min(nc, Math.round((nc * r) / R)));
    const offset = (stagger++ % 2) * (Math.PI / count);
    rings.push({ start: pos.length / 3, count, offset });
    for (let j = 0; j < count; j++) {
      const t = offset + (2 * Math.PI * j) / count;
      pos.push(x, r * Math.cos(t), r * Math.sin(t));
    }
  }

  for (let k = 0; k + 1 < rings.length; k++) zipRings(rings[k], rings[k + 1], tris);

  const positions = new Float64Array(pos);
  const triangles = new Uint32Array(tris);
  if (signedVolume(positions, triangles) < 0) {
    for (let t = 0; t < triangles.length; t += 3) {
      const tmp = triangles[t + 1];
      triangles[t + 1] = triangles[t + 2];
      triangles[t + 2] = tmp;
    }
  }
  return { positions, triangles, h };
}

// Triangulate the band between two rings by merging them in angular order.
function zipRings(A, B, out) {
  if (A.count === 1 && B.count === 1) return;
  if (A.count === 1 || B.count === 1) {
    // Same winding as the band triangles below: (A_i, A_i+1, B_j) and (A_i, B_j+1, B_j).
    const ring = A.count === 1 ? B : A;
    for (let j = 0; j < ring.count; j++) {
      const r0 = ring.start + j, r1 = ring.start + ((j + 1) % ring.count);
      if (A.count === 1) out.push(A.start, r1, r0);
      else out.push(r0, r1, B.start);
    }
    return;
  }
  const angA = (i) => A.offset + (2 * Math.PI * i) / A.count;
  // B vertex closest in angle to A[0]; B angles unwrapped relative to it.
  let j0 = Math.round(((A.offset - B.offset) * B.count) / (2 * Math.PI));
  j0 = ((j0 % B.count) + B.count) % B.count;
  let bStart = B.offset + (2 * Math.PI * j0) / B.count;
  while (bStart - A.offset > Math.PI) bStart -= 2 * Math.PI;
  while (bStart - A.offset < -Math.PI) bStart += 2 * Math.PI;
  const angB = (j) => bStart + (2 * Math.PI * j) / B.count;
  const a = (i) => A.start + (i % A.count);
  const b = (j) => B.start + ((j0 + j) % B.count);

  let i = 0;
  let j = 0;
  while (i < A.count || j < B.count) {
    const advanceA = j >= B.count || (i < A.count && angA(i + 1) < angB(j + 1));
    if (advanceA) {
      out.push(a(i), a(i + 1), b(j));
      i++;
    } else {
      out.push(a(i), b(j + 1), b(j));
      j++;
    }
  }
}

export function signedVolume(x, tris) {
  let v = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const a = 3 * tris[t], b = 3 * tris[t + 1], c = 3 * tris[t + 2];
    v += x[a] * (x[b + 1] * x[c + 2] - x[b + 2] * x[c + 1])
       - x[a + 1] * (x[b] * x[c + 2] - x[b + 2] * x[c])
       + x[a + 2] * (x[b] * x[c + 1] - x[b + 1] * x[c]);
  }
  return v / 6;
}

/** Interior edges with their two opposite vertices, for bending hinges. Also checks closure. */
export function buildHinges(tris) {
  const map = new Map();
  const hinges = [];
  let boundary = 0;
  const key = (u, v) => (u < v ? `${u},${v}` : `${v},${u}`);
  for (let t = 0; t < tris.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const u = tris[t + e], v = tris[t + ((e + 1) % 3)], w = tris[t + ((e + 2) % 3)];
      const k = key(u, v);
      const prev = map.get(k);
      if (prev) {
        // Consistent orientation means the neighbour traverses this edge as v->u.
        if (prev.u !== v || prev.v !== u) throw new Error('Mesh orientation is inconsistent');
        hinges.push([prev.u, prev.v, prev.w, w]);
        map.delete(k);
      } else map.set(k, { u, v, w });
    }
  }
  boundary = map.size;
  return { hinges, boundaryEdges: boundary };
}
