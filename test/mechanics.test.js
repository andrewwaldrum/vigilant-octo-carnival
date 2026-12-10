import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSim, netForce, maxNorm } from './helpers.js';
import { STATE } from '../src/sim/simulation.js';
import { RigidBody } from '../src/sim/rigid.js';

const quiet = { 'solver.gravity': [0, 0, 0], 'geometry.circumferentialSegments': 16, 'geometry.length': 1.0, 'supports.span': 0.6 };

function transform(sim, fn) {
  for (let i = 0; i < sim.N; i++) {
    const p = fn(sim.X[3 * i], sim.X[3 * i + 1], sim.X[3 * i + 2]);
    sim.x.set(p, 3 * i);
  }
  sim.supports.length = 0; sim.bodies = [sim.indenter]; // keep contact out of these checks
  sim.indenter.center[1] = 100;
}

test('rest configuration carries no force', () => {
  const sim = makeSim(quiet);
  transform(sim, (x, y, z) => [x, y, z]);
  sim.computeForces(true);
  assert.ok(maxNorm(sim.f) < 1e-9);
});

test('rigid rotation and translation produce no internal force', () => {
  const sim = makeSim(quiet);
  const c = Math.cos(0.7), s = Math.sin(0.7);
  transform(sim, (x, y, z) => [c * x - s * y + 0.3, s * x + c * y - 0.2, z + 0.1]);
  sim.computeForces(true);
  assert.ok(maxNorm(sim.f) < 1e-6, `max force ${maxNorm(sim.f)}`);
});

test('uniform stretch gives the St. Venant-Kirchhoff equibiaxial stress', () => {
  const sim = makeSim({ ...quiet, 'material.tensionOnly': true });
  const lam = 1.01;
  transform(sim, (x, y, z) => [lam * x, lam * y, lam * z]);
  sim.computeForces(true);
  const E = 0.5 * (lam * lam - 1);
  const S = (sim.E / (1 - sim.nu)) * E; // S11 = S22 = k(1+nu)E = E/(1-nu) E
  for (let e = 0; e < sim.T; e++) {
    assert.ok(Math.abs(sim.s1[e] / S - 1) < 1e-6 && Math.abs(sim.s2[e] / S - 1) < 1e-6);
    assert.equal(sim.state[e], STATE.TAUT);
  }
  assert.ok(Math.hypot(...netForce(sim)) < 1e-6, 'internal forces are self-equilibrated');
});

test('uniform compression is slack under the tension-only model', () => {
  const sim = makeSim({ ...quiet, 'solver.stiffnessDampingRatio': 0 });
  transform(sim, (x, y, z) => [0.99 * x, 0.99 * y, 0.99 * z]);
  sim.computeForces(true);
  assert.ok([...sim.state].every((s) => s === STATE.SLACK));
  // Only bending forces remain (rest dihedral angles are scale-invariant, so ~0).
  assert.ok(maxNorm(sim.f) < 1e-9);
});

test('uniaxial compression wrinkles with tension along the stretched direction', () => {
  const sim = makeSim(quiet);
  // Stretch along x, compress strongly around the circumference.
  transform(sim, (x, y, z) => [1.01 * x, 0.97 * y, 0.97 * z]);
  sim.computeForces(true);
  let wrinkled = 0;
  for (let e = 0; e < sim.T; e++) {
    if (sim.state[e] === STATE.WRINKLED) {
      wrinkled++;
      assert.ok(sim.s2[e] > -1e-6 * sim.s1[e], 'no compressive principal stress');
    }
  }
  assert.ok(wrinkled > sim.T * 0.5);
});

test('hinge bending force resists a dent', () => {
  const sim = makeSim({ ...quiet, 'material.bendingFactor': 1000 });
  const x = Float64Array.from(sim.X);
  // Push a mid-span node radially inward.
  let k = 0, best = Infinity;
  for (let i = 0; i < sim.N; i++) { const d = Math.abs(sim.X[3 * i]) + Math.abs(sim.X[3 * i + 2]); if (sim.X[3 * i + 1] > 0 && d < best) { best = d; k = i; } }
  x[3 * k + 1] -= 0.002;
  const f = new Float64Array(3 * sim.N);
  sim.bendingForces(x, f, sim.hingeRest, false);
  assert.ok(f[3 * k + 1] > 0, 'node is pushed back out');
  let s = 0; for (let i = 0; i < sim.N; i++) s += f[3 * i + 1];
  assert.ok(Math.abs(s) < 1e-9 * Math.abs(f[3 * k + 1]) + 1e-15, 'bending forces sum to zero');
});

test('sealed gas follows the ideal gas law', () => {
  const sim = makeSim(quiet);
  sim.pTarget = 10000; sim.updatePressure();
  sim.seal();
  sim.volume = sim.sealVolume * 0.9; sim.updatePressure();
  assert.ok(Math.abs(sim.pAmb + sim.pGauge - (sim.pAmb + 10000) / 0.9) < 1e-6);
  const ad = makeSim({ ...quiet, 'gas.model': 'adiabatic' });
  ad.pTarget = 10000; ad.updatePressure(); ad.seal();
  ad.volume = ad.sealVolume * 0.9; ad.updatePressure();
  assert.ok(Math.abs(ad.pAmb + ad.pGauge - (ad.pAmb + 10000) * 0.9 ** -1.4) < 1e-6);
});

test('rigid body signed distances', () => {
  const n = [0, 0, 0];
  const cyl = new RigidBody({ name: 'c', shape: 'cylinder', center: [0, 0, 0], radius: 1, length: 2 });
  assert.ok(Math.abs(cyl.query(0, 2, 0, n, 5) - 1) < 1e-12);
  assert.ok(Math.abs(n[1] - 1) < 1e-6);
  assert.ok(Math.abs(cyl.query(0, 0.5, 0, n, 0) + 0.5) < 1e-12);
  assert.equal(cyl.query(0, 3, 0, n, 0), Infinity);
  const sph = new RigidBody({ name: 's', shape: 'sphere', center: [1, 1, 1], radius: 0.5 });
  assert.ok(Math.abs(sph.query(1, 1, 1.25, n, 0) + 0.25) < 1e-12);
  const box = new RigidBody({ name: 'b', shape: 'box', center: [0, 0, 0], size: [2, 2, 2], edgeRadius: 0 });
  assert.ok(Math.abs(box.query(0, 0.9, 0, n, 0) + 0.1) < 1e-12);
});
