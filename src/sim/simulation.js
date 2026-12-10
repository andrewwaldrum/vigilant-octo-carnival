// Inflatable membrane simulation.
//
// Model
//  - Membrane: constant-strain triangles, plane-stress St. Venant-Kirchhoff
//    (Green strain E, 2nd Piola-Kirchhoff stress S), large displacement.
//  - Wrinkling (tension-only): mixed stress/strain criterion. Taut if the minor
//    principal stress > 0; slack if the major principal strain <= 0; otherwise
//    wrinkled with uniaxial tension along the major principal strain direction.
//  - Bending: discrete hinge bending (Bridson et al. 2003), stiffness
//    bendingFactor * E t^3 / 12(1 - nu^2). Small for thin films; stabilises wrinkles.
//  - Gas: enclosed volume from the divergence theorem. Pressure is ramped while the
//    valve is open, then the chamber is sealed and follows the ideal gas law
//    (isothermal or adiabatic) or stays regulated (constantPressure).
//  - Contact: penalty against rigid signed distance fields, with damping and
//    elastic stick / Coulomb slip friction.
//  - Solvers: 'quasistatic' moves the load in increments and relaxes each to
//    equilibrium with FIRE (Bitzek et al. 2006); 'dynamic' integrates in real time
//    with semi-implicit Euler, mass-proportional and Kelvin-Voigt damping.

import { buildTubeMesh, buildHinges, signedVolume } from './mesh.js';
import { RigidBody } from './rigid.js';

const FIRE = { nMin: 5, fInc: 1.1, fDec: 0.5, alpha0: 0.1, fAlpha: 0.99 };
export const STATE = { TAUT: 0, WRINKLED: 1, SLACK: 2 };

export class Simulation {
  /** @param {object} config a normalized config (see normalizeConfig) */
  constructor(config) {
    this.config = config;
    const { geometry: g, material: mat, solver } = config;

    const mesh = buildTubeMesh(g);
    this.h = mesh.h;
    this.triangles = mesh.triangles;
    this.X = mesh.positions; // rest (design) configuration
    this.N = this.X.length / 3;
    this.T = this.triangles.length / 3;
    this.x = Float64Array.from(this.X);
    this.v = new Float64Array(3 * this.N);
    this.f = new Float64Array(3 * this.N);
    this.xRef = Float64Array.from(this.X); // reference for displacement field (set when sealed)

    // Material constants.
    this.E = mat.youngsModulus;
    this.nu = mat.poissonRatio;
    this.t = mat.thickness;
    this.kPlane = this.E / (1 - this.nu * this.nu);
    this.kBend = mat.bendingFactor * (this.E * this.t ** 3) / (12 * (1 - this.nu * this.nu));
    this.tensionOnly = mat.tensionOnly;

    this.initElements();
    this.initHinges();
    this.initMassAndTimeStep();
    this.initBodies();
    this.initGas();

    // Damping.
    const Ls = config.supports.span;
    const rhoEff = mat.density * (solver.mode === 'dynamic' ? solver.massScaling : 1);
    this.omega1 = (Math.PI / Ls) ** 2 * g.radius * Math.sqrt(this.E / (2 * rhoEff)); // beam fundamental estimate
    this.alpha = solver.damping === 'auto' ? 2 * 0.05 * this.omega1 : solver.damping;
    this.beta = solver.stiffnessDampingRatio * this.dtMax; // Kelvin-Voigt time constant
    this.relaxer = solver.relaxation;
    this.alphaQS = solver.damping === 'auto' ? 2 * this.omega1 : solver.damping; // ~critical for the beam mode

    this.time = 0;
    this.iteration = 0;
    this.records = [];
    this.analytic = this.computeAnalytic();
    this.ctl = { phase: 'inflate', step: 0, iter: 0, done: false };
    this.fire = { dt: 0.5 * this.dtMax, alpha: FIRE.alpha0, nPos: 0 };
    this.lastResidual = Infinity;
    this.lastImbalance = Infinity;
    this.netForce = Infinity;
    this.lastConverged = false;
    this.message = '';
    this.computeForces(true);
  }

  // ---------------------------------------------------------------- setup

  initElements() {
    const { X, triangles: tri, T } = this;
    this.inv = new Float64Array(3 * T); // Dm^-1 = [[i00, i01], [0, i11]]
    this.A0 = new Float64Array(T);
    this.alt = new Float64Array(T); // minimum altitude, for CFL
    this.state = new Uint8Array(T);
    this.vm = new Float32Array(T);
    this.s1 = new Float32Array(T);
    this.s2 = new Float32Array(T);
    this.e1 = new Float32Array(T);
    for (let e = 0; e < T; e++) {
      const a = 3 * tri[3 * e], b = 3 * tri[3 * e + 1], c = 3 * tri[3 * e + 2];
      const ux = X[b] - X[a], uy = X[b + 1] - X[a + 1], uz = X[b + 2] - X[a + 2];
      const wx = X[c] - X[a], wy = X[c + 1] - X[a + 1], wz = X[c + 2] - X[a + 2];
      const lu = Math.hypot(ux, uy, uz);
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const area2 = Math.hypot(nx, ny, nz);
      const p2x = (ux * wx + uy * wy + uz * wz) / lu; // projection on e1
      const p2y = area2 / lu; // height over edge ab
      this.inv[3 * e] = 1 / lu;
      this.inv[3 * e + 1] = -p2x / (lu * p2y);
      this.inv[3 * e + 2] = 1 / p2y;
      this.A0[e] = area2 / 2;
      const lw = Math.hypot(wx, wy, wz);
      const lv = Math.hypot(X[c] - X[b], X[c + 1] - X[b + 1], X[c + 2] - X[b + 2]);
      this.alt[e] = area2 / Math.max(lu, lv, lw);
    }
  }

