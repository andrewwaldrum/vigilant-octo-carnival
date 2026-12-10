import GUI from 'lil-gui';
import { normalizeConfig, clone, DEFAULT_CONFIG } from './sim/config.js';
import { Simulation } from './sim/simulation.js';
import { recordsToCSV, buildResults } from './sim/results.js';
import { Viewer } from './ui/viewer.js';
import { LoadChart, CHART_Y } from './ui/chart.js';
import { drawRamp, WRINKLE_LABELS } from './ui/colormap.js';
import { ConfigFile, download, canWriteInPlace } from './ui/io.js';

const EXAMPLES = import.meta.glob('../configs/*.json', { eager: true, import: 'default' });
const $ = (id) => document.getElementById(id);

const FIELDS = {
  vonMises: { label: 'Von Mises stress', unit: 'MPa', scale: 1e-6, ramp: 'blue' },
  maxPrincipalStress: { label: 'Max principal stress', unit: 'MPa', scale: 1e-6, ramp: 'blue' },
  minPrincipalStress: { label: 'Min principal stress', unit: 'MPa', scale: 1e-6, ramp: 'diverging' },
  maxPrincipalStrain: { label: 'Max principal strain', unit: '%', scale: 100, ramp: 'blue' },
  displacement: { label: 'Displacement since sealing', unit: 'mm', scale: 1e3, ramp: 'blue' },
  state: { label: 'Membrane state', unit: '', scale: 1, ramp: null },
};

class App {
  constructor() {
    this.viewer = new Viewer($('viewport'));
    this.chart = new LoadChart($('chart'), $('chart-tip'), $('chart-legend'));
    this.file = new ConfigFile($('file-input'));
    this.running = false;
    this.stepUntil = null;
    this.dirty = false;
    this.display = { field: 'vonMises', wireframe: false, showBodies: true, autoRange: true, min: 0, max: 5, speed: 1 };

    this.initToolbar();
    this.initChartSelect();
    this.loadInitialConfig();
    requestAnimationFrame((t) => this.loop(t));
  }

  // ------------------------------------------------------------ config + model

  async loadInitialConfig() {
    const param = new URLSearchParams(location.search).get('config');
    if (param) {
      try {
        const res = await fetch(param);
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
        if (this.setConfig(await res.json(), param.split('/').pop())) return;
      } catch (e) {
        this.toast(`Could not load ${param}: ${e.message}`, true);
      }
    }
    const first = Object.entries(EXAMPLES).find(([k]) => k.endsWith('three-point-bending.json'));
    this.setConfig(first ? first[1] : DEFAULT_CONFIG, first ? 'three-point-bending.json' : null, { example: true });
  }

  /** Validate and apply a config object. Returns true on success. */
  setConfig(raw, fileName = null, { example = false } = {}) {
    const { config, errors, warnings } = normalizeConfig(raw);
    if (errors.length) {
      this.toast(`Config has errors:\n• ${errors.join('\n• ')}`, true);
      return false;
    }
    if (warnings.length) this.toast(`Loaded with warnings:\n• ${warnings.join('\n• ')}`);
    this.config = config;
    if (example) this.file.forget(fileName);
    this.dirty = false;
    this.buildGui();
    this.rebuild();
    return true;
  }

  rebuild() {
    this.pause();
    const { config, errors } = normalizeConfig(this.config);
    if (errors.length) {
      this.toast(`Invalid parameters:\n• ${errors.join('\n• ')}`, true);
      return;
    }
    try {
      this.sim = new Simulation(config);
    } catch (e) {
      this.toast(`Could not build the model: ${e.message}`, true);
      return;
    }
    this.viewer.setSimulation(this.sim);
    this.chart.setData([], this.sim.analytic);
    this.updateTitle();
    this.refresh();
  }

  markDirty() {
    this.dirty = true;
    this.updateTitle();
    this.rebuild();
  }

  updateTitle() {
    const name = this.file.name ? ` — ${this.file.name}` : '';
    $('config-name').textContent = `${this.config.name}${name}${this.dirty ? ' •' : ''}`;
    document.title = `${this.dirty ? '• ' : ''}${this.config.name} · Inflatable Sim`;
  }

  // ------------------------------------------------------------ GUI

