import * as THREE from 'three';
import { textureOf } from './art';

/** Things that move by themselves: tweens, sparks, rubble and shots. One update per frame. */

const MAX_SPARKS = 420;
const MAX_RUBBLE = 48;

interface Tween {
  from: number;
  length: number;
  step(k: number): void;
  done(): void;
}

export const easeOut = (k: number): number => 1 - (1 - k) ** 3;
export const easeInOut = (k: number): number => k * k * (3 - 2 * k);

function glowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.65)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return textureOf(c);
}

export type Shot = 'stone' | 'arrows' | 'magic';

export class Effects {
  private readonly tweens = new Set<Tween>();
  private time = 0;
  private readonly glow = glowTexture();

  private readonly sparks: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly sPos = new Float32Array(MAX_SPARKS * 3);
  private readonly sCol = new Float32Array(MAX_SPARKS * 4);
  private readonly sSize = new Float32Array(MAX_SPARKS);
  private readonly sVel = new Float32Array(MAX_SPARKS * 3);
  private readonly sLife = new Float32Array(MAX_SPARKS);
  private readonly sSpan = new Float32Array(MAX_SPARKS).fill(1);
  private readonly sPull = new Float32Array(MAX_SPARKS);
  private nextSpark = 0;

  private readonly rubble: THREE.InstancedMesh;
  private readonly chunks: { pos: THREE.Vector3; vel: THREE.Vector3; spin: THREE.Vector3; rot: THREE.Euler; size: number; life: number }[] = [];
  private nextChunk = 0;