  initHinges() {
    const { hinges, boundaryEdges } = buildHinges(this.triangles);
    if (boundaryEdges) throw new Error(`Mesh is not closed (${boundaryEdges} boundary edges)`);
    this.H = hinges.length;
    this.hinge = new Uint32Array(this.H * 4);
    hinges.forEach((hg, i) => this.hinge.set(hg, 4 * i));
    this.hingeRest = new Float64Array(this.H);
    if (this.kBend > 0) {
      const tmp = new Float64Array(3 * this.N);
      this.bendingForces(this.X, tmp, this.hingeRest, true);
    }
  }

  initMassAndTimeStep() {
    const { config, N, T, triangles: tri } = this;
    const mat = config.material;
    const dyn = config.solver.mode === 'dynamic';
    const scale = dyn ? config.solver.massScaling : 1;
    const c = Math.sqrt(this.E / (mat.density * scale * (1 - this.nu * this.nu)));
    // Target time step from the nominal element altitude; elements smaller than
    // that get selective mass scaling so they are stable at the target step.
    const nominalAlt = 0.8 * this.h * Math.sqrt(3) / 2;
    this.dtMax = config.solver.timeStepSafety * nominalAlt / c;
    this.mReal = new Float64Array(N);
    this.m = new Float64Array(N);
    let addedMass = 0;
    for (let e = 0; e < T; e++) {
      const me = mat.density * this.t * this.A0[e];
      const fac = Math.max(1, (nominalAlt / this.alt[e]) ** 2);
      for (let k = 0; k < 3; k++) {
        this.mReal[tri[3 * e + k]] += me / 3;
        this.m[tri[3 * e + k]] += (me * scale * fac) / 3;
      }
      addedMass += me * scale * (fac - 1);
    }
    // Bending stability: omega^2 ~ kBend * 16 / (m h^2) per hinge; scale mass if needed.
    if (this.kBend > 0) {
      for (let i = 0; i < N; i++) {
        const need = (this.kBend * 64 * this.dtMax ** 2) / (this.h ** 2) / 4;
        if (this.m[i] < need) { addedMass += need - this.m[i]; this.m[i] = need; }
      }
    }
    this.totalMass = this.mReal.reduce((s, v) => s + v, 0);
    this.addedMassFraction = addedMass / (this.totalMass * scale);
    this.invM = new Float64Array(N);
    for (let i = 0; i < N; i++) this.invM[i] = 1 / this.m[i];
    this.kc = new Float64Array(N); // contact penalty stiffness per node
    this.cc = new Float64Array(N); // contact damping per node
    for (let i = 0; i < N; i++) {
      this.kc[i] = (config.solver.contactStiffness * 4 * this.m[i]) / this.dtMax ** 2;
      this.cc[i] = 2 * 0.5 * Math.sqrt(this.kc[i] * this.m[i]);
    }
    this.avgNodeArea = this.A0.reduce((s, v) => s + v, 0) / N;
    this.fixed = new Uint8Array(N);
  }

  initBodies() {
    const { geometry: g, supports: s, indenter: ind } = this.config;
    const R = g.radius;
    this.supports = [];
    if (s.type === 'rollers') {
      for (const sx of [-s.span / 2, s.span / 2]) {
        this.supports.push(new RigidBody({
          name: sx < 0 ? 'support-left' : 'support-right', shape: 'cylinder',
          center: [sx, -(R + s.radius), 0], radius: s.radius, length: 3 * R, friction: s.friction,
        }));
      }
    } else {
      for (let i = 0; i < this.N; i++) if (Math.abs(this.X[3 * i]) >= s.span / 2 - 1e-9) this.fixed[i] = 1;
    }
    const bottom = ind.shape === 'box' ? ind.size[1] / 2 : ind.radius;
    this.indenterBottom = bottom;
    this.indenter = new RigidBody({
      name: 'indenter', shape: ind.shape, center: [ind.x, R + 0.25 * R + bottom, 0],
      radius: ind.radius, length: ind.length, size: ind.size, edgeRadius: ind.edgeRadius, friction: ind.friction,
    });
    this.indenterY0 = null; // centre height at first contact
    this.indenterTarget = this.indenter.center[1];
    this.indenterAppliedForce = 0; // downward, force control
    // Quasi-static: a fictitious mass light enough not to be the slowest mode, heavy
    // enough to stay stable against the penalty contact of many nodes at once.
    this.indenterMass = this.config.solver.mode === 'dynamic' ? ind.mass : 0.05 * this.m.reduce((a, b) => a + b, 0);
    this.bodies = [...this.supports, this.indenter];
    this.anchor = this.bodies.map(() => new Float64Array(3 * this.N));
    this.anchorOn = this.bodies.map(() => new Uint8Array(this.N));
  }

  initGas() {
    const gas = this.config.gas;
    this.pAmb = gas.ambientPressure;
    this.pGauge = 0;
    this.pTarget = 0; // regulated gauge pressure while valve is open
    this.sealed = false;
    this.volume = signedVolume(this.x, this.triangles);
    this.volume0 = this.volume;
    this.sealVolume = this.volume;
    this.sealPressure = this.pAmb;
  }

  seal() {
    this.sealed = true;
    this.sealVolume = this.volume;
    this.sealPressure = this.pAmb + this.pGauge;
    this.xRef.set(this.x);
  }

  updatePressure() {
    if (!this.sealed || this.config.gas.model === 'constantPressure') {
      this.pGauge = this.pTarget;
      return;
    }
    const ratio = this.sealVolume / this.volume;
    const pAbs = this.config.gas.model === 'adiabatic'
      ? this.sealPressure * ratio ** this.config.gas.gamma
      : this.sealPressure * ratio;
    this.pGauge = pAbs - this.pAmb;
  }

