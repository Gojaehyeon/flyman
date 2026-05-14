import * as THREE from 'three';
import type { FlightInput } from './pose.ts';
import { ParticleSystem } from './particles.ts';
import { GameAudio } from './audio.ts';

export interface GameStats {
  score: number;
  coins: number;
  distance: number;
  alive: boolean;
  boostEnergy: number; // 0..1
  boosting: boolean;
  speed: number;
}

const WORLD = {
  canyonHalfWidth: 16,
  canyonHeight: 30,
  baseSpeed: 20,
  maxSpeed: 50,
  spawnAhead: 240,
  cullBehind: 30,
  baseSpacing: 28,
  minSpacing: 18,
  difficultyDistance: 1500,
  boostSpeedMul: 1.7,
  boostDuration: 1.6,
  boostChargePerSec: 0.55,
  warmupDistance: 120,
  // Flight physics: bird is constantly pulled down; flapping creates lift.
  // Hover point sits at flapEnergy ≈ 0.6, so casual flapping glides downward and
  // sustained vigorous flapping is required to actually gain altitude.
  gravityAccel: 11,      // m/s² downward
  flapLiftAccel: 18,     // m/s² upward at flapEnergy=1
  maxFallSpeed: 13,
  maxClimbSpeed: 9,
} as const;

type Kind = 'coin' | 'crash' | 'decoration';

interface Obstacle {
  group: THREE.Group;
  size: THREE.Vector3; // bbox extents
  kind: Kind;
  visualKind: 'coin' | 'rock' | 'pillar' | 'gate' | 'saw' | 'movingPillar' | 'tree';
  spin?: { axis: 'x' | 'y' | 'z'; speed: number };
  osc?: { amp: number; freq: number; phase: number; baseX: number };
}

export class FlyGame {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly audio: GameAudio;
  readonly particles: ParticleSystem;

  readonly player: THREE.Group;
  /** Logical position of the bird relative to the world (== negated worldGroup translation). */
  readonly worldPos = new THREE.Vector3();
  /** Group containing everything that moves (ground, obstacles). Translating this group is what
   *  gives the illusion of the bird moving — the bird and camera themselves never move. */
  private worldGroup!: THREE.Group;
  /** Dedicated scene and camera for the bird so it renders into a fixed centered sub-viewport,
   *  bypassing every variable in the world projection. The bird literally cannot be off-center. */
  private birdScene!: THREE.Scene;
  private birdCamera!: THREE.PerspectiveCamera;
  private playerVel = { y: 0, x: 0 };
  private obstacles: Obstacle[] = [];
  private scrollSinceSpawn = 0;
  private scrollSinceTree = 0;
  private stats: GameStats = {
    score: 0,
    coins: 0,
    distance: 0,
    alive: true,
    boostEnergy: 0,
    boosting: false,
    speed: WORLD.baseSpeed,
  };
  private clock = new THREE.Clock();
  private elapsed = 0;
  private boostUntil = 0;
  private trailTimer = 0;
  private smoothedInput: FlightInput = {
    roll: 0,
    pitch: 0,
    wingsOpen: false,
    flapEnergy: 0,
    detected: false,
  };
  private ground!: THREE.Mesh;
  private leftCliff!: THREE.Mesh;
  private rightCliff!: THREE.Mesh;
  private leftWingPivot!: THREE.Group;
  private rightWingPivot!: THREE.Group;
  private flapSoundTimer = 0;
  /** Separate renderer just for the bird canvas (CSS-positioned at screen center). */
  private birdRenderer!: THREE.WebGLRenderer;
  /** Particles in the bird scene (boost trail + crash explosion) so they appear at the bird. */
  private birdParticles!: ParticleSystem;

  constructor(canvas: HTMLCanvasElement, birdCanvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.setClearColor(0x6fb1e0);

    // Bird renderer: transparent background so the world canvas behind shows through.
    this.birdRenderer = new THREE.WebGLRenderer({ canvas: birdCanvas, antialias: true, alpha: true });
    this.birdRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.birdRenderer.setSize(birdCanvas.clientWidth, birdCanvas.clientHeight, false);
    this.birdRenderer.setClearColor(0x000000, 0); // fully transparent

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x6fb1e0, 60, 260);

