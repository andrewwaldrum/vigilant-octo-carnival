// Simulation configuration: defaults, merging and validation.
// All quantities are SI (m, kg, s, N, Pa). The beam axis is x, y is up.

export const CONFIG_VERSION = 1;

export const DEFAULT_CONFIG = {
  version: CONFIG_VERSION,
  name: 'Three-point bending of an inflated tube',
  geometry: {
    type: 'tube',
    length: 2.0, // tip-to-tip length (m)
    radius: 0.1, // design (patterned) radius (m)
    caps: 'hemisphere', // 'hemisphere' | 'flat'
    circumferentialSegments: 32, // sets element size h = 2*pi*R / n
  },
  material: {
    // Plane-stress St. Venant-Kirchhoff membrane, optionally tension-only (wrinkling).
    youngsModulus: 5e8, // Pa
    poissonRatio: 0.3,
    thickness: 5e-4, // m
    density: 1100, // kg/m^3
    tensionOnly: true, // membranes cannot carry compression: wrinkle instead
    bendingFactor: 1.0, // multiplier on physical plate bending stiffness E t^3 / 12(1-nu^2)
  },
  gas: {
    model: 'isothermal', // 'isothermal' | 'adiabatic' | 'constantPressure'
    gaugePressure: 20000, // inflation pressure above ambient (Pa)
    ambientPressure: 101325, // Pa
    gamma: 1.4, // heat capacity ratio for adiabatic
  },
  supports: {
    type: 'rollers', // 'rollers' (contact cylinders) | 'clamped' (ends fixed beyond span)
    span: 1.6, // distance between support centrelines (m)
    radius: 0.03, // roller radius (m)
    friction: 0.3, // Coulomb coefficient (rollers)
  },
  indenter: {
    shape: 'cylinder', // 'cylinder' (axis along z) | 'sphere' | 'box'
    radius: 0.05, // cylinder / sphere radius (m)
    length: 0.4, // cylinder length along z (m)
    size: [0.1, 0.05, 0.4], // box dimensions x,y,z (m)
    edgeRadius: 0.01, // box edge rounding (m)
    x: 0.0, // position along the beam (m)
    friction: 0.3,
    control: 'displacement', // 'displacement' | 'force'
    maxDisplacement: 0.1, // displacement control target (m)
    maxForce: 150, // force control target (N)
    mass: 2.0, // indenter mass for dynamic mode (kg)
    speed: 0.05, // dynamic mode loading speed (m/s)
    unload: false, // reverse the load after reaching the target
  },
  solver: {
    mode: 'quasistatic', // 'quasistatic' (relax to equilibrium per load step) | 'dynamic' (explicit, real time)
    relaxation: 'fire', // quasistatic relaxer: 'fire' (adaptive inertial) | 'viscous' (damped dynamic relaxation)
    inflationSteps: 2,
    loadSteps: 20,
    tolerance: 0.01, // QS: max residual force / reference nodal pressure force
    maxIterationsPerStep: 8000,
    minIterationsPerStep: 50,
    gravity: [0, -9.81, 0],
    damping: 'auto', // mass-proportional damping (1/s) for dynamic mode and viscous relaxation, or 'auto'
    stiffnessDampingRatio: 0.1, // Kelvin-Voigt damping as fraction of critical at the highest mode
    massScaling: 1, // dynamic mode: inertia multiplier to enlarge the time step (gravity unaffected)
    timeStepSafety: 0.5, // fraction of the CFL limit
    contactStiffness: 0.1, // penalty stiffness as fraction of the per-node stability limit
    inflationTime: 0.2, // dynamic mode (s)
    settleTime: 0.3, // dynamic mode (s)
  },
};

const ENUMS = {
  'geometry.type': ['tube'],
  'geometry.caps': ['hemisphere', 'flat'],
  'gas.model': ['isothermal', 'adiabatic', 'constantPressure'],
  'supports.type': ['rollers', 'clamped'],
  'indenter.shape': ['cylinder', 'sphere', 'box'],
  'indenter.control': ['displacement', 'force'],
  'solver.mode': ['quasistatic', 'dynamic'],
  'solver.relaxation': ['fire', 'viscous'],
};