  computeAnalytic() {
    const { geometry: g, supports: s, indenter: ind, gas } = this.config;
    const R = g.radius, p = gas.gaugePressure, Ls = s.span;
    const a = Ls / 2 + ind.x, b = Ls / 2 - ind.x; // distances from supports to the load
    const Mw = (Math.PI * p * R ** 3) / 2; // wrinkling moment (first wrinkle on compression side)
    const Mc = Math.PI * p * R ** 3; // collapse moment (fully wrinkled section)
    const EI = this.E * this.t * Math.PI * R ** 3;
    const G = this.E / (2 * (1 + this.nu));
    const shear = 0.5 * G * 2 * Math.PI * R * this.t + p * Math.PI * R * R; // kGA + pressure resultant (Fichter)
    let momentPerForce, flex;
    if (s.type === 'rollers') {
      momentPerForce = (a * b) / Ls;
      flex = (a * a * b * b) / (3 * EI * Ls) + (a * b) / (Ls * shear);
    } else {
      momentPerForce = Ls / 8; // centre load, clamped-clamped (max at ends and centre)
      flex = Ls ** 3 / (192 * EI) + Ls / (4 * shear);
    }
    return {
      wrinklingForce: Mw / momentPerForce,
      collapseForce: Mc / momentPerForce,
      beamStiffness: 1 / flex,
      hoopTension: p * R, // N/m
      hoopStress: (p * R) / this.t,
      note: 'Inflated-beam theory: wrinkling M = pi p R^3 / 2, collapse M = pi p R^3; stiffness from Timoshenko beam with pressure-augmented shear term. Ignores local indentation and ovalisation.',
    };
  }

  // ---------------------------------------------------------------- forces

  /**
   * Accumulate all forces (no mass damping) into this.f.
   * @param {boolean} outputs also compute per-element stress outputs
   */
  computeForces(outputs = false) {
    const { x, v, f, N, T, triangles: tri, inv, A0, state } = this;
    const kP = this.kPlane, nu = this.nu, E = this.E, t = this.t;
    const beta = this.beta;
    const tensionOnly = this.tensionOnly;
    f.fill(0);

    // --- membrane elements + pressure + volume
    this.updatePressure();
    const p6 = this.pGauge / 6;
    let vol = 0;
    let nWrinkled = 0, nSlack = 0, maxVM = 0, maxE1 = 0;
    for (let e = 0; e < T; e++) {
      const ia = 3 * tri[3 * e], ib = 3 * tri[3 * e + 1], ic = 3 * tri[3 * e + 2];
      const i00 = inv[3 * e], i01 = inv[3 * e + 1], i11 = inv[3 * e + 2];
      const ax = x[ia], ay = x[ia + 1], az = x[ia + 2];
      const d1x = x[ib] - ax, d1y = x[ib + 1] - ay, d1z = x[ib + 2] - az;
      const d2x = x[ic] - ax, d2y = x[ic + 1] - ay, d2z = x[ic + 2] - az;

      // Pressure (area-weighted normal, outward for CCW triangles) and volume.
      const cx = d1y * d2z - d1z * d2y, cy = d1z * d2x - d1x * d2z, cz = d1x * d2y - d1y * d2x;
      vol += ax * cx + ay * cy + az * cz;
      const px = p6 * cx, py = p6 * cy, pz = p6 * cz;

      // Deformation gradient F = [f0 f1] (3x2).
      const f0x = d1x * i00, f0y = d1y * i00, f0z = d1z * i00;
      const f1x = d1x * i01 + d2x * i11, f1y = d1y * i01 + d2y * i11, f1z = d1z * i01 + d2z * i11;
      // Green strain.
      const E00 = 0.5 * (f0x * f0x + f0y * f0y + f0z * f0z - 1);
      const E11 = 0.5 * (f1x * f1x + f1y * f1y + f1z * f1z - 1);
      const E01 = 0.5 * (f0x * f1x + f0y * f1y + f0z * f1z);
      // Taut stress.
      let S00 = kP * (E00 + nu * E11);
      let S11 = kP * (E11 + nu * E00);
      let S01 = kP * (1 - nu) * E01;
      let st = STATE.TAUT;
      if (tensionOnly || outputs) {
        const sm = 0.5 * (S00 + S11), sr = Math.sqrt(0.25 * (S00 - S11) ** 2 + S01 * S01);
        if (tensionOnly && sm - sr <= 0) {
          const em = 0.5 * (E00 + E11), er = Math.sqrt(0.25 * (E00 - E11) ** 2 + E01 * E01);
          const e1 = em + er;
          if (e1 <= 0) {
            st = STATE.SLACK;
            S00 = S11 = S01 = 0;
          } else {
            st = STATE.WRINKLED;
            // Unit major principal strain direction n: S = E e1 n n^T.
            const phi = 0.5 * Math.atan2(2 * E01, E00 - E11);
            const c = Math.cos(phi), s = Math.sin(phi);
            const sig = E * e1;
            S00 = sig * c * c; S11 = sig * s * s; S01 = sig * c * s;
          }
        }
      }
      state[e] = st;
      if (outputs) {
        if (st === STATE.WRINKLED) nWrinkled++;
        else if (st === STATE.SLACK) nSlack++;
        const sm = 0.5 * (S00 + S11), sr = Math.sqrt(0.25 * (S00 - S11) ** 2 + S01 * S01);
        const em = 0.5 * (E00 + E11), er = Math.sqrt(0.25 * (E00 - E11) ** 2 + E01 * E01);
        const vmE = Math.sqrt(S00 * S00 - S00 * S11 + S11 * S11 + 3 * S01 * S01);
        this.vm[e] = vmE; this.s1[e] = sm + sr; this.s2[e] = sm - sr; this.e1[e] = em + er;
        if (vmE > maxVM) maxVM = vmE;
        if (em + er > maxE1) maxE1 = em + er;
      }

      // Kelvin-Voigt viscous stress from the strain rate (damping only).
      if (beta > 0) {
        const ia2 = ia, vax = v[ia2], vay = v[ia2 + 1], vaz = v[ia2 + 2];
        const w1x = v[ib] - vax, w1y = v[ib + 1] - vay, w1z = v[ib + 2] - vaz;
        const w2x = v[ic] - vax, w2y = v[ic + 1] - vay, w2z = v[ic + 2] - vaz;
        const g0x = w1x * i00, g0y = w1y * i00, g0z = w1z * i00;
        const g1x = w1x * i01 + w2x * i11, g1y = w1y * i01 + w2y * i11, g1z = w1z * i01 + w2z * i11;
        const R00 = g0x * f0x + g0y * f0y + g0z * f0z;
        const R11 = g1x * f1x + g1y * f1y + g1z * f1z;
        const R01 = 0.5 * (g0x * f1x + g0y * f1y + g0z * f1z + f0x * g1x + f0y * g1y + f0z * g1z);
        const bk = beta * kP;
        S00 += bk * (R00 + nu * R11);
        S11 += bk * (R11 + nu * R00);
        S01 += bk * (1 - nu) * R01;
      }

      // First Piola P = F S; nodal forces H = -A0 t P Dm^-T.
      const P0x = f0x * S00 + f1x * S01, P0y = f0y * S00 + f1y * S01, P0z = f0z * S00 + f1z * S01;
      const P1x = f0x * S01 + f1x * S11, P1y = f0y * S01 + f1y * S11, P1z = f0z * S01 + f1z * S11;
      const w = -A0[e] * t;
      const hbx = w * (P0x * i00 + P1x * i01), hby = w * (P0y * i00 + P1y * i01), hbz = w * (P0z * i00 + P1z * i01);
      const hcx = w * P1x * i11, hcy = w * P1y * i11, hcz = w * P1z * i11;
      f[ib] += hbx + px; f[ib + 1] += hby + py; f[ib + 2] += hbz + pz;
      f[ic] += hcx + px; f[ic + 1] += hcy + py; f[ic + 2] += hcz + pz;
      f[ia] += px - hbx - hcx; f[ia + 1] += py - hby - hcy; f[ia + 2] += pz - hbz - hcz;
    }
    this.volume = vol / 6;
    if (outputs) {
      this.stats = { maxVonMises: maxVM, maxStrain: maxE1, wrinkledFraction: nWrinkled / T, slackFraction: nSlack / T };
    }

    // --- bending
    if (this.kBend > 0) this.bendingForces(x, f, this.hingeRest, false);

    // --- gravity (real mass, unaffected by mass scaling)
    const [gx, gy, gz] = this.config.solver.gravity;
    for (let i = 0; i < N; i++) {
      const m = this.mReal[i];
      f[3 * i] += m * gx; f[3 * i + 1] += m * gy; f[3 * i + 2] += m * gz;
    }

    // --- contact
    this.contactForces();
  }

