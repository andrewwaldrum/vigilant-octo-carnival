import test from 'node:test';
import assert from 'node:assert/strict';
import { Inflatable } from '../src/physics.js';

function simulate(body, settings, steps = 600) {
  for (let i = 0; i < steps; i++) body.step(1 / 120, settings, null);
}

test('presets produce closed, nonzero-volume shells', () => {
  for (const shape of ['orb', 'pillow', 'capsule']) {
    const body = new Inflatable(shape);
    assert.ok(body.restVolume > 1);
    assert.ok(body.springs.length > body.positions.length);
  }
});

test('pressure expands the shell and gravity keeps it above the floor', () => {
  const deflated = new Inflatable();
  const inflated = new Inflatable();
  simulate(deflated, { pressure: 0, stiffness: 0.6, gravity: 9.8 });
  simulate(inflated, { pressure: 2.5, stiffness: 0.6, gravity: 9.8 });
  assert.ok(inflated.volume() > deflated.volume() * 2);
  for (const body of [deflated, inflated]) {
    assert.ok(body.positions.every((point) => point.y >= 0.03 && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)));
  }
});

test('a collapsed shell can be reinflated without numerical instability', () => {
  const body = new Inflatable('pillow');
  simulate(body, { pressure: 0, stiffness: 0.1, gravity: 20 }, 1200);
  const collapsedVolume = body.volume();
  simulate(body, { pressure: 2.5, stiffness: 0.1, gravity: 20 }, 1200);
  assert.ok(body.volume() > collapsedVolume * 2);
  assert.ok(body.positions.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)));
});