  buildGui() {
    this.gui?.destroy();
    const gui = (this.gui = new GUI({ title: 'Simulation setup' }));
    const c = this.config;
    const ch = () => this.markDirty();
    const add = (folder, obj, key, ...args) => folder.add(obj, key, ...args).onFinishChange(ch);

    gui.add(c, 'name').name('Name').onFinishChange(() => { this.dirty = true; this.updateTitle(); });

    const g = gui.addFolder('Geometry (inflated tube)');
    add(g, c.geometry, 'length', 0.2, 10, 0.01).name('Length tip–tip (m)');
    add(g, c.geometry, 'radius', 0.01, 1, 0.005).name('Radius (m)');
    add(g, c.geometry, 'caps', ['hemisphere', 'flat']).name('End caps');
    add(g, c.geometry, 'circumferentialSegments', 12, 64, 1).name('Mesh: segments');

    const m = gui.addFolder('Membrane material');
    add(m, c.material, 'youngsModulus').name("Young's modulus (Pa)");
    add(m, c.material, 'poissonRatio', 0, 0.49, 0.01).name("Poisson's ratio");
    add(m, c.material, 'thickness').name('Thickness (m)');
    add(m, c.material, 'density').name('Density (kg/m³)');
    add(m, c.material, 'tensionOnly').name('Tension only (wrinkling)');
    add(m, c.material, 'bendingFactor', 0, 1000).name('Bending stiffness ×');

    const ga = gui.addFolder('Gas');
    add(ga, c.gas, 'model', ['isothermal', 'adiabatic', 'constantPressure']).name('Model after sealing');
    add(ga, c.gas, 'gaugePressure', 0, 200000, 100).name('Inflation pressure (Pa)');
    add(ga, c.gas, 'ambientPressure').name('Ambient pressure (Pa)');
    const gamma = add(ga, c.gas, 'gamma', 1, 1.67, 0.01).name('γ (adiabatic)');

    const s = gui.addFolder('Supports');
    add(s, c.supports, 'type', ['rollers', 'clamped']).name('Type');
    add(s, c.supports, 'span', 0.1, 10, 0.01).name('Span (m)');
    const sr = add(s, c.supports, 'radius', 0.005, 0.5, 0.005).name('Roller radius (m)');
    const sf = add(s, c.supports, 'friction', 0, 2, 0.05).name('Roller friction μ');

    const i = gui.addFolder('Indenter (rigid body)');
    add(i, c.indenter, 'shape', ['cylinder', 'sphere', 'box']).name('Shape');
    const ir = add(i, c.indenter, 'radius', 0.005, 1, 0.005).name('Radius (m)');
    const il = add(i, c.indenter, 'length', 0.01, 2, 0.01).name('Cylinder length (m)');
    const bx = ['x', 'y', 'z'].map((ax, k) => add(i, c.indenter.size, k, 0.005, 2, 0.005).name(`Box ${ax} (m)`));
    const be = add(i, c.indenter, 'edgeRadius', 0, 0.1, 0.001).name('Box edge radius (m)');
    add(i, c.indenter, 'x', -5, 5, 0.01).name('Position x (m)');
    add(i, c.indenter, 'friction', 0, 2, 0.05).name('Friction μ');
    add(i, c.indenter, 'control', ['displacement', 'force']).name('Control');
    const md = add(i, c.indenter, 'maxDisplacement', 0.001, 1, 0.001).name('Max displacement (m)');
    const mf = add(i, c.indenter, 'maxForce', 1, 1e5).name('Max force (N)');
    add(i, c.indenter, 'unload').name('Unload afterwards');
    const im = add(i, c.indenter, 'mass', 0.01, 1000).name('Mass (kg, dynamic)');
    const sp = add(i, c.indenter, 'speed', 0.001, 10, 0.001).name('Speed (m/s, dynamic)');

    const so = gui.addFolder('Solver');
    add(so, c.solver, 'mode', ['quasistatic', 'dynamic']).name('Mode');
    const rel = add(so, c.solver, 'relaxation', ['fire', 'viscous']).name('Relaxation');
    const is = add(so, c.solver, 'inflationSteps', 1, 50, 1).name('Inflation steps');
    add(so, c.solver, 'loadSteps', 1, 200, 1).name('Load steps');
    const tol = add(so, c.solver, 'tolerance', 0.0005, 0.1).name('Tolerance');
    const mx = add(so, c.solver, 'maxIterationsPerStep', 100, 1e6, 100).name('Max iterations/step');
    const grav = { gy: c.solver.gravity[1] };
    so.add(grav, 'gy', -20, 0, 0.01).name('Gravity y (m/s²)').onFinishChange((v) => { c.solver.gravity[1] = v; ch(); });
    const damp = { auto: c.solver.damping === 'auto', value: c.solver.damping === 'auto' ? 10 : c.solver.damping };
    so.add(damp, 'auto').name('Auto damping').onFinishChange((v) => { c.solver.damping = v ? 'auto' : damp.value; dv.show(!v); ch(); });
    const dv = so.add(damp, 'value', 0, 5000).name('Damping α (1/s)').onFinishChange((v) => { c.solver.damping = v; ch(); });
    dv.show(!damp.auto);
    const ms = add(so, c.solver, 'massScaling', 1, 1000).name('Mass scaling (dynamic)');
    const it = add(so, c.solver, 'inflationTime', 0, 5, 0.01).name('Inflation time (s, dyn.)');
    const st = add(so, c.solver, 'settleTime', 0, 5, 0.01).name('Settle time (s, dyn.)');
    so.close();

    const d = gui.addFolder('Display');
    d.add(this.display, 'field', Object.fromEntries(Object.entries(FIELDS).map(([k, v]) => [v.label, k]))).name('Colour by').onChange(() => this.refresh());
    d.add(this.display, 'wireframe').name('Mesh lines').onChange(() => this.refresh());
    d.add(this.display, 'showBodies').name('Rigid bodies').onChange(() => this.refresh());
    d.add(this.display, 'autoRange').name('Auto colour range').onChange((v) => { rmin.show(!v); rmax.show(!v); this.refresh(); });
    const rmin = d.add(this.display, 'min').name('Range min (shown units)').onChange(() => this.refresh());
    const rmax = d.add(this.display, 'max').name('Range max (shown units)').onChange(() => this.refresh());
    rmin.show(!this.display.autoRange); rmax.show(!this.display.autoRange);
    d.add(this.display, 'speed', { Slow: 0.25, Normal: 1, Fast: 3 }).name('Sim speed');

    const vis = () => {
      const cyl = c.indenter.shape === 'cylinder', box = c.indenter.shape === 'box';
      ir.show(!box); il.show(cyl); bx.forEach((b) => b.show(box)); be.show(box);
      const force = c.indenter.control === 'force', dyn = c.solver.mode === 'dynamic';
      md.show(!force || dyn); mf.show(force);
      im.show(dyn); sp.show(dyn); ms.show(dyn); it.show(dyn); st.show(dyn);
      rel.show(!dyn); is.show(!dyn); tol.show(!dyn); mx.show(!dyn);
      sr.show(c.supports.type === 'rollers'); sf.show(c.supports.type === 'rollers');
      gamma.show(c.gas.model === 'adiabatic');
    };
    vis();
    gui.onFinishChange(vis);
  }