  /**
   * Discrete hinge bending (Bridson, Marino & Fedkiw 2003). Edge (x3, x4) shared by
   * triangles with opposite vertices x1, x2. With `initRest` the rest values of
   * sin(theta/2) are stored instead of forces being applied.
   */
  bendingForces(x, f, rest, initRest) {
    const hg = this.hinge, k = this.kBend;
    for (let h = 0; h < this.H; h++) {
      // hinge = [u, v, w1, w2]: edge u->v in triangle (u, v, w1)
      const i3 = 3 * hg[4 * h], i4 = 3 * hg[4 * h + 1], i1 = 3 * hg[4 * h + 2], i2 = 3 * hg[4 * h + 3];
      const x3x = x[i3], x3y = x[i3 + 1], x3z = x[i3 + 2];
      const x4x = x[i4], x4y = x[i4 + 1], x4z = x[i4 + 2];
      const ex = x4x - x3x, ey = x4y - x3y, ez = x4z - x3z;
      const el = Math.hypot(ex, ey, ez);
      // N1 = (x1 - x3) x (x1 - x4), N2 = (x2 - x4) x (x2 - x3)
      const a1x = x[i1] - x3x, a1y = x[i1 + 1] - x3y, a1z = x[i1 + 2] - x3z;
      const b1x = x[i1] - x4x, b1y = x[i1 + 1] - x4y, b1z = x[i1 + 2] - x4z;
      const a2x = x[i2] - x4x, a2y = x[i2 + 1] - x4y, a2z = x[i2 + 2] - x4z;
      const b2x = x[i2] - x3x, b2y = x[i2 + 1] - x3y, b2z = x[i2 + 2] - x3z;
      const n1x = a1y * b1z - a1z * b1y, n1y = a1z * b1x - a1x * b1z, n1z = a1x * b1y - a1y * b1x;
      const n2x = a2y * b2z - a2z * b2y, n2y = a2z * b2x - a2x * b2z, n2z = a2x * b2y - a2y * b2x;
      const l1s = n1x * n1x + n1y * n1y + n1z * n1z, l2s = n2x * n2x + n2y * n2y + n2z * n2z;
      if (l1s < 1e-30 || l2s < 1e-30 || el < 1e-15) continue;
      const l1 = Math.sqrt(l1s), l2 = Math.sqrt(l2s);
      const cosT = (n1x * n2x + n1y * n2y + n1z * n2z) / (l1 * l2);
      const crx = n1y * n2z - n1z * n2y, cry = n1z * n2x - n1x * n2z, crz = n1x * n2y - n1y * n2x;
      const sgn = crx * ex + cry * ey + crz * ez >= 0 ? 1 : -1;
      const sinHalf = sgn * Math.sqrt(Math.max(0, 0.5 * (1 - cosT)));
      if (initRest) { rest[h] = sinHalf; continue; }
      const mag = (k * el * el) / (l1 + l2) * (sinHalf - rest[h]);
      if (mag === 0) continue;
      const q1 = 1 / l1s, q2 = 1 / l2s;
      // u1 = |E| N1/|N1|^2, u2 = |E| N2/|N2|^2
      // u3 = (x1-x4).E/|E| N1/|N1|^2 + (x2-x4).E/|E| N2/|N2|^2
      // u4 = -(x1-x3).E/|E| N1/|N1|^2 - (x2-x3).E/|E| N2/|N2|^2
      const c3a = (b1x * ex + b1y * ey + b1z * ez) / el, c3b = (a2x * ex + a2y * ey + a2z * ez) / el;
      const c4a = -(a1x * ex + a1y * ey + a1z * ez) / el, c4b = -(b2x * ex + b2y * ey + b2z * ez) / el;
      const s1 = mag * el * q1, s2 = mag * el * q2;
      f[i1] += s1 * n1x; f[i1 + 1] += s1 * n1y; f[i1 + 2] += s1 * n1z;
      f[i2] += s2 * n2x; f[i2 + 1] += s2 * n2y; f[i2 + 2] += s2 * n2z;
      const t3a = mag * c3a * q1, t3b = mag * c3b * q2;
      f[i3] += t3a * n1x + t3b * n2x; f[i3 + 1] += t3a * n1y + t3b * n2y; f[i3 + 2] += t3a * n1z + t3b * n2z;
      const t4a = mag * c4a * q1, t4b = mag * c4b * q2;
      f[i4] += t4a * n1x + t4b * n2x; f[i4 + 1] += t4a * n1y + t4b * n2y; f[i4 + 2] += t4a * n1z + t4b * n2z;
    }
  }

