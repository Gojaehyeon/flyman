import * as THREE from 'three';

interface Particle {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  color: THREE.Color;
  gravity: number;
}

const MAX_PARTICLES = 800;

export class ParticleSystem {
  private particles: Particle[] = [];
  private points: THREE.Points;
  private geo: THREE.BufferGeometry;
  private posArr: Float32Array;
  private colArr: Float32Array;

  constructor(scene: THREE.Scene) {
    this.geo = new THREE.BufferGeometry();
    this.posArr = new Float32Array(MAX_PARTICLES * 3);
    this.colArr = new Float32Array(MAX_PARTICLES * 3);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.posArr, 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.colArr, 3));
    this.geo.setDrawRange(0, 0);
    const mat = new THREE.PointsMaterial({
      size: 0.5,
      vertexColors: true,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    scene.add(this.points);
  }

  burst(
    pos: THREE.Vector3,
    color: number,
    count: number,
    opts: { speed?: number; life?: number; gravity?: number; spread?: number } = {}
  ): void {
    const { speed = 7, life = 0.8, gravity = 14, spread = 1 } = opts;
    const c = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      if (this.particles.length >= MAX_PARTICLES) break;
      const dir = new THREE.Vector3(
        (Math.random() - 0.5) * 2 * spread,
        (Math.random() - 0.5) * 2 * spread,
        (Math.random() - 0.5) * 2 * spread
      )
        .normalize()
        .multiplyScalar(speed * (0.5 + Math.random()));
      this.particles.push({
        pos: pos.clone(),
        vel: dir,
        life,
        maxLife: life,
        color: c.clone(),
        gravity,
      });
    }
  }

  /** Drop one trail particle that drifts and fades. Used for boost streak. */
  trail(pos: THREE.Vector3, color: number, vel: THREE.Vector3, life = 0.5): void {
    if (this.particles.length >= MAX_PARTICLES) return;
    this.particles.push({
      pos: pos.clone(),
      vel: vel.clone(),
      life,
      maxLife: life,
      color: new THREE.Color(color),
      gravity: 0,
    });
  }

  update(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vel.y -= p.gravity * dt;
      p.pos.addScaledVector(p.vel, dt);
    }
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const fade = p.life / p.maxLife;
      this.posArr[i * 3] = p.pos.x;
      this.posArr[i * 3 + 1] = p.pos.y;
      this.posArr[i * 3 + 2] = p.pos.z;
      this.colArr[i * 3] = p.color.r * fade;
      this.colArr[i * 3 + 1] = p.color.g * fade;
      this.colArr[i * 3 + 2] = p.color.b * fade;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
    this.geo.setDrawRange(0, this.particles.length);
  }

  clear(): void {
    this.particles = [];
    this.geo.setDrawRange(0, 0);
  }
}
