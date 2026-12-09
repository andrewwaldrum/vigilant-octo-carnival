import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const shapes = {
  orb: [1, 1, 1],
  pillow: [1.3, 0.65, 1],
  capsule: [0.8, 1.25, 0.8],
};

export class Inflatable {
  constructor(shape = 'orb') {
    const source = new THREE.IcosahedronGeometry(1, 3);
    source.deleteAttribute('normal');
    source.deleteAttribute('uv');
    this.geometry = mergeVertices(source);
    source.dispose();
    const positions = this.geometry.attributes.position;
    const scale = shapes[shape] || shapes.orb;
    this.positions = [];
    this.velocities = [];
    this.forces = [];
    for (let i = 0; i < positions.count; i++) {
      this.positions.push(new THREE.Vector3(
        positions.getX(i) * scale[0],
        positions.getY(i) * scale[1] + 1.65,
        positions.getZ(i) * scale[2],
      ));
      this.velocities.push(new THREE.Vector3());
      this.forces.push(new THREE.Vector3());
    }

    this.faces = [];
    this.springs = [];
    const edges = new Set();
    const indices = this.geometry.index.array;
    for (let i = 0; i < indices.length; i += 3) {
      const face = [indices[i], indices[i + 1], indices[i + 2]];
      this.faces.push(face);
      for (let j = 0; j < 3; j++) {
        const a = face[j];
        const b = face[(j + 1) % 3];
        const key = [Math.min(a, b), Math.max(a, b)].join(':');
        if (!edges.has(key)) {
          edges.add(key);
          this.springs.push({ a, b, length: this.positions[a].distanceTo(this.positions[b]) });
        }
      }
    }
    this.restVolume = this.volume();
    this.updateGeometry();
  }

  volume() {
    let volume = 0;
    for (const [a, b, c] of this.faces) {
      volume += this.positions[a].dot(new THREE.Vector3().crossVectors(this.positions[b], this.positions[c])) / 6;
    }
    return Math.max(Math.abs(volume), 0.01);
  }

  step(dt, settings, drag) {
    const mass = 0.08;
    const pressure = settings.pressure * 14 * this.restVolume / this.volume();
    const stiffness = 18 + settings.stiffness * 110;
    for (let i = 0; i < this.positions.length; i++) {
      this.forces[i].set(0, -settings.gravity * mass, 0).addScaledVector(this.velocities[i], -0.16);
    }
    const delta = new THREE.Vector3();
    for (const spring of this.springs) {
      delta.subVectors(this.positions[spring.b], this.positions[spring.a]);
      const length = delta.length();
      if (length < 0.00001) continue;
      delta.multiplyScalar(stiffness * (length - spring.length) / length);
      this.forces[spring.a].add(delta);
      this.forces[spring.b].sub(delta);
    }
    const ab = new THREE.Vector3();
    const ac = new THREE.Vector3();
    const normal = new THREE.Vector3();
    for (const [a, b, c] of this.faces) {
      ab.subVectors(this.positions[b], this.positions[a]);
      ac.subVectors(this.positions[c], this.positions[a]);
      normal.crossVectors(ab, ac).multiplyScalar(pressure / 6);
      this.forces[a].add(normal);
      this.forces[b].add(normal);
      this.forces[c].add(normal);
    }
    if (drag) {
      this.forces[drag.index].addScaledVector(delta.subVectors(drag.target, this.positions[drag.index]), 38);
      this.forces[drag.index].addScaledVector(this.velocities[drag.index], -2);
    }
    for (let i = 0; i < this.positions.length; i++) {
      const velocity = this.velocities[i];
      const position = this.positions[i];
      velocity.addScaledVector(this.forces[i], dt / mass);
      position.addScaledVector(velocity, dt);
      if (position.y < 0.03) {
        position.y = 0.03;
        if (velocity.y < 0) velocity.y *= -0.25;
        velocity.x *= 0.96;
        velocity.z *= 0.96;
      }
    }
  }

  updateGeometry() {
    const attribute = this.geometry.attributes.position;
    this.positions.forEach((position, i) => attribute.setXYZ(i, position.x, position.y, position.z));
    attribute.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
  }
}