  constructor(private readonly field: THREE.Group) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.sPos, 3));
    geo.setAttribute('tint', new THREE.BufferAttribute(this.sCol, 4));
    geo.setAttribute('size', new THREE.BufferAttribute(this.sSize, 1));
    this.sparks = new THREE.Points(
      geo,
      new THREE.ShaderMaterial({
        uniforms: { map: { value: this.glow }, view: { value: 1000 } },
        vertexShader: `attribute vec4 tint; attribute float size; uniform float view; varying vec4 color;
          void main() {
            color = tint;
            vec4 at = modelViewMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * at;
            gl_PointSize = size * length(modelMatrix[0].xyz) * projectionMatrix[1][1] * view * 0.5 / max(0.05, -at.z);
          }`,
        fragmentShader: `uniform sampler2D map; varying vec4 color;
          void main() { gl_FragColor = vec4(color.rgb, color.a * texture2D(map, gl_PointCoord).a); }`,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.sparks.frustumCulled = false;
    this.sparks.renderOrder = 4;

    this.rubble = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(0.5, 0), new THREE.MeshBasicMaterial(), MAX_RUBBLE);
    this.rubble.frustumCulled = false;
    const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < MAX_RUBBLE; i++) {
      this.rubble.setMatrixAt(i, hidden);
      this.rubble.setColorAt(i, new THREE.Color(1, 1, 1));
      this.chunks.push({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), spin: new THREE.Vector3(), rot: new THREE.Euler(), size: 0, life: 0 });
    }
    field.add(this.sparks, this.rubble);
  }

  /** Runs `step` from 0 to 1 over `ms`. */
  tween(ms: number, step: (k: number) => void): Promise<void> {
    return new Promise((done) => {
      step(0);
      this.tweens.add({ from: this.time, length: ms / 1000, step, done });
    });
  }

  wait(ms: number): Promise<void> {
    return this.tween(ms, () => undefined);
  }

  private spark(x: number, y: number, z: number, vx: number, vy: number, vz: number, color: THREE.Color, size: number, life: number, pull: number): void {
    const i = this.nextSpark;
    this.nextSpark = (i + 1) % MAX_SPARKS;
    this.sPos.set([x, y, z], i * 3);
    this.sVel.set([vx, vy, vz], i * 3);
    this.sCol.set([color.r, color.g, color.b, 1], i * 4);
    this.sSize[i] = size;
    this.sLife[i] = this.sSpan[i] = life;
    this.sPull[i] = pull;
  }

  burst(at: THREE.Vector3, color: string, count = 40, speed = 2.2): void {
    const tint = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const up = Math.random() * 1.4 - 0.3;
      const v = speed * (0.35 + Math.random() * 0.65);
      this.spark(at.x, at.y, at.z, Math.cos(a) * v, up * v, Math.sin(a) * v, tint, 0.1 + Math.random() * 0.14, 0.5 + Math.random() * 0.6, 2.6);
    }
  }

  /** Lights rising around a castle. */
  rise(at: THREE.Vector3, color: string, height: number, count = 46, radius = 1.5): void {
    const tint = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      this.spark(at.x + Math.cos(a) * radius, at.y + Math.random() * height * 0.5, at.z + Math.sin(a) * radius, 0, 0.7 + Math.random() * 1.3, 0, tint, 0.07 + Math.random() * 0.12, 0.8 + Math.random() * 0.9, 0);
    }
  }

  /** A single flame or snowflake near a castle, for effects that last. */
  drift(at: THREE.Vector3, color: string, up: number): void {
    const a = Math.random() * Math.PI * 2;
    const r = 0.6 + Math.random() * 1;
    this.spark(at.x + Math.cos(a) * r, at.y + (up > 0 ? 0.3 : 2.6) + Math.random() * 1.2, at.z + Math.sin(a) * r, (Math.random() - 0.5) * 0.3, up, (Math.random() - 0.5) * 0.3, new THREE.Color(color), 0.12 + Math.random() * 0.2, 1.1, 0);
  }

  crumble(at: THREE.Vector3, color: string, count: number): void {
    const tint = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      const n = this.nextChunk;
      this.nextChunk = (n + 1) % MAX_RUBBLE;
      const c = this.chunks[n]!;
      c.pos.copy(at).add(new THREE.Vector3((Math.random() - 0.5) * 0.7, (Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.7));
      c.vel.set((Math.random() - 0.5) * 3, 0.8 + Math.random() * 2.4, (Math.random() - 0.3) * 3);
      c.spin.set(Math.random() * 8 - 4, Math.random() * 8 - 4, Math.random() * 8 - 4);
      c.size = 0.06 + Math.random() * 0.13;
      c.life = 2.2;
      this.rubble.setColorAt(n, tint.clone().multiplyScalar(0.75 + Math.random() * 0.4));
    }
    this.rubble.instanceColor!.needsUpdate = true;
  }

  private shotMesh(kind: Shot, color: string, big: boolean): THREE.Object3D {
    if (kind === 'stone') return new THREE.Mesh(new THREE.IcosahedronGeometry(big ? 0.27 : 0.18, 0), new THREE.MeshBasicMaterial({ color: 0x6d6152 }));
    if (kind === 'arrows') {
      const group = new THREE.Group();
      const geo = new THREE.CylinderGeometry(0.014, 0.014, 0.6, 5);
      geo.rotateX(Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({ color: 0x3a2a1a });
      for (let i = 0; i < (big ? 9 : 5); i++) {
        const arrow = new THREE.Mesh(geo, mat);
        arrow.position.set((Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.4, (Math.random() - 0.5) * 0.9);
        group.add(arrow);
      }
      return group;
    }
    const orb = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color, blending: THREE.AdditiveBlending, depthWrite: false }));
    orb.scale.setScalar(big ? 1.3 : 0.85);
    return orb;
  }

  /** A shot in an arc from one castle to the other, both points in the field. */
  async shoot(kind: Shot, from: THREE.Vector3, to: THREE.Vector3, color: string, big: boolean): Promise<void> {
    const shot = this.shotMesh(kind, color, big);
    this.field.add(shot);
    const tint = new THREE.Color(kind === 'magic' ? color : '#c9a66b');
    const lift = 1.5 + from.distanceTo(to) * 0.16;
    const point = (k: number, out: THREE.Vector3): THREE.Vector3 => {
      out.lerpVectors(from, to, k);
      out.y += Math.sin(k * Math.PI) * lift;
      return out;
    };
    const next = new THREE.Vector3();
    await this.tween(kind === 'arrows' ? 780 : 980, (k) => {
      point(k, shot.position);
      if (kind === 'arrows') shot.lookAt(this.field.localToWorld(point(Math.min(1, k + 0.02), next)));
      else shot.rotation.x += 0.12;
      if (kind !== 'arrows') this.spark(shot.position.x, shot.position.y, shot.position.z, 0, 0.1, 0, tint, kind === 'magic' ? 0.4 : 0.16, 0.45, 0);
    });
    shot.removeFromParent();
    shot.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        (o.geometry as THREE.BufferGeometry).dispose();
        (o.material as THREE.Material).dispose();
      } else if (o instanceof THREE.Sprite) o.material.dispose();
    });
  }

  /** `viewHeight`: height in pixels of the view being drawn, to size the sparks. */
  update(dt: number, viewHeight: number): void {
    this.time += dt;
    for (const tw of [...this.tweens]) {
      const k = tw.length <= 0 ? 1 : Math.min(1, (this.time - tw.from) / tw.length);
      tw.step(k);
      if (k >= 1) {
        this.tweens.delete(tw);
        tw.done();
      }
    }
    this.sparks.material.uniforms.view!.value = viewHeight;
    for (let i = 0; i < MAX_SPARKS; i++) {
      if (this.sLife[i]! <= 0) continue;
      this.sLife[i] = this.sLife[i]! - dt;
      this.sVel[i * 3 + 1] = this.sVel[i * 3 + 1]! - this.sPull[i]! * dt;
      for (let a = 0; a < 3; a++) this.sPos[i * 3 + a] = this.sPos[i * 3 + a]! + this.sVel[i * 3 + a]! * dt;
      const left = Math.max(0, this.sLife[i]! / this.sSpan[i]!);
      this.sCol[i * 4 + 3] = left;
      if (left === 0) this.sSize[i] = 0;
    }
    for (const name of ['position', 'tint', 'size']) this.sparks.geometry.attributes[name]!.needsUpdate = true;

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    let moved = false;
    this.chunks.forEach((c, i) => {
      if (c.life <= 0) return;
      moved = true;
      c.life -= dt;
      c.vel.y -= 7 * dt;
      c.pos.addScaledVector(c.vel, dt);
      if (c.pos.y < c.size * 0.4) {
        c.pos.y = c.size * 0.4;
        c.vel.multiplyScalar(0.4);
        c.vel.y = Math.abs(c.vel.y);
        c.spin.multiplyScalar(0.5);
      }
      c.rot.set(c.rot.x + c.spin.x * dt, c.rot.y + c.spin.y * dt, c.rot.z + c.spin.z * dt);
      s.setScalar(c.life <= 0 ? 0 : c.size * Math.min(1, c.life * 2.5));
      this.rubble.setMatrixAt(i, m.compose(c.pos, q.setFromEuler(c.rot), s));
    });
    if (moved) this.rubble.instanceMatrix.needsUpdate = true;
  }
}
