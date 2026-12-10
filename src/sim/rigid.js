// Rigid bodies as signed distance fields (negative inside). Bodies translate only.

export class RigidBody {
  /**
   * @param {object} o
   * @param {'cylinder'|'sphere'|'box'} o.shape  cylinder axis is z
   * @param {number[]} o.center
   */
  constructor({ name, shape, center, radius = 0, length = 0, size = [0, 0, 0], edgeRadius = 0, friction = 0 }) {
    this.name = name;
    this.shape = shape;
    this.center = Float64Array.from(center);
    this.radius = radius;
    this.length = length;
    this.size = size.slice();
    this.edgeRadius = Math.min(edgeRadius, ...size.map((s) => s / 2));
    this.friction = friction;
    this.velocity = new Float64Array(3);
    this.force = new Float64Array(3); // contact force exerted BY the membrane ON this body
    this.halfExtents = this.computeHalfExtents();
  }

  computeHalfExtents() {
    if (this.shape === 'cylinder') return [this.radius, this.radius, this.length / 2];
    if (this.shape === 'sphere') return [this.radius, this.radius, this.radius];
    return this.size.map((s) => s / 2);
  }

  /** Signed distance from a point given relative to the body centre. */
  sdfLocal(px, py, pz) {
    if (this.shape === 'sphere') return Math.hypot(px, py, pz) - this.radius;
    if (this.shape === 'cylinder') {
      const dr = Math.hypot(px, py) - this.radius;
      const dz = Math.abs(pz) - this.length / 2;
      return Math.min(Math.max(dr, dz), 0) + Math.hypot(Math.max(dr, 0), Math.max(dz, 0));
    }
    const r = this.edgeRadius;
    const qx = Math.abs(px) - (this.size[0] / 2 - r);
    const qy = Math.abs(py) - (this.size[1] / 2 - r);
    const qz = Math.abs(pz) - (this.size[2] / 2 - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
  }

  /**
   * Query a world point. Returns the signed distance and writes the outward unit
   * normal into `n` when the point is within `margin` of the surface; otherwise
   * returns +Infinity cheaply.
   */
  query(x, y, z, n, margin = 0) {
    const px = x - this.center[0], py = y - this.center[1], pz = z - this.center[2];
    const he = this.halfExtents;
    if (Math.abs(px) > he[0] + margin || Math.abs(py) > he[1] + margin || Math.abs(pz) > he[2] + margin) return Infinity;
    const d = this.sdfLocal(px, py, pz);
    if (d > margin) return Infinity;
    const e = 1e-6 * Math.max(he[0], he[1], he[2]);
    let gx = this.sdfLocal(px + e, py, pz) - this.sdfLocal(px - e, py, pz);
    let gy = this.sdfLocal(px, py + e, pz) - this.sdfLocal(px, py - e, pz);
    let gz = this.sdfLocal(px, py, pz + e) - this.sdfLocal(px, py, pz - e);
    const gl = Math.hypot(gx, gy, gz) || 1;
    n[0] = gx / gl; n[1] = gy / gl; n[2] = gz / gl;
    return d;
  }
}