    this.camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.1, 2000);
    // Camera is set once and never moves again. Bird at (0, 0, 0) sits exactly at lookAt → screen center.
    this.camera.position.set(0, 1.7, 6);
    this.camera.lookAt(0, 0, 0);

    // Static world: bird and camera never move. The world (ground, obstacles) translates
    // around them via worldGroup. The bird at world origin (0, 0, 0) projects exactly to
    // the camera's lookAt target — guaranteed screen center.
    this.worldGroup = new THREE.Group();
    this.scene.add(this.worldGroup);

    this.buildLights();
    this.buildCanyon();
    this.player = this.buildPlayer();
    this.player.position.set(0, 0, 0);

    // Dedicated scene + camera for the bird. Rendered into a centered sub-viewport on top of
    // the world — this is the only way to GUARANTEE the bird sits at screen center regardless
    // of canvas size, dpr, or any other environmental factor.
    this.birdScene = new THREE.Scene();
    this.birdCamera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    this.birdCamera.position.set(0, 0.4, 4);
    this.birdCamera.lookAt(0, 0, 0);
    this.birdScene.add(this.birdCamera);
    this.birdScene.add(this.player);
    const birdHemi = new THREE.HemisphereLight(0xfff6d0, 0x886644, 1.1);
    const birdSun = new THREE.DirectionalLight(0xffffff, 1.3);
    birdSun.position.set(3, 5, 4);
    this.birdScene.add(birdHemi);
    this.birdScene.add(birdSun);
    this.birdParticles = new ParticleSystem(this.birdScene);

    this.audio = new GameAudio();
    this.particles = new ParticleSystem(this.scene);

    window.addEventListener('resize', () => this.handleResize());
  }

  private buildLights() {
    const hemi = new THREE.HemisphereLight(0xfff6d0, 0x886644, 1.0);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(20, 40, 10);
    this.scene.add(sun);
  }

  private buildCanyon() {
    // Open-sky environment with rolling ground + two distant cliff walls for visual interest.
    // No frontal walls — the bird can fly anywhere.
    const groundGeo = new THREE.PlaneGeometry(800, 4000, 24, 200);
    displaceVertices(groundGeo, 3.5);
    this.ground = new THREE.Mesh(
      groundGeo,
      new THREE.MeshStandardMaterial({ color: 0x5d8f4a, roughness: 1, flatShading: true })
    );
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.position.set(0, -45, -1500);
    this.worldGroup.add(this.ground);

    // Side cliffs: tall rocky mesas running far to either side of the flight path. They
    // scroll past for parallax / sense of speed, but never block the bird (no collision).
    const cliffMat = new THREE.MeshStandardMaterial({ color: 0x8d6e4e, roughness: 0.95, flatShading: true });
    const cliffGeo = new THREE.BoxGeometry(10, 50, 4000, 1, 4, 200);
    displaceVertices(cliffGeo, 3);
    this.leftCliff = new THREE.Mesh(cliffGeo, cliffMat);
    this.leftCliff.position.set(-38, -20, -1500);
    this.worldGroup.add(this.leftCliff);
    this.rightCliff = new THREE.Mesh(cliffGeo.clone(), cliffMat);
    this.rightCliff.position.set(38, -20, -1500);
    this.worldGroup.add(this.rightCliff);
  }

  private buildPlayer(): THREE.Group {
    const group = new THREE.Group();
    // Forward is -Z. Up is +Y. The bird faces -Z (head/beak forward).
    // Brighter materials with a slight emissive so the bird is unmistakable in any lighting.
    // Penguin palette: ink-black back/wings, snowy belly, orange beak.
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x14161c, roughness: 0.5, emissive: 0x0a0a12, emissiveIntensity: 0.25 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0x1c1f28, roughness: 0.55, side: THREE.DoubleSide, emissive: 0x0a0a12, emissiveIntensity: 0.2 });
    const bellyMat = new THREE.MeshStandardMaterial({ color: 0xf6f6f2, roughness: 0.55, emissive: 0x3a3a36, emissiveIntensity: 0.18 });
    const beakMat = new THREE.MeshStandardMaterial({ color: 0xff9533, roughness: 0.5, emissive: 0xaa4400, emissiveIntensity: 0.55 });
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0x111111 });

    // Body — about 1.5x previous size so it can't be missed.
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.55, 18, 14), bodyMat);
    body.scale.set(1.0, 0.75, 1.6);
    group.add(body);

    // Belly.
    const belly = new THREE.Mesh(new THREE.SphereGeometry(0.5, 14, 12), bellyMat);
    belly.scale.set(0.92, 0.6, 1.5);
    belly.position.y = -0.13;
    group.add(belly);

    // Head.
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.38, 16, 12), bodyMat);
    head.position.set(0, 0.23, -0.6);
    group.add(head);

    // Beak.
    const beak = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.42, 8), beakMat);
    beak.rotation.x = -Math.PI / 2;
    beak.position.set(0, 0.17, -1.05);
    group.add(beak);

    // Eyes.
    for (const sx of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), eyeMat);
      eye.position.set(sx * 0.2, 0.27, -0.72);
      group.add(eye);
    }

    // Wing shape — bigger so the silhouette dominates the screen.
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0.3);
    wingShape.bezierCurveTo(0.75, 0.5, 1.5, 0.38, 2.1, 0.07);
    wingShape.bezierCurveTo(1.6, -0.07, 1.15, -0.24, 0.7, -0.42);
    wingShape.lineTo(0, -0.28);
    wingShape.lineTo(0, 0.3);
    const wingGeo = new THREE.ShapeGeometry(wingShape);

    // Right wing — pivot at shoulder, geometry extends in +X. Rotate -π/2 about X to lay flat.
    this.rightWingPivot = new THREE.Group();
    this.rightWingPivot.position.set(0.2, 0.05, -0.05);
    const rightWing = new THREE.Mesh(wingGeo, accentMat);
    rightWing.rotation.x = -Math.PI / 2;
    this.rightWingPivot.add(rightWing);
    group.add(this.rightWingPivot);

    // Left wing — mirror the mesh, keep pivot rotation identity. We invert the flap angle in update().
    this.leftWingPivot = new THREE.Group();
    this.leftWingPivot.position.set(-0.2, 0.05, -0.05);
    const leftWing = new THREE.Mesh(wingGeo, accentMat);
    leftWing.rotation.x = -Math.PI / 2;
    leftWing.scale.x = -1;
    this.leftWingPivot.add(leftWing);
    group.add(this.leftWingPivot);

    // Tail — fan shape at the back, laid flat.
    const tailShape = new THREE.Shape();
    tailShape.moveTo(0, 0);
    tailShape.lineTo(-0.32, 0.55);
    tailShape.lineTo(0, 0.45);
    tailShape.lineTo(0.32, 0.55);
    tailShape.closePath();
    const tailGeo = new THREE.ShapeGeometry(tailShape);
    const tail = new THREE.Mesh(tailGeo, accentMat);
    tail.rotation.x = -Math.PI / 2;
    tail.position.set(0, 0.03, 0.55);
    group.add(tail);

    group.scale.setScalar(1.0);

    return group;
  }

  start() {
    this.clock.start();
    void this.audio.resume();
    this.audio.startAmbient();
    // Pre-populate the canyon ahead, but leave a clear corridor right in front of the
    // player so they have time to orient themselves before dodging anything.
    const segments = Math.floor(WORLD.spawnAhead / WORLD.baseSpacing);
    const skipNear = Math.ceil(WORLD.warmupDistance / WORLD.baseSpacing);
    for (let i = skipNear + 1; i <= segments; i++) {
      this.spawnSegment(-i * WORLD.baseSpacing);
    }
    // Pre-populate trees along the entire visible ground for scenery from frame 1.
    const treeSegments = Math.floor(WORLD.spawnAhead / 12);
    for (let i = 1; i <= treeSegments; i++) {
      this.spawnTree(-i * 12);
    }
  }

  update(input: FlightInput) {
    if (!this.stats.alive) {
      // Keep particles animating after crash.
      const dtDead = Math.min(this.clock.getDelta(), 0.05);
      this.particles.update(dtDead);
      this.birdParticles.update(dtDead);
      this.renderer.render(this.scene, this.camera);
      this.birdRenderer.render(this.birdScene, this.birdCamera);
      return;
    }

    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.elapsed += dt;

    // Smooth pose input so jitter doesn't shake the player.
    // When wings aren't spread (or pose isn't detected), hold the bird in level glide
    // rather than forcing a dive — otherwise it sinks to the canyon floor and out of frame.
    const a = 0.18;
    const active = input.detected && input.wingsOpen;
    this.smoothedInput.roll = lerp(this.smoothedInput.roll, active ? input.roll : 0, a);
    this.smoothedInput.pitch = lerp(this.smoothedInput.pitch, active ? input.pitch : 0, a);
    this.smoothedInput.flapEnergy = lerp(this.smoothedInput.flapEnergy, input.flapEnergy, 0.2);
    this.smoothedInput.wingsOpen = input.wingsOpen;
    this.smoothedInput.detected = input.detected;

    // Boost: charge while flapping, auto-fire when full.
    if (active) {
      this.stats.boostEnergy = clamp01(
        this.stats.boostEnergy + dt * input.flapEnergy * WORLD.boostChargePerSec
      );
    }
    if (this.stats.boostEnergy >= 1 && !this.stats.boosting) {
      this.stats.boosting = true;
      this.boostUntil = this.elapsed + WORLD.boostDuration;
      this.stats.boostEnergy = 0;
      this.audio.playBoost();
    }
    if (this.stats.boosting && this.elapsed >= this.boostUntil) {
      this.stats.boosting = false;
    }
    // Wind audio mix: boost = high-speed whoosh, glide = airy whoosh when wings spread but
    // not actively flapping. Flapping itself uses discrete percussive samples below.
    const glideLevel = active ? Math.max(0, 1 - this.smoothedInput.flapEnergy * 2.2) : 0;
    const boostLevel = this.stats.boosting ? 1 : 0;
    this.audio.setWindIntensity(boostLevel, glideLevel);

    // "퍼덕" flap whoosh, paced to the flap rate the player is actually producing.
    if (active && this.smoothedInput.flapEnergy > 0.25) {
      this.flapSoundTimer -= dt;
      if (this.flapSoundTimer <= 0) {
        this.audio.playFlap();
        this.flapSoundTimer = lerp(0.55, 0.18, this.smoothedInput.flapEnergy);
      }
    } else {
      this.flapSoundTimer = 0;
    }

    // Speed: ramps with distance, multiplies during boost.
    const ramp = Math.min(1, this.stats.distance / 1500);
    let speed = WORLD.baseSpeed + (WORLD.maxSpeed - WORLD.baseSpeed) * ramp;
    if (this.stats.boosting) speed *= WORLD.boostSpeedMul;
    this.stats.speed = speed;

    // Lateral control still comes from arm-tilt (roll input).
    const targetVX = this.smoothedInput.roll * 14;
    this.playerVel.x = lerp(this.playerVel.x, targetVX, 0.12);

    // Vertical control = gravity vs flapping lift. Bird falls unless wings are
    // spread AND actively flapping. Flap fast → climb, flap slow → hover, no flap → fall.
    const gravityActive = active ? WORLD.gravityAccel : WORLD.gravityAccel * 0.6;
    const lift = active ? this.smoothedInput.flapEnergy * WORLD.flapLiftAccel : 0;
    this.playerVel.y += (-gravityActive + lift) * dt;
    this.playerVel.y = clamp(this.playerVel.y, -WORLD.maxFallSpeed, WORLD.maxClimbSpeed);

    // Static world: bird stays at world origin (0, 0, 0). The whole world translates in the
    // OPPOSITE direction of intended bird motion — that's what makes the bird appear locked
    // to the screen center.
    this.worldGroup.position.x -= this.playerVel.x * dt;
    this.worldGroup.position.y -= this.playerVel.y * dt;
    // Soft floor: bird can't sink into ground. worldPos.y == -worldGroup.position.y.
    if (this.worldGroup.position.y > 38) this.worldGroup.position.y = 38;
    this.worldPos.set(-this.worldGroup.position.x, -this.worldGroup.position.y, 0);

    this.player.rotation.z = -this.smoothedInput.roll * 0.7;
    // Visual pitch matches vertical velocity — beak up when climbing, down when falling.
    this.player.rotation.x = clamp(this.playerVel.y / 12, -0.5, 0.5);
    // Wing flap visual: both wings rise/fall in sync. Asymmetric pivot signs because
    // the left wing mesh is mirrored via scale.x = -1.
    const flapSpeed = this.stats.boosting ? 28 : 6 + this.smoothedInput.flapEnergy * 22;
    const flapAmp = 0.18 + this.smoothedInput.flapEnergy * 0.7;
    const baseDihedral = 0.12;
    const flap = Math.sin(this.elapsed * flapSpeed) * flapAmp;
    this.rightWingPivot.rotation.z = baseDihedral + flap;
    this.leftWingPivot.rotation.z = -(baseDihedral + flap);

    // Forward scrolling: translate worldGroup in +Z (everything moves toward camera).
    const dz = speed * dt;
    this.stats.distance += dz;
    this.worldGroup.position.z += dz;
    // Obstacle per-frame animation (spin/oscillation). World z scroll is handled by worldGroup.
    for (const o of this.obstacles) {
      if (o.spin) {
        const r = o.group.children[0] as THREE.Mesh;
        r.rotation[o.spin.axis] += o.spin.speed * dt;
      }
      if (o.osc) {
        o.group.position.x = o.osc.baseX + Math.sin(this.elapsed * o.osc.freq + o.osc.phase) * o.osc.amp;
      }
    }
    // Wrap the ground and side cliffs locally so they appear infinite.
    const groundWorldZ = this.worldGroup.position.z + this.ground.position.z;
    if (groundWorldZ > 500) this.ground.position.z -= 2000;
    const cliffWorldZ = this.worldGroup.position.z + this.leftCliff.position.z;
    if (cliffWorldZ > 500) {
      this.leftCliff.position.z -= 2000;
      this.rightCliff.position.z -= 2000;
    }

    // Adaptive spawn cadence.
    const difficulty = Math.min(1, this.stats.distance / WORLD.difficultyDistance);
    const spacing = lerp(WORLD.baseSpacing, WORLD.minSpacing, difficulty);
    this.scrollSinceSpawn += dz;
    while (this.scrollSinceSpawn >= spacing) {
      this.scrollSinceSpawn -= spacing;
      // Pass the desired LOCAL z so the obstacle's WORLD z lands at -spawnAhead.
      this.spawnSegment(-WORLD.spawnAhead - this.worldGroup.position.z);
    }
    // Tree decorations spawn on their own faster cadence — pure scenery, no collision.
    this.scrollSinceTree += dz;
    while (this.scrollSinceTree >= 12) {
      this.scrollSinceTree -= 12;
      this.spawnTree(-WORLD.spawnAhead - this.worldGroup.position.z);
    }

    // Collision + cull. Bird is at world origin; obstacles' world positions are
    // worldGroup.position + obstacle.position (worldGroup has no rotation).
    const playerBox = new THREE.Box3().setFromCenterAndSize(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(1.3, 0.5, 1.0)
    );
    const wg = this.worldGroup.position;
    const obstacleWorld = new THREE.Vector3();
    for (let i = this.obstacles.length - 1; i >= 0; i--) {
      const o = this.obstacles[i];
      obstacleWorld.copy(o.group.position).add(wg);
      if (obstacleWorld.z > WORLD.cullBehind) {
        this.worldGroup.remove(o.group);
        disposeGroup(o.group);
        this.obstacles.splice(i, 1);
        continue;
      }
      const box = new THREE.Box3().setFromCenterAndSize(obstacleWorld, o.size);
      if (o.kind === 'decoration') continue;
      if (!playerBox.intersectsBox(box)) continue;
      if (o.kind === 'coin') {
        this.stats.coins += 1;
        this.stats.score += 100;
        this.particles.burst(obstacleWorld.clone(), 0xffd633, 18, { speed: 6, life: 0.6, gravity: 6 });
        this.audio.playCoin();
        this.worldGroup.remove(o.group);
        disposeGroup(o.group);
        this.obstacles.splice(i, 1);
      } else {
        this.crash();
        break;
      }
    }

    // Boost trail particles drift behind the (stationary) bird in +Z.
    if (this.stats.boosting) {
      this.trailTimer += dt;
      while (this.trailTimer > 0.015) {
        this.trailTimer -= 0.015;
        // Trail particles in the BIRD scene so they appear at the bird's screen position
        // (centered via the bird canvas), not the world canvas's projection of (0, 0, 0).
        const back = new THREE.Vector3(
          (Math.random() - 0.5) * 1.6,
          (Math.random() - 0.5) * 0.4,
          0.8
        );
        this.birdParticles.trail(back, 0x66ddff, new THREE.Vector3(0, 0, 12 + Math.random() * 6), 0.4);
      }
    } else {
      this.trailTimer = 0;
    }

    this.particles.update(dt);
    this.birdParticles.update(dt);

    this.stats.score = Math.floor(this.stats.distance) + this.stats.coins * 100;

    // Camera locked every frame — defensive against any code path that might drift it.
    this.camera.position.set(0, 1.7, 6);
    this.camera.up.set(0, 1, 0);
    this.camera.rotation.set(-Math.atan2(1.7, 6), 0, 0);
    this.camera.updateMatrixWorld(true);
    const targetFov = this.stats.boosting ? 84 : 72;
    this.camera.fov = lerp(this.camera.fov, targetFov, 0.08);
    this.camera.updateProjectionMatrix();

    // Render the world (canyon, obstacles, particles) to the main fullscreen canvas.
    this.renderer.render(this.scene, this.camera);

    // Render the bird to its OWN canvas, which is CSS-positioned at the exact screen center
    // (top:50% left:50% transform:translate(-50%, -50%)). Browser CSS handles centering —
    // the bird is therefore guaranteed to be at screen center, no matter the dpr/size.
    this.birdRenderer.render(this.birdScene, this.birdCamera);
  }

  private spawnTree(z: number) {
    // Pick a side and place 1-3 trees scattered at varying x distances.
    const count = 1 + Math.floor(Math.random() * 3);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4226, roughness: 0.95 });
    const foliageMat = new THREE.MeshStandardMaterial({
      color: 0x3a7d2c,
      roughness: 0.85,
      flatShading: true,
    });
    for (let i = 0; i < count; i++) {
      const side = Math.random() < 0.5 ? -1 : 1;
      const x = side * (12 + Math.random() * 22); // ±12 to ±34 from flight path
      const treeHeight = 6 + Math.random() * 6;
      const trunkH = treeHeight * 0.3;
      const foliageH = treeHeight * 0.7;
      const trunk = new THREE.Mesh(
        new THREE.CylinderGeometry(0.4 + Math.random() * 0.2, 0.6 + Math.random() * 0.3, trunkH, 6),
        trunkMat
      );
      trunk.position.y = trunkH / 2;
      const foliage = new THREE.Mesh(
        new THREE.ConeGeometry(treeHeight * 0.3 + Math.random() * 0.4, foliageH, 6),
        foliageMat
      );
      foliage.position.y = trunkH + foliageH / 2;
      const group = new THREE.Group();
      group.add(trunk);
      group.add(foliage);
      // Place trees on the ground. Ground is at y=-45 in worldGroup; trees stand up from there.
      group.position.set(x, -45, z + (Math.random() - 0.5) * 8);
      group.rotation.y = Math.random() * Math.PI * 2;
      this.worldGroup.add(group);
      this.obstacles.push({
        group,
        size: new THREE.Vector3(0, 0, 0),
        kind: 'decoration',
        visualKind: 'tree',
      });
    }
  }

  private spawnSegment(z: number) {
    const d = this.stats.distance;
    const r = Math.random();
    let kind: 'coins' | 'rock' | 'pillar' | 'gate' | 'saw' | 'movingPillar';
    if (d < 250) {
      kind = r < 0.85 ? 'coins' : 'rock';
    } else if (d < 600) {
      kind = r < 0.55 ? 'coins' : r < 0.8 ? 'rock' : r < 0.95 ? 'pillar' : 'gate';
    } else if (d < 1200) {
      kind = r < 0.4 ? 'coins' : r < 0.6 ? 'rock' : r < 0.75 ? 'pillar' : r < 0.88 ? 'gate' : r < 0.95 ? 'saw' : 'movingPillar';
    } else {
      kind = r < 0.3 ? 'coins' : r < 0.45 ? 'rock' : r < 0.6 ? 'movingPillar' : r < 0.78 ? 'gate' : 'saw';
    }
    switch (kind) {
      case 'coins': return this.spawnCoinRow(z);
      case 'rock': return this.spawnRock(z);
      case 'pillar': return this.spawnPillar(z);
      case 'gate': return this.spawnGate(z);
      case 'saw': return this.spawnSaw(z);
      case 'movingPillar': return this.spawnMovingPillar(z);
    }
  }

  private spawnCoinRow(z: number) {
    const baseX = (Math.random() - 0.5) * (WORLD.canyonHalfWidth * 1.4);
    const baseY = (Math.random() - 0.5) * (WORLD.canyonHeight * 0.6);
    const geo = new THREE.TorusGeometry(0.45, 0.14, 8, 16);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffd633,
      emissive: 0xaa7700,
      emissiveIntensity: 0.6,
      metalness: 0.7,
      roughness: 0.3,
    });
    for (let i = 0; i < 5; i++) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.x = Math.PI / 2;
      const group = new THREE.Group();
      group.add(mesh);
      group.position.set(baseX, baseY, z - i * 4);
      this.worldGroup.add(group);
      this.obstacles.push({
        group,
        size: new THREE.Vector3(1.2, 1.2, 0.5),
        kind: 'coin',
        visualKind: 'coin',
        spin: { axis: 'z', speed: 3 },
      });
    }
  }

  private spawnPillar(z: number) {
    const x = (Math.random() - 0.5) * (WORLD.canyonHalfWidth * 1.5);
    const mat = new THREE.MeshStandardMaterial({ color: 0x6b4f33, roughness: 0.9, flatShading: true });
    const geo = new THREE.CylinderGeometry(1.6, 2.2, WORLD.canyonHeight, 7);
    displaceVertices(geo, 0.6);
    const mesh = new THREE.Mesh(geo, mat);
    const group = new THREE.Group();
    group.add(mesh);
    group.position.set(x, 0, z);
    this.worldGroup.add(group);
    this.obstacles.push({
      group,
      size: new THREE.Vector3(2.6, WORLD.canyonHeight, 2.6),
      kind: 'crash',
      visualKind: 'pillar',
    });
  }

  private spawnMovingPillar(z: number) {
    const baseX = (Math.random() - 0.5) * (WORLD.canyonHalfWidth * 0.5);
    const mat = new THREE.MeshStandardMaterial({ color: 0x8a5a36, roughness: 0.85, flatShading: true });
    const geo = new THREE.CylinderGeometry(1.3, 1.3, WORLD.canyonHeight, 9);
    const mesh = new THREE.Mesh(geo, mat);
    const group = new THREE.Group();
    group.add(mesh);
    group.position.set(baseX, 0, z);
    this.worldGroup.add(group);
    this.obstacles.push({
      group,
      size: new THREE.Vector3(2.2, WORLD.canyonHeight, 2.2),
      kind: 'crash',
      visualKind: 'movingPillar',
      osc: {
        amp: 3 + Math.random() * 2.5,
        freq: 0.7 + Math.random() * 0.7,
        phase: Math.random() * Math.PI * 2,
        baseX,
      },
    });
  }

  private spawnRock(z: number) {
    const x = (Math.random() - 0.5) * (WORLD.canyonHalfWidth * 1.6);
    const y = (Math.random() - 0.5) * (WORLD.canyonHeight * 0.7);
    const size = 1.8 + Math.random() * 2.5;
    const mat = new THREE.MeshStandardMaterial({ color: 0x4a3a26, roughness: 1, flatShading: true });
    const geo = new THREE.IcosahedronGeometry(size, 0);
    displaceVertices(geo, 0.5);
    const mesh = new THREE.Mesh(geo, mat);
    const group = new THREE.Group();
    group.add(mesh);
    group.position.set(x, y, z);
    this.worldGroup.add(group);
    this.obstacles.push({
      group,
      size: new THREE.Vector3(size * 1.35, size * 1.35, size * 1.35),
      kind: 'crash',
      visualKind: 'rock',
    });
  }

  private spawnSaw(z: number) {
    const x = (Math.random() - 0.5) * (WORLD.canyonHalfWidth * 1.2);
    const y = (Math.random() - 0.5) * (WORLD.canyonHeight * 0.55);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xb8c2cc,
      metalness: 0.9,
      roughness: 0.25,
      emissive: 0x222222,
    });
    const teeth = new THREE.TorusGeometry(1.7, 0.22, 8, 24);
    const mesh = new THREE.Mesh(teeth, mat);
    const group = new THREE.Group();
    group.add(mesh);
    group.position.set(x, y, z);
    this.worldGroup.add(group);
    this.obstacles.push({
      group,
      size: new THREE.Vector3(3.4, 3.4, 0.7),
      kind: 'crash',
      visualKind: 'saw',
      spin: { axis: 'z', speed: 14 },
      osc: Math.random() < 0.5 ? undefined : {
        amp: 2.5 + Math.random() * 2,
        freq: 0.9 + Math.random() * 0.6,
        phase: Math.random() * Math.PI * 2,
        baseX: x,
      },
    });
  }

  private spawnGate(z: number) {
    const holeX = (Math.random() - 0.5) * (WORLD.canyonHalfWidth * 1.0);
    const holeY = (Math.random() - 0.5) * (WORLD.canyonHeight * 0.5);
    const mat = new THREE.MeshStandardMaterial({ color: 0x55432b, roughness: 0.95 });
    const fullW = WORLD.canyonHalfWidth * 2;
    const fullH = WORLD.canyonHeight;
    const holeHalfW = 5;
    const holeHalfH = 4;

    const slabs: Array<[number, number, number, number]> = [
      [fullW, fullH / 2 - holeHalfH - holeY, 0, (fullH / 2 + holeY + holeHalfH) / 2],
      [fullW, fullH / 2 - holeHalfH + holeY, 0, (-fullH / 2 + holeY - holeHalfH) / 2],
      [fullW / 2 - holeHalfW + holeX, 2 * holeHalfH, (-fullW / 2 + holeX - holeHalfW) / 2, holeY],
      [fullW / 2 - holeHalfW - holeX, 2 * holeHalfH, (fullW / 2 + holeX + holeHalfW) / 2, holeY],
    ];

    for (const [w, h, cx, cy] of slabs) {
      if (w <= 0.1 || h <= 0.1) continue;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.8), mat);
      const group = new THREE.Group();
      group.add(mesh);
      group.position.set(cx, cy, z);
      this.worldGroup.add(group);
      this.obstacles.push({
        group,
        size: new THREE.Vector3(w, h, 0.8),
        kind: 'crash',
        visualKind: 'gate',
      });
    }
  }

  private crash() {
    if (!this.stats.alive) return;
    this.stats.alive = false;
    this.stats.boosting = false;
    // Crash explosion lives in the bird scene so it bursts where the bird is on screen.
    const birdPos = new THREE.Vector3(0, 0, 0);
    this.birdParticles.burst(birdPos.clone(), 0xff7733, 80, {
      speed: 6,
      life: 1.2,
      gravity: 6,
      spread: 1.4,
    });
    this.birdParticles.burst(birdPos.clone(), 0xffee55, 50, {
      speed: 4,
      life: 0.9,
      gravity: 4,
    });
    this.audio.playCrash();
    this.player.visible = false;
  }

  getStats(): GameStats {
    return this.stats;
  }

  reset() {
    for (const o of this.obstacles) {
      this.worldGroup.remove(o.group);
      disposeGroup(o.group);
    }
    this.obstacles = [];
    this.particles.clear();
    this.birdParticles.clear();
    this.stats = {
      score: 0,
      coins: 0,
      distance: 0,
      alive: true,
      boostEnergy: 0,
      boosting: false,
      speed: WORLD.baseSpeed,
    };
    this.worldPos.set(0, 0, 0);
    this.worldGroup.position.set(0, 0, 0);
    // Bird stays at the scene origin — that's how it stays at the screen center.
    this.player.position.set(0, 0, 0);
    this.player.rotation.set(0, 0, 0);
    this.player.visible = true;
    this.playerVel = { x: 0, y: 0 };
    this.scrollSinceSpawn = 0;
    this.scrollSinceTree = 0;
    this.elapsed = 0;
    this.boostUntil = 0;
    this.smoothedInput = { roll: 0, pitch: 0, wingsOpen: false, flapEnergy: 0, detected: false };
  }

  private handleResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}
function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}
function clamp01(v: number) {
  return clamp(v, 0, 1);
}

function displaceVertices(geo: THREE.BufferGeometry, amount: number) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const noise = (Math.sin(x * 0.4 + i) + Math.cos(y * 0.5 + z * 0.3)) * 0.5;
    pos.setXYZ(i, x + noise * amount * 0.4, y + noise * amount * 0.2, z + noise * amount * 0.3);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
}

function disposeGroup(g: THREE.Group) {
  g.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      const m = obj.material;
      if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
      else m.dispose();
    }
  });
}