  // ------------------------------------------------------------ toolbar

  initToolbar() {
    $('btn-run').onclick = () => (this.running ? this.pause() : this.run());
    $('btn-reset').onclick = () => this.rebuild();
    $('btn-step').onclick = () => { if (this.sim.done) return; this.stepUntil = this.sim.records.length + 1; this.run(); };
    $('btn-open').onclick = () => this.openFile();
    $('btn-save').onclick = () => this.saveFile(false);
    $('btn-save-as').onclick = () => this.saveFile(true);
    $('btn-save-as').hidden = !canWriteInPlace;
    if (!canWriteInPlace) $('btn-save').title = 'Download the config as a JSON file (this browser cannot write files in place)';
    $('btn-csv').onclick = () => download(recordsToCSV(this.sim.records), `${this.baseName()}-results.csv`, 'text/csv');
    $('btn-json').onclick = () => download(JSON.stringify(buildResults(this.sim), null, 2), `${this.baseName()}-results.json`, 'application/json');

    const sel = $('sel-example');
    for (const key of Object.keys(EXAMPLES).sort()) {
      const name = key.split('/').pop();
      sel.append(new Option(EXAMPLES[key].name ?? name, key));
    }
    sel.onchange = () => {
      if (!sel.value) return;
      if (this.confirmDiscard()) this.setConfig(clone(EXAMPLES[sel.value]), sel.value.split('/').pop(), { example: true });
      sel.value = '';
    };

    window.addEventListener('keydown', (e) => {
      if (e.target.closest('input, select, textarea')) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === 's') { e.preventDefault(); this.saveFile(e.shiftKey); }
      else if (mod && e.key === 'o') { e.preventDefault(); this.openFile(); }
      else if (e.key === ' ') { e.preventDefault(); this.running ? this.pause() : this.run(); }
      else if (e.key === 'r' && !mod) this.rebuild();
    });
    window.addEventListener('beforeunload', (e) => { if (this.dirty) e.preventDefault(); });

