// Integration tests: full quasi-static runs on coarse meshes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSim } from './helpers.js';
import { runToCompletion } from '../src/sim/simulation.js';

test('inflation reproduces the thin-wall hoop and axial stresses', () => {
  const sim = makeSim({ 'solver.gravity': [0, 0, 0], 'geometry.circumferentialSegments': 24, 'solver.inflationSteps': 1 });
  while (sim.phase === 'inflate') sim.advance(1000);
  const p = sim.config.gas.gaugePressure, R = sim.config.geometry.radius, t = sim.t;
  // Mid-span elements: hoop pR/t, axial pR/2t (current radius ~ design radius at small strain).
  let n = 0, s1 = 0, s2 = 0;
  for (let e = 0; e < sim.T; e++) {
    const a = 3 * sim.triangles[3 * e];
    if (Math.abs(sim.x[a]) < 0.3) { s1 += sim.s1[e]; s2 += sim.s2[e]; n++; }
  }
  s1 /= n; s2 /= n;
  assert.ok(Math.abs(s1 / ((p * R) / t) - 1) < 0.03, `hoop ${s1}`);
  assert.ok(Math.abs(s2 / ((p * R) / (2 * t)) - 1) < 0.06, `axial ${s2}`);
});

test('three-point bending: positive, increasing force in global equilibrium', () => {
  const sim = makeSim({ 'geometry.circumferentialSegments': 20, 'solver.loadSteps': 4, 'indenter.maxDisplacement': 0.04 });
  runToCompletion(sim);
  const load = sim.records.filter((r) => r.phase === 'load');
  assert.equal(load.length, 4);
  for (let i = 0; i < load.length; i++) {
    const r = load[i];
    assert.ok(r.converged, `step ${i} converged`);
    assert.ok(r.indenterForce > 0);
    if (i) assert.ok(r.indenterForce > load[i - 1].indenterForce, 'stiffening load path');
    const weight = sim.totalMass * 9.81;
    assert.ok(Math.abs(r.supportReaction - r.indenterForce - weight) < 0.03 * r.indenterForce + 1, 'force balance');
  }
  assert.ok(load.at(-1).indenterForce < 1.5 * sim.analytic.collapseForce);
});
