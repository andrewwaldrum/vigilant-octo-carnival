import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTubeMesh, buildHinges, signedVolume } from '../src/sim/mesh.js';

for (const caps of ['hemisphere', 'flat']) {
  test(`${caps} tube mesh is closed, consistently oriented and has the right volume`, () => {
    const R = 0.1, L = 1.2;
    const m = buildTubeMesh({ length: L, radius: R, caps, circumferentialSegments: 32 });
    const { hinges, boundaryEdges } = buildHinges(m.triangles); // throws on inconsistent orientation
    assert.equal(boundaryEdges, 0);
    const V = m.positions.length / 3, F = m.triangles.length / 3;
    assert.equal(V - hinges.length + F, 2, 'Euler characteristic of a sphere');
    const exact = caps === 'hemisphere' ? Math.PI * R * R * (L - 2 * R) + (4 / 3) * Math.PI * R ** 3 : Math.PI * R * R * L;
    const vol = signedVolume(m.positions, m.triangles);
    assert.ok(vol > 0, 'outward orientation');
    assert.ok(Math.abs(vol / exact - 1) < 0.02, `volume ${vol} vs ${exact}`);
  });
}

test('vector area of the closed mesh vanishes (zero net pressure force)', () => {
  const m = buildTubeMesh({ length: 1, radius: 0.1, caps: 'hemisphere', circumferentialSegments: 20 });
  const x = m.positions, t = m.triangles, s = [0, 0, 0];
  for (let e = 0; e < t.length; e += 3) {
    const a = 3 * t[e], b = 3 * t[e + 1], c = 3 * t[e + 2];
    const u = [x[b] - x[a], x[b + 1] - x[a + 1], x[b + 2] - x[a + 2]];
    const w = [x[c] - x[a], x[c + 1] - x[a + 1], x[c + 2] - x[a + 2]];
    s[0] += u[1] * w[2] - u[2] * w[1]; s[1] += u[2] * w[0] - u[0] * w[2]; s[2] += u[0] * w[1] - u[1] * w[0];
  }
  assert.ok(Math.hypot(...s) < 1e-12);
});