    // Drag and drop JSON configs.
    const hint = $('drop-hint');
    window.addEventListener('dragover', (e) => { e.preventDefault(); hint.hidden = false; });
    window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) hint.hidden = true; });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      hint.hidden = true;
      const item = [...e.dataTransfer.items].find((it) => it.kind === 'file');
      if (!item || !this.confirmDiscard()) return;
      try {
        const res = await this.file.fromDrop(item);
        if (res) this.applyText(res.text, res.name);
      } catch (err) { this.toast(`Could not read the dropped file: ${err.message}`, true); }
    });
  }

  initChartSelect() {
    const sel = $('sel-chart-y');
    for (const [k, v] of Object.entries(CHART_Y)) sel.append(new Option(`${v.label} (${v.unit})`, k));
    sel.onchange = () => { this.chart.yKey = sel.value; this.chart.draw(); };
  }

  baseName() {
    return (this.file.name ?? this.config.name).replace(/\.json$/i, '').replace(/[^\w.-]+/g, '-').toLowerCase();
  }

  confirmDiscard() {
    return !this.dirty || window.confirm('Discard unsaved changes to the current config?');
  }

  async openFile() {
    if (!this.confirmDiscard()) return;
    try {
      const res = await this.file.open();
      if (res) this.applyText(res.text, res.name);
    } catch (e) { this.toast(`Could not open the file: ${e.message}`, true); }
  }

  applyText(text, name) {
    let raw;
    try { raw = JSON.parse(text); } catch (e) { this.toast(`${name} is not valid JSON: ${e.message}`, true); return; }
    if (this.setConfig(raw, name)) this.toast(`Loaded ${name}`);
  }

  async saveFile(saveAs) {
    const { config, errors } = normalizeConfig(this.config);
    if (errors.length) { this.toast(`Fix these before saving:\n• ${errors.join('\n• ')}`, true); return; }
    try {
      const name = await this.file.save(JSON.stringify(config, null, 2) + '\n', { saveAs, suggestedName: `${this.baseName()}.json` });
      if (!name) return;
      this.dirty = false;
      this.updateTitle();
      this.toast(canWriteInPlace ? `Saved ${name}` : `Downloaded ${name}`);
    } catch (e) { this.toast(`Could not save: ${e.message}`, true); }
  }

  // ------------------------------------------------------------ run loop

  run() {
    if (!this.sim || this.sim.done) return;
    this.running = true;
    $('btn-run').textContent = 'Pause';
  }

  pause() {
    this.running = false;
    this.stepUntil = null;
    $('btn-run').textContent = this.sim?.done ? 'Done' : 'Run';
  }

  loop() {
    requestAnimationFrame((t) => this.loop(t));
    const sim = this.sim;
    if (sim && this.running) {
      const budget = 22 * this.display.speed;
      const t0 = performance.now();
      const n0 = sim.records.length;
      while (performance.now() - t0 < budget && !sim.done) {
        sim.advance(20);
        if (this.stepUntil !== null && sim.records.length >= this.stepUntil) break;
      }
      sim.computeForces(true); // live stress field for display
      if (sim.records.length !== n0) this.chart.setData(sim.records, sim.analytic);
      if (sim.done || (this.stepUntil !== null && sim.records.length >= this.stepUntil)) this.pause();
      this.refresh(false);
    }
    this.viewer.render();
  }

  refresh(full = true) {
    if (!this.sim) return;
    const f = FIELDS[this.display.field];
    Object.assign(this.viewer.options, {
      field: this.display.field, wireframe: this.display.wireframe, showBodies: this.display.showBodies,
      autoRange: this.display.autoRange, range: [this.display.min / f.scale, this.display.max / f.scale], ramp: f.ramp ?? 'blue', noise: 1e-3 / f.scale,
    });
    if (full) this.viewer.applyOptions();
    const range = this.viewer.update();
    this.updateLegend(f, range);
    this.updateHud();
    if (full) this.chart.setData(this.sim.records, this.sim.analytic);
  }

  updateLegend(f, { lo, hi, ramp }) {
    $('legend-title').textContent = f.unit ? `${f.label} (${f.unit})` : f.label;
    const cat = !f.ramp;
    $('legend-bar').hidden = cat;
    $('legend-min').parentElement.hidden = cat;
    if (!cat) {
      if (this._ramp !== ramp) { drawRamp($('legend-bar'), ramp); this._ramp = ramp; }
      const digits = Math.abs(hi * f.scale) < 10 ? 2 : 1;
      $('legend-min').textContent = (lo * f.scale).toFixed(digits);
      $('legend-max').textContent = (hi * f.scale).toFixed(digits);
    }
    const cats = cat ? WRINKLE_LABELS.map((l, i) => `<span style="--c:${['#5f6b7a', '#e76624', '#eb6263'][i]}">${l}</span>`).join('') : '';
    if ($('legend-cats').innerHTML !== cats) $('legend-cats').innerHTML = cats;
  }

  updateHud() {
    const sim = this.sim, s = sim.summary(), info = sim.info(), cfg = sim.config;
    const dyn = cfg.solver.mode === 'dynamic';
    const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '–');
    let progress;
    if (dyn) {
      const total = cfg.solver.inflationTime + cfg.solver.settleTime + (cfg.indenter.maxDisplacement / cfg.indenter.speed) * (cfg.indenter.unload ? 2 : 1);
      progress = Math.min(1, s.time / total);
    } else {
      const total = cfg.solver.inflationSteps + cfg.solver.loadSteps * (cfg.indenter.unload ? 2 : 1);
      const done = s.phase === 'inflate' ? s.step : cfg.solver.inflationSteps + (s.phase === 'unload' ? cfg.solver.loadSteps : 0) + s.step;
      progress = sim.done ? 1 : done / total;
    }
    const phaseLabel = { inflate: 'Inflating', settle: 'Settling', load: 'Loading', unload: 'Unloading', done: 'Done' }[s.phase];
    const resBad = !dyn && s.phase !== 'done' && Number.isFinite(s.residual) && (s.residual > cfg.solver.tolerance || s.imbalance > cfg.solver.tolerance);
    const st = s.wrinkledFraction ?? 0;
    $('hud').innerHTML = `
      <h3>${cfg.solver.mode === 'dynamic' ? 'Dynamic' : 'Quasi-static'} · <span class="phase">${phaseLabel}${s.phase === 'done' ? '' : ` ${dyn ? '' : `${s.step + 1}/${s.totalSteps}`}`}</span></h3>
      <div class="progress"><div style="width:${(progress * 100).toFixed(1)}%"></div></div>
      <table>
        <tr><td>Gauge pressure</td><td>${fmt(s.gaugePressure / 1000)} kPa</td></tr>
        <tr><td>Volume</td><td>${fmt(s.volume * 1000, 3)} L</td></tr>
        <tr><td>Indenter displacement</td><td>${fmt(s.indenterDisplacement * 1000, 1)} mm</td></tr>
        <tr><td>Indenter force</td><td>${fmt(s.indenterForce, 1)} N</td></tr>
        ${cfg.indenter.control === 'force' ? `<tr><td>Applied force</td><td>${fmt(sim.indenterAppliedForce, 1)} N</td></tr>` : ''}
        <tr><td>Support reaction</td><td>${fmt(s.supportReaction, 1)} N</td></tr>
        <tr class="sep"><td>Max von Mises</td><td>${fmt(s.maxVonMises / 1e6)} MPa</td></tr>
        <tr><td>Max principal strain</td><td>${fmt(s.maxStrain * 100, 2)} %</td></tr>
        <tr><td>Wrinkled / slack area</td><td>${fmt(st * 100, 1)} / ${fmt((s.slackFraction ?? 0) * 100, 1)} %</td></tr>
        <tr><td>Hoop stress pR/t</td><td>${fmt(sim.analytic.hoopStress / 1e6)} MPa</td></tr>
        <tr class="sep"><td>${dyn ? 'Time' : 'Pseudo-time'}</td><td>${dyn ? fmt(s.time * 1000, 1) + ' ms' : s.iteration + ' it'}</td></tr>
        ${dyn ? `<tr><td>Kinetic energy</td><td>${fmt(s.kineticEnergy, 4)} J</td></tr>` : `<tr><td>Residual / imbalance</td><td class="${resBad ? 'bad' : ''}">${fmt(s.residual, 4)} / ${fmt(s.imbalance, 4)}</td></tr>`}
        <tr><td>Model</td><td>${info.nodes} nodes · ${info.elements} el.</td></tr>
        <tr><td>Time step</td><td>${s.dt.toExponential(2)} s</td></tr>
      </table>
      ${sim.message ? `<div class="msg">${sim.message}</div>` : ''}`;
    $('btn-step').disabled = sim.done;
    $('btn-run').disabled = sim.done;
    if (sim.done) $('btn-run').textContent = 'Done';
  }

  toast(msg, error = false) {
    const el = $('toast');
    el.textContent = msg;
    el.className = error ? 'error' : '';
    el.hidden = false;
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => (el.hidden = true), error ? 9000 : 3500);
  }
}

window.app = new App();
