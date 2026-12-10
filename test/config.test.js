import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { normalizeConfig, DEFAULT_CONFIG } from '../src/sim/config.js';

test('defaults are valid', () => {
  const { errors, warnings } = normalizeConfig({});
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
});

test('partial configs merge over defaults', () => {
  const { config, errors } = normalizeConfig({ gas: { gaugePressure: 5000 } });
  assert.deepEqual(errors, []);
  assert.equal(config.gas.gaugePressure, 5000);
  assert.equal(config.gas.model, DEFAULT_CONFIG.gas.model);
});

test('bad values are reported', () => {
  const { errors, warnings } = normalizeConfig({
    gas: { model: 'magic' }, material: { thickness: -1 }, solver: { gravity: [0, 1] }, bogus: 1,
  });
  assert.ok(errors.some((e) => e.includes('gas.model')));
  assert.ok(errors.some((e) => e.includes('material.thickness')));
  assert.ok(errors.some((e) => e.includes('solver.gravity')));
  assert.ok(warnings.some((w) => w.includes('bogus')));
});

test('geometric consistency is checked', () => {
  assert.ok(normalizeConfig({ supports: { span: 3 } }).errors.length > 0);
  assert.ok(normalizeConfig({ geometry: { length: 0.1, radius: 0.1 } }).errors.length > 0);
});

test('shipped example configs are valid', () => {
  const dir = new URL('../configs/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(files.length > 0);
  for (const f of files) {
    const { errors, warnings } = normalizeConfig(JSON.parse(readFileSync(new URL(f, dir), 'utf8')));
    assert.deepEqual(errors, [], f);
    assert.deepEqual(warnings, [], f);
  }
});