  contactForces() {
    const { x, v, f, N, kc, cc } = this;
    const n = [0, 0, 0];
    for (let b = 0; b < this.bodies.length; b++) {
      const body = this.bodies[b];
      const anchor = this.anchor[b], on = this.anchorOn[b];
      const mu = body.friction;
      const bv = body.velocity;
      let Fx = 0, Fy = 0, Fz = 0;
      for (let i = 0; i < N; i++) {
        const i3 = 3 * i;
        const d = body.query(x[i3], x[i3 + 1], x[i3 + 2], n, 0);
        if (d >= 0) { on[i] = 0; continue; }
        const rvx = v[i3] - bv[0], rvy = v[i3 + 1] - bv[1], rvz = v[i3 + 2] - bv[2];
        const vn = rvx * n[0] + rvy * n[1] + rvz * n[2];
        let fn = -kc[i] * d - cc[i] * Math.min(vn, 0);
        if (fn < 0) fn = 0;
        let fx = fn * n[0], fy = fn * n[1], fz = fn * n[2];
        if (mu > 0) {
          // Elastic stick spring to an anchor fixed in the body frame; slip at mu*fn.
          const lx = x[i3] - body.center[0], ly = x[i3 + 1] - body.center[1], lz = x[i3 + 2] - body.center[2];
          if (!on[i]) { on[i] = 1; anchor[i3] = lx; anchor[i3 + 1] = ly; anchor[i3 + 2] = lz; }
          let sx = lx - anchor[i3], sy = ly - anchor[i3 + 1], sz = lz - anchor[i3 + 2];
          const sn = sx * n[0] + sy * n[1] + sz * n[2];
          sx -= sn * n[0]; sy -= sn * n[1]; sz -= sn * n[2];
          const sl = Math.hypot(sx, sy, sz);
          const lim = (mu * fn) / kc[i];
          if (sl > lim) {
            const r = lim / sl;
            sx *= r; sy *= r; sz *= r;
            anchor[i3] = lx - sx; anchor[i3 + 1] = ly - sy; anchor[i3 + 2] = lz - sz;
          }
          fx -= kc[i] * sx; fy -= kc[i] * sy; fz -= kc[i] * sz;
        }
        f[i3] += fx; f[i3 + 1] += fy; f[i3 + 2] += fz;
        Fx -= fx; Fy -= fy; Fz -= fz;
      }
      body.force[0] = Fx; body.force[1] = Fy; body.force[2] = Fz;
    }
  }

  // ---------------------------------------------------------------- integration