// [path, min, max, exclusiveMin]
const RANGES = [
  ['geometry.length', 0, Infinity, true],
  ['geometry.radius', 0, Infinity, true],
  ['geometry.circumferentialSegments', 8, 256],
  ['material.youngsModulus', 0, Infinity, true],
  ['material.poissonRatio', -0.99, 0.499],
  ['material.thickness', 0, Infinity, true],
  ['material.density', 0, Infinity, true],
  ['material.bendingFactor', 0, 1e6],
  ['gas.gaugePressure', -1e5, 1e8],
  ['gas.ambientPressure', 0, Infinity, true],
  ['gas.gamma', 1, 2],
  ['supports.span', 0, Infinity, true],
  ['supports.radius', 0, Infinity, true],
  ['supports.friction', 0, 10],
  ['indenter.radius', 0, Infinity, true],
  ['indenter.length', 0, Infinity, true],
  ['indenter.edgeRadius', 0, Infinity],
  ['indenter.friction', 0, 10],
  ['indenter.maxDisplacement', 0, Infinity, true],
  ['indenter.maxForce', 0, Infinity, true],
  ['indenter.mass', 0, Infinity, true],
  ['indenter.speed', 0, Infinity, true],
  ['solver.inflationSteps', 1, 1000],
  ['solver.loadSteps', 1, 10000],
  ['solver.tolerance', 0, 1, true],
  ['solver.maxIterationsPerStep', 1, 1e7],
  ['solver.minIterationsPerStep', 0, 1e7],
  ['solver.stiffnessDampingRatio', 0, 1],
  ['solver.massScaling', 0, Infinity, true],
  ['solver.timeStepSafety', 0, 1, true],
  ['solver.contactStiffness', 0, 1, true],
  ['solver.inflationTime', 0, Infinity],
  ['solver.settleTime', 0, Infinity],
];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function deepMerge(base, over, path, warnings) {
  const out = clone(base);
  for (const [k, v] of Object.entries(over ?? {})) {
    const p = path ? `${path}.${k}` : k;
    if (!(k in base)) {
      warnings.push(`Unknown key "${p}" ignored`);
      continue;
    }
    if (isObj(base[k])) {
      if (!isObj(v)) {
        warnings.push(`"${p}" should be an object; default used`);
        continue;
      }
      out[k] = deepMerge(base[k], v, p, warnings);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function get(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/**
 * Merge a user config over the defaults and validate it.
 * Returns { config, errors, warnings }; config is usable only if errors is empty.
 */
export function normalizeConfig(input = {}) {
  const warnings = [];
  const errors = [];
  if (!isObj(input)) {
    return { config: clone(DEFAULT_CONFIG), errors: ['Config must be a JSON object'], warnings };
  }
  if (input.version !== undefined && input.version !== CONFIG_VERSION) {
    warnings.push(`Config version ${input.version} differs from supported version ${CONFIG_VERSION}`);
  }
  const config = deepMerge(DEFAULT_CONFIG, input, '', warnings);
  config.version = CONFIG_VERSION;

  // Type checks against defaults.
  const walk = (def, cur, path) => {
    for (const k of Object.keys(def)) {
      const p = path ? `${path}.${k}` : k;
      const d = def[k];
      const c = cur[k];
      if (isObj(d)) walk(d, c, p);
      else if (k === 'damping' && path === 'solver') {
        if (!(c === 'auto' || (typeof c === 'number' && c >= 0))) errors.push(`"${p}" must be "auto" or a number >= 0`);
      } else if (Array.isArray(d)) {
        if (!Array.isArray(c) || c.length !== d.length || !c.every(Number.isFinite)) {
          errors.push(`"${p}" must be an array of ${d.length} numbers`);
        }
      } else if (typeof d === 'number' && !Number.isFinite(c)) errors.push(`"${p}" must be a finite number`);
      else if (typeof d !== 'number' && typeof c !== typeof d) errors.push(`"${p}" must be a ${typeof d}`);
    }
  };
  walk(DEFAULT_CONFIG, config, '');

  for (const [p, allowed] of Object.entries(ENUMS)) {
    if (!allowed.includes(get(config, p))) errors.push(`"${p}" must be one of: ${allowed.join(', ')}`);
  }
  for (const [p, min, max, exMin] of RANGES) {
    const v = get(config, p);
    if (!Number.isFinite(v)) continue;
    if ((exMin ? v <= min : v < min) || v > max) {
      errors.push(`"${p}" = ${v} is out of range (${exMin ? '>' : '>='} ${min}${max < Infinity ? `, <= ${max}` : ''})`);
    }
  }
  if (config.indenter.size.some((s) => !(s > 0))) errors.push('"indenter.size" entries must be > 0');

  const g = config.geometry;
  if (g.caps === 'hemisphere' && g.length < 2 * g.radius) {
    errors.push('"geometry.length" must be at least 2 * radius for hemispherical caps');
  }
  const cylLen = g.caps === 'hemisphere' ? g.length - 2 * g.radius : g.length;
  if (config.supports.span > cylLen + 1e-9 && config.supports.type === 'clamped') {
    errors.push('"supports.span" must not exceed the cylindrical length for clamped supports');
  }
  if (config.supports.span >= g.length) errors.push('"supports.span" must be shorter than the tube');
  if (Math.abs(config.indenter.x) > config.supports.span / 2) warnings.push('Indenter lies outside the span');
  if (config.solver.minIterationsPerStep > config.solver.maxIterationsPerStep) {
    errors.push('"solver.minIterationsPerStep" exceeds maxIterationsPerStep');
  }
  return { config, errors, warnings };
}
