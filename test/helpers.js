import { normalizeConfig } from '../src/sim/config.js';
import { Simulation } from '../src/sim/simulation.js';

/** Build a simulation from defaults with nested overrides like { 'geometry.radius': 0.1 }. */
export function makeSim(overrides = {}) {
  const cfg = {};
  for (const [path, v] of Object.entries(overrides)) {
    const keys = path.split('.');
    let o = cfg;
    while (keys.length > 1) { const k = keys.shift(); o = o[k] ??= {}; }
    o[keys[0]] = v;
  }
  const { config, errors } = normalizeConfig(cfg);
  if (errors.length) throw new Error(errors.join('\n'));
  return new Simulation(config);
}

export const netForce = (sim) => {
  const s = [0, 0, 0];
  for (let i = 0; i < sim.N; i++) for (let k = 0; k < 3; k++) s[k] += sim.f[3 * i + k];
  return s;
};

export const maxNorm = (f) => {
  let m = 0;
  for (let i = 0; i < f.length; i += 3) m = Math.max(m, Math.hypot(f[i], f[i + 1], f[i + 2]));
  return m;
};