  /** One FIRE relaxation step (quasi-static). Returns the max nodal residual. */
  stepFire() {
    const { x, v, f, N, invM, fixed } = this;
    const fs = this.fire;
    const forceCtl = this.forceControlActive();
    this.computeForces(false);
    const ind = this.indenter;
    const indF = forceCtl ? ind.force[1] - this.indenterAppliedForce : 0;

    let P = 0, vv = 0, aa = 0;
    for (let i = 0; i < N; i++) {
      if (fixed[i]) continue;
      const i3 = 3 * i, im = invM[i];
      P += f[i3] * v[i3] + f[i3 + 1] * v[i3 + 1] + f[i3 + 2] * v[i3 + 2];
      vv += v[i3] * v[i3] + v[i3 + 1] * v[i3 + 1] + v[i3 + 2] * v[i3 + 2];
      aa += (f[i3] * f[i3] + f[i3 + 1] * f[i3 + 1] + f[i3 + 2] * f[i3 + 2]) * im * im;
    }
    if (forceCtl) {
      P += indF * ind.velocity[1];
      vv += ind.velocity[1] ** 2;
      aa += (indF / this.indenterMass) ** 2;
    }
    const mix = P > 0 && aa > 0 ? fs.alpha * Math.sqrt(vv / aa) : 0;
    if (P > 0) {
      if (++fs.nPos > FIRE.nMin) { fs.dt = Math.min(fs.dt * FIRE.fInc, this.dtMax); fs.alpha *= FIRE.fAlpha; }
    } else {
      fs.nPos = 0; fs.dt *= FIRE.fDec; fs.alpha = FIRE.alpha0;
    }
    const zero = P <= 0;
    const dt = fs.dt;
    let res = 0, sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < N; i++) {
      const i3 = 3 * i;
      if (fixed[i]) { v[i3] = v[i3 + 1] = v[i3 + 2] = 0; continue; }
      const im = invM[i];
      const fx = f[i3], fy = f[i3 + 1], fz = f[i3 + 2];
      sx += fx; sy += fy; sz += fz;
      const r = fx * fx + fy * fy + fz * fz;
      if (r > res) res = r;
      let vx = v[i3], vy = v[i3 + 1], vz = v[i3 + 2];
      if (zero) vx = vy = vz = 0;
      else if (mix > 0) {
        const keep = 1 - fs.alpha;
        vx = keep * vx + mix * fx * im; vy = keep * vy + mix * fy * im; vz = keep * vz + mix * fz * im;
      }
      vx += dt * fx * im; vy += dt * fy * im; vz += dt * fz * im;
      v[i3] = vx; v[i3 + 1] = vy; v[i3 + 2] = vz;
      x[i3] += dt * vx; x[i3 + 1] += dt * vy; x[i3 + 2] += dt * vz;
    }
    if (forceCtl) {
      let vy = zero ? 0 : (1 - fs.alpha) * ind.velocity[1] + mix * indF / this.indenterMass;
      vy += (dt * indF) / this.indenterMass;
      ind.velocity[1] = vy;
      ind.center[1] += dt * vy;
    }
    this.time += dt;
    this.iteration++;
    this.netForce = Math.hypot(sx, sy, sz);
    return Math.sqrt(res);
  }

  /** One viscous dynamic-relaxation step (quasi-static). Returns the max nodal residual. */
  stepViscous() {
    const { x, v, f, N, invM, fixed } = this;
    const dt = this.dtMax;
    this.fire.dt = dt;
    const forceCtl = this.forceControlActive();
    this.computeForces(false);
    const damp = 1 / (1 + this.alphaQS * dt);
    let res = 0, sx = 0, sy = 0, sz = 0;
    for (let i = 0; i < N; i++) {
      const i3 = 3 * i;
      if (fixed[i]) { v[i3] = v[i3 + 1] = v[i3 + 2] = 0; continue; }
      const fx = f[i3], fy = f[i3 + 1], fz = f[i3 + 2];
      sx += fx; sy += fy; sz += fz;
      const r = fx * fx + fy * fy + fz * fz;
      if (r > res) res = r;
      const im = invM[i] * dt;
      v[i3] = (v[i3] + fx * im) * damp;
      v[i3 + 1] = (v[i3 + 1] + fy * im) * damp;
      v[i3 + 2] = (v[i3 + 2] + fz * im) * damp;
      x[i3] += dt * v[i3]; x[i3 + 1] += dt * v[i3 + 1]; x[i3 + 2] += dt * v[i3 + 2];
    }
    if (forceCtl) {
      const ind = this.indenter;
      const F = ind.force[1] - this.indenterAppliedForce;
      ind.velocity[1] = (ind.velocity[1] + (dt * F) / this.indenterMass) * damp;
      ind.center[1] += dt * ind.velocity[1];
    }
    this.time += dt;
    this.iteration++;
    this.netForce = Math.hypot(sx, sy, sz);
    return Math.sqrt(res);
  }

  /** One explicit dynamic step. */
  stepDynamic(dt) {
    const { x, v, f, N, invM, fixed } = this;
    this.computeForces(false);
    const damp = 1 / (1 + this.alpha * dt);
    for (let i = 0; i < N; i++) {
      const i3 = 3 * i;
      if (fixed[i]) { v[i3] = v[i3 + 1] = v[i3 + 2] = 0; continue; }
      const im = invM[i] * dt;
      v[i3] = (v[i3] + f[i3] * im) * damp;
      v[i3 + 1] = (v[i3 + 1] + f[i3 + 1] * im) * damp;
      v[i3 + 2] = (v[i3 + 2] + f[i3 + 2] * im) * damp;
      x[i3] += dt * v[i3]; x[i3 + 1] += dt * v[i3 + 1]; x[i3 + 2] += dt * v[i3 + 2];
    }
    const ind = this.indenter;
    if (this.forceControlActive()) {
      const F = ind.force[1] - this.indenterAppliedForce;
      ind.velocity[1] = (ind.velocity[1] + (dt * F) / this.indenterMass) * damp;
      ind.center[1] += dt * ind.velocity[1];
    } else {
      ind.center[1] += dt * ind.velocity[1];
    }
    this.time += dt;
    this.iteration++;
  }

  forceControlActive() {
    return this.config.indenter.control === 'force' && (this.ctl.phase === 'load' || this.ctl.phase === 'unload');
  }

  // ---------------------------------------------------------------- control

  /** Place the indenter so it just touches the top of the inflated tube. */
  placeIndenterOnTube() {
    const ind = this.indenter, he = ind.halfExtents;
    let top = -Infinity;
    for (let i = 0; i < this.N; i++) {
      const dx = this.x[3 * i] - ind.center[0], dz = this.x[3 * i + 2] - ind.center[2];
      if (Math.abs(dx) <= Math.max(he[0], this.h) && Math.abs(dz) <= he[2]) top = Math.max(top, this.x[3 * i + 1]);
    }
    ind.center[1] = top + this.indenterBottom;
    ind.velocity.fill(0);
    this.indenterY0 = ind.center[1];
    this.indenterTarget = ind.center[1];
    this.anchorOn[this.bodies.length - 1].fill(0);
  }

  indenterDisplacement() {
    return this.indenterY0 === null ? 0 : this.indenterY0 - this.indenter.center[1];
  }

  residualReference() {
    return Math.max(Math.abs(this.pGauge), 100) * this.avgNodeArea;
  }

  get phase() { return this.ctl.phase; }
  get done() { return this.ctl.done; }

  /** Advance the simulation by up to `maxIterations` internal steps. */
  advance(maxIterations) {
    if (this.ctl.done) return;
    if (this.config.solver.mode === 'dynamic') this.advanceDynamic(maxIterations);
    else this.advanceQuasiStatic(maxIterations);
  }

  advanceQuasiStatic(maxIterations) {
    const c = this.ctl;
    const cfg = this.config;
    const s = cfg.solver;
    const ind = cfg.indenter;
    const nLoad = s.loadSteps;
    for (let it = 0; it < maxIterations && !c.done; it++) {
      // Set targets for the current increment.
      if (c.iter === 0) this.beginIncrement();
      // Ramp a displacement-controlled indenter over the first iterations.
      if (!this.forceControlActive() && c.indFrom !== undefined) {
        const ramp = Math.min(1, (c.iter + 1) / Math.max(1, s.minIterationsPerStep));
        const y = c.indFrom + (c.indTo - c.indFrom) * ramp;
        this.indenter.velocity[1] = (y - this.indenter.center[1]) / this.fire.dt;
        this.indenter.center[1] = y;
        if (ramp >= 1) this.indenter.velocity[1] = 0;
      }
      const res = this.relaxer === 'fire' ? this.stepFire() : this.stepViscous();
      c.iter++;
      this.lastResidual = res / this.residualReference();
      // Converged when every nodal residual is small relative to the nodal pressure
      // load AND the net force on the membrane (global equilibrium) is small relative
      // to the loads carried. The second test catches slow global modes whose
      // residual is spread thinly over many nodes.
      const loadScale = Math.max(Math.abs(this.indenter.force[1]), this.totalMass * 9.81) + this.residualReference();
      this.lastImbalance = this.netForce / loadScale;
      let converged = c.iter >= s.minIterationsPerStep && this.lastResidual < s.tolerance && this.lastImbalance < s.tolerance;
      if (converged && this.forceControlActive()) {
        const F = this.indenterAppliedForce;
        converged = Math.abs(this.indenter.force[1] - F) < s.tolerance * Math.max(F, 10 * this.residualReference());
      }
      const overrun = c.iter >= s.maxIterationsPerStep;
      if (this.forceControlActive() && this.indenterDisplacement() > 2.2 * cfg.geometry.radius) {
        this.finishIncrement(false);
        this.message = 'Indenter passed through the tube: no equilibrium (collapse).';
        c.phase = 'done'; c.done = true;
        break;
      }
      if (converged || overrun) {
        this.finishIncrement(converged);
        // Advance the schedule.
        c.iter = 0;
        c.step++;
        if (c.phase === 'inflate' && c.step >= s.inflationSteps) {
          this.seal();
          this.placeIndenterOnTube();
          c.phase = 'load'; c.step = 0;
        } else if (c.phase === 'load' && c.step >= nLoad) {
          if (ind.unload) { c.phase = 'unload'; c.step = 0; } else { c.phase = 'done'; c.done = true; }
        } else if (c.phase === 'unload' && c.step >= nLoad) {
          c.phase = 'done'; c.done = true;
        }
        if (c.done && !this.message) this.message = 'Finished.';
      }
    }
  }

  beginIncrement() {
    const c = this.ctl, cfg = this.config, s = cfg.solver, ind = cfg.indenter;
    this.fire.dt = 0.5 * this.dtMax; this.fire.alpha = FIRE.alpha0; this.fire.nPos = 0;
    c.indFrom = undefined;
    if (c.phase === 'inflate') {
      this.pTarget = (cfg.gas.gaugePressure * (c.step + 1)) / s.inflationSteps;
      return;
    }
    const frac = c.phase === 'load' ? (c.step + 1) / s.loadSteps : 1 - (c.step + 1) / s.loadSteps;
    if (ind.control === 'force') {
      this.indenterAppliedForce = ind.maxForce * frac;
    } else {
      c.indFrom = this.indenter.center[1];
      c.indTo = this.indenterY0 - ind.maxDisplacement * frac;
    }
  }

  finishIncrement(converged) {
    this.lastConverged = converged;
    this.computeForces(true);
    this.record(converged);
  }

  advanceDynamic(maxIterations) {
    const c = this.ctl, cfg = this.config, s = cfg.solver, ind = cfg.indenter;
    const dt = this.dtMax;
    const tInf = s.inflationTime, tSettle = tInf + s.settleTime;
    const loadDuration = ind.maxDisplacement / ind.speed;
    const sampleEvery = loadDuration / Math.max(10, s.loadSteps * 5);
    for (let it = 0; it < maxIterations && !c.done; it++) {
      const t = this.time;
      if (c.phase === 'inflate') {
        const r = tInf > 0 ? Math.min(1, t / tInf) : 1;
        this.pTarget = cfg.gas.gaugePressure * r * r * (3 - 2 * r);
        if (t >= tInf) { c.phase = 'settle'; this.computeForces(true); this.record(true); }
      } else if (c.phase === 'settle') {
        if (t >= tSettle) {
          this.seal();
          this.placeIndenterOnTube();
          c.phase = 'load'; c.tLoad = t; c.nextSample = t;
        }
      }
      if (c.phase === 'load' || c.phase === 'unload') {
        const tl = t - c.tLoad;
        const frac = c.phase === 'load' ? Math.min(1, tl / loadDuration) : Math.max(0, 1 - (tl - loadDuration) / loadDuration);
        if (ind.control === 'force') this.indenterAppliedForce = ind.maxForce * frac;
        else {
          const target = this.indenterY0 - ind.maxDisplacement * frac;
          this.indenter.velocity[1] = (target - this.indenter.center[1]) / dt;
        }
        if (t >= c.nextSample) {
          this.computeForces(true);
          this.record(true);
          c.nextSample += sampleEvery;
        }
        if (c.phase === 'load' && tl >= loadDuration) {
          if (ind.unload) c.phase = 'unload';
          else { c.phase = 'done'; c.done = true; this.message = 'Finished.'; this.computeForces(true); this.record(true); break; }
        } else if (c.phase === 'unload' && tl >= 2 * loadDuration) {
          c.phase = 'done'; c.done = true; this.message = 'Finished.'; this.computeForces(true); this.record(true); break;
        }
        if (ind.control === 'force' && this.indenterDisplacement() > 2.2 * cfg.geometry.radius) {
          c.phase = 'done'; c.done = true; this.message = 'Indenter passed through the tube (collapse).'; break;
        }
      }
      this.stepDynamic(dt);
    }
  }

  // ---------------------------------------------------------------- outputs

  /** Total upward reaction of the supports on the tube (N). Valid after computeForces. */
  supportReaction() {
    let r = -this.supports.reduce((s, b) => s + b.force[1], 0);
    for (let i = 0; i < this.N; i++) if (this.fixed[i]) r -= this.f[3 * i + 1];
    return r;
  }

  kineticEnergy() {
    let ke = 0;
    for (let i = 0; i < this.N; i++) {
      const i3 = 3 * i;
      ke += 0.5 * this.m[i] * (this.v[i3] ** 2 + this.v[i3 + 1] ** 2 + this.v[i3 + 2] ** 2);
    }
    return ke;
  }

  record(converged) {
    const st = this.stats;
    const last = this.records[this.records.length - 1];
    if (last && last.iteration === this.iteration && last.phase === this.ctl.phase) return;
    const finite = (v) => (Number.isFinite(v) ? v : null);
    this.records.push({
      phase: this.ctl.phase,
      step: this.ctl.step,
      iteration: this.iteration,
      time: this.time,
      converged,
      gaugePressure: this.pGauge,
      volume: this.volume,
      indenterDisplacement: this.indenterDisplacement(),
      indenterForce: this.indenter.force[1],
      appliedForce: this.indenterAppliedForce,
      supportReaction: this.supportReaction(),
      residual: finite(this.lastResidual),
      imbalance: finite(this.lastImbalance),
      maxVonMises: st.maxVonMises,
      maxPrincipalStrain: st.maxStrain,
      wrinkledFraction: st.wrinkledFraction,
      slackFraction: st.slackFraction,
    });
  }

  summary() {
    const st = this.stats ?? {};
    return {
      phase: this.ctl.phase,
      step: this.ctl.step,
      totalSteps: this.ctl.phase === 'inflate' ? this.config.solver.inflationSteps : this.config.solver.loadSteps,
      time: this.time,
      iteration: this.iteration,
      gaugePressure: this.pGauge,
      volume: this.volume,
      indenterDisplacement: this.indenterDisplacement(),
      indenterForce: this.indenter.force[1],
      supportReaction: this.supportReaction(),
      residual: this.lastResidual,
      imbalance: this.lastImbalance,
      kineticEnergy: this.kineticEnergy(),
      dt: this.config.solver.mode === 'dynamic' ? this.dtMax : this.fire.dt,
      ...st,
    };
  }

  /** Area-weighted nodal values of a field for display. */
  nodalField(field, out = new Float32Array(this.N)) {
    const { N, T, triangles: tri, A0 } = this;
    if (field === 'displacement') {
      for (let i = 0; i < N; i++) {
        const i3 = 3 * i;
        out[i] = Math.hypot(this.x[i3] - this.xRef[i3], this.x[i3 + 1] - this.xRef[i3 + 1], this.x[i3 + 2] - this.xRef[i3 + 2]);
      }
      return out;
    }
    const src = { vonMises: this.vm, maxPrincipalStress: this.s1, minPrincipalStress: this.s2, maxPrincipalStrain: this.e1 }[field];
    const w = this._wsum ?? (this._wsum = new Float64Array(N));
    out.fill(0); w.fill(0);
    for (let e = 0; e < T; e++) {
      const val = src ? src[e] : this.state[e] === STATE.TAUT ? 0 : this.state[e] === STATE.WRINKLED ? 1 : 2;
      for (let k = 0; k < 3; k++) {
        const i = tri[3 * e + k];
        out[i] += val * A0[e]; w[i] += A0[e];
      }
    }
    for (let i = 0; i < N; i++) out[i] /= w[i];
    return out;
  }

  info() {
    return {
      nodes: this.N, elements: this.T, hinges: this.H, elementSize: this.h, dtMax: this.dtMax,
      totalMass: this.totalMass, addedMassFraction: this.addedMassFraction,
      massDamping: this.alpha, omega1: this.omega1,
    };
  }
}

/** Run a simulation to completion (headless). */
export function runToCompletion(sim, { chunk = 2000, onProgress } = {}) {
  while (!sim.done) {
    sim.advance(chunk);
    onProgress?.(sim);
  }
  return sim.records;
}
