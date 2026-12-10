// three.js scene: deformed membrane coloured by a result field, plus rigid bodies.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { sampleRamp, WRINKLE_COLORS } from './colormap.js';

export class Viewer {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.domElement.classList.add('three');
    container.prepend(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x111214);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
    this.camera.position.set(1.4, 0.9, 2.2);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;

    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x30302a, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.8);
    key.position.set(2, 4, 3);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xaabbff, 0.6);
    rim.position.set(-3, 1, -2);
    this.scene.add(rim);

    this.root = new THREE.Group();
    this.scene.add(this.root);
    this.rigidMaterial = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, metalness: 0.6, roughness: 0.35 });
    this.indenterMaterial = new THREE.MeshStandardMaterial({ color: 0xc9cfd6, metalness: 0.7, roughness: 0.25 });

    this.options = { field: 'vonMises', wireframe: false, autoRange: true, range: [0, 1], showBodies: true, ramp: 'blue' };
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(h, 1);
    this.camera.updateProjectionMatrix();
  }

  /** Build meshes for a new simulation. */
  setSimulation(sim) {
    this.sim = sim;
    this.root.clear();
    const geo = new THREE.BufferGeometry();
    this.positions = new Float32Array(3 * sim.N);
    this.colors = new Float32Array(3 * sim.N);
    this.field = new Float32Array(sim.N);
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(sim.triangles), 1));
    this.membraneGeometry = geo;
    this.membrane = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      vertexColors: true, side: THREE.DoubleSide, roughness: 0.55, metalness: 0.0, flatShading: false,
    }));
    this.wire = new THREE.LineSegments(new THREE.WireframeGeometry(geo), new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.25 }));
    this.root.add(this.membrane);

    this.bodyMeshes = sim.bodies.map((b) => {
      const m = new THREE.Mesh(bodyGeometry(b), b === sim.indenter ? this.indenterMaterial : this.rigidMaterial);
      this.root.add(m);
      return m;
    });
    for (const sx of sim.supports.length ? [] : [-1, 1]) {
      // Clamped: draw the clamp blocks around the fixed ends.
      const s = sim.config.supports, g = sim.config.geometry;
      const len = g.length / 2 - s.span / 2 + 0.02;
      const box = new THREE.Mesh(new THREE.BoxGeometry(len, 2.6 * g.radius, 2.6 * g.radius),
        new THREE.MeshStandardMaterial({ color: 0x9aa3ad, metalness: 0.4, roughness: 0.5, transparent: true, opacity: 0.35 }));
      box.position.set(sx * (s.span / 2 + len / 2 - 0.01), 0, 0);
      this.root.add(box);
    }

    const R = sim.config.geometry.radius;
    const floorY = -(R + 2 * (sim.config.supports.radius ?? 0)) - 0.002;
    const size = Math.ceil(sim.config.geometry.length * 1.6 * 10) / 10;
    const grid = new THREE.GridHelper(size, Math.round(size * 10), 0x3a3d42, 0x26282c);
    grid.position.y = floorY;
    this.root.add(grid);

    this.arrow = new THREE.ArrowHelper(new THREE.Vector3(0, -1, 0), new THREE.Vector3(), 0.1, 0xe76624, 0.04, 0.025);
    this.root.add(this.arrow);
    this.applyOptions();
    this.update();
    this.frame(sim);
  }

  frame(sim) {
    const L = sim.config.geometry.length;
    this.controls.target.set(0, 0, 0);
    this.camera.position.set(0.55 * L, 0.45 * L, 1.1 * L);
    this.controls.update();
  }

  applyOptions() {
    if (!this.membrane) return;
    if (this.options.wireframe && !this.wire.parent) this.root.add(this.wire);
    if (!this.options.wireframe && this.wire.parent) this.root.remove(this.wire);
    this.bodyMeshes.forEach((m) => (m.visible = this.options.showBodies));
    this.arrow.visible = this.options.showBodies;
  }

  /** Copy positions and colours from the simulation. Returns the displayed range. */
  update() {
    const sim = this.sim;
    if (!sim) return null;
    const { x } = sim;
    for (let i = 0; i < 3 * sim.N; i++) this.positions[i] = x[i];
    const field = this.options.field;
    sim.nodalField(field, this.field);
    let lo = Infinity, hi = -Infinity;
    if (field === 'state') { lo = 0; hi = 2; }
    else if (this.options.autoRange) {
      for (let i = 0; i < sim.N; i++) { const v = this.field[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
      if (field !== 'minPrincipalStress') lo = Math.min(lo, 0);
    } else [lo, hi] = this.options.range;
    const noise = this.options.noise ?? 0; // below this the field is round-off
    // Signed field: diverging ramp centred on zero when anything is compressive.
    let ramp = this.options.ramp;
    if (ramp === 'diverging') {
      if (lo < -Math.max(noise, 1e-6 * Math.abs(hi))) { const m = Math.max(-lo, hi); lo = -m; hi = m; } else { ramp = 'blue'; lo = Math.max(lo, 0); }
    }
    // A (nearly) uniform field would amplify round-off noise: show it flat.
    if (!(hi - lo > noise)) hi = lo + Math.max(noise, 1e-12);
    const c = [0, 0, 0];
    for (let i = 0; i < sim.N; i++) {
      if (field === 'state') {
        const v = this.field[i]; // 0 taut .. 1 wrinkled .. 2 slack (area-weighted)
        const a = v <= 1 ? WRINKLE_COLORS[0] : WRINKLE_COLORS[1];
        const b = v <= 1 ? WRINKLE_COLORS[1] : WRINKLE_COLORS[2];
        const t = v <= 1 ? v : v - 1;
        for (let k = 0; k < 3; k++) c[k] = a[k] + (b[k] - a[k]) * t;
      } else sampleRamp(ramp, (this.field[i] - lo) / (hi - lo), c);
      this.colors[3 * i] = c[0]; this.colors[3 * i + 1] = c[1]; this.colors[3 * i + 2] = c[2];
    }
    const geo = this.membraneGeometry;
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    if (this.wire.parent) { this.wire.geometry.dispose(); this.wire.geometry = new THREE.WireframeGeometry(geo); }

    sim.bodies.forEach((b, k) => this.bodyMeshes[k].position.set(b.center[0], b.center[1], b.center[2]));
    const F = sim.indenter.force[1];
    const ind = sim.indenter;
    const top = ind.center[1] + ind.halfExtents[1];
    const len = Math.min(0.25, Math.abs(F) / 2000 + 0.02);
    this.arrow.position.set(ind.center[0], top + len + 0.01, ind.center[2]);
    this.arrow.setLength(len, Math.min(0.04, len * 0.5), 0.025);
    return { lo, hi, ramp };
  }

  render() {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}

function bodyGeometry(b) {
  if (b.shape === 'sphere') return new THREE.SphereGeometry(b.radius, 48, 24);
  if (b.shape === 'box') {
    return new THREE.BoxGeometry(b.size[0], b.size[1], b.size[2]);
  }
  const g = new THREE.CylinderGeometry(b.radius, b.radius, b.length, 48, 1);
  g.rotateX(Math.PI / 2); // three.js cylinders run along y; ours run along z
  return g;
}
