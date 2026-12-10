#!/usr/bin/env node
// Headless runner: node cli/run.js <config.json> [--out results.json] [--csv results.csv] [--quiet]
import { readFileSync, writeFileSync } from 'node:fs';
import { normalizeConfig } from '../src/sim/config.js';
import { Simulation } from '../src/sim/simulation.js';
import { recordsToCSV, buildResults } from '../src/sim/results.js';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const file = args.find((a, i) => !a.startsWith('--') && !['--out', '--csv'].includes(args[i - 1]));
if (!file) {
  console.error('Usage: node cli/run.js <config.json> [--out results.json] [--csv results.csv] [--quiet]');
  process.exit(2);
}
const { config, errors, warnings } = normalizeConfig(JSON.parse(readFileSync(file, 'utf8')));
warnings.forEach((w) => console.warn(`warning: ${w}`));
if (errors.length) { errors.forEach((e) => console.error(`error: ${e}`)); process.exit(1); }

const quiet = args.includes('--quiet');
const sim = new Simulation(config);
const info = sim.info();
console.log(`${config.name}\n${info.nodes} nodes, ${info.elements} elements, h = ${(info.elementSize * 1000).toFixed(1)} mm, dt = ${info.dtMax.toExponential(2)} s, mode = ${config.solver.mode}`);
const t0 = performance.now();
let printed = 0;
while (!sim.done) {
  sim.advance(2000);
  if (!quiet) {
    for (; printed < sim.records.length; printed++) {
      const r = sim.records[printed];
      console.log(`${r.phase.padEnd(7)} #${String(r.step).padStart(3)}  p=${(r.gaugePressure / 1000).toFixed(2)} kPa  V=${(r.volume * 1000).toFixed(2)} L  d=${(r.indenterDisplacement * 1000).toFixed(1)} mm  F=${r.indenterForce.toFixed(1)} N  vm=${(r.maxVonMises / 1e6).toFixed(2)} MPa  wrinkled=${(r.wrinkledFraction * 100).toFixed(1)}%  ${r.converged ? '' : 'NOT CONVERGED'}  it=${r.iteration}`);
    }
  }
}
const secs = (performance.now() - t0) / 1000;
console.log(`${sim.message} ${sim.iteration} iterations in ${secs.toFixed(1)} s`);
const a = sim.analytic;
console.log(`Beam theory: wrinkling ${a.wrinklingForce.toFixed(1)} N, collapse ${a.collapseForce.toFixed(1)} N, stiffness ${(a.beamStiffness / 1000).toFixed(2)} kN/m, hoop stress ${(a.hoopStress / 1e6).toFixed(2)} MPa`);
const out = opt('--out');
if (out) { writeFileSync(out, JSON.stringify(buildResults(sim), null, 2)); console.log(`wrote ${out}`); }
const csv = opt('--csv');
if (csv) { writeFileSync(csv, recordsToCSV(sim.records)); console.log(`wrote ${csv}`); }
