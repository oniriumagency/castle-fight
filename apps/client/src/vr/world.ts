import * as THREE from 'three';
import { artUrl } from '../ui/assets';
import { loadImage, loadTexture, seeded, textureOf } from './art';

/**
 * The valley around the player: the painted sky as a dome, the painted
 * mountains as a ring, real ground with the painted trees, rocks and farms
 * standing on it, and the round watchtower the player looks out from.
 */

/** The field lies this far below the player's floor: they stand on a watchtower. */
export const GROUND_Y = -1.15;
const RING = 46;
const HAZE = 0x9b7a5c;

export function groundHeight(x: number, z: number): number {
  const d = Math.hypot(x, z + 4);
  const hills = Math.sin(x * 0.21 + 1.3) * Math.cos(z * 0.17) * 1.1 + Math.sin(x * 0.09 - z * 0.13) * 1.5;
  const far = THREE.MathUtils.smoothstep(d, 10, 30);
  const near = Math.sin(x * 1.1) * Math.cos(z * 0.9 + 0.7) * 0.05 * THREE.MathUtils.smoothstep(d, 5.5, 9);
  return near + Math.max(0, hills + 0.7) * far;
}

function sky(texture: THREE.Texture): THREE.Mesh {
  texture.wrapS = THREE.RepeatWrapping;
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { map: { value: texture }, drift: { value: 0 }, zenith: { value: new THREE.Color('#1c2036') } },
    vertexShader: `varying vec3 dir;
      void main() { dir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    // The panorama goes round twice; over it the sky darkens to the zenith.
    fragmentShader: `uniform sampler2D map; uniform float drift; uniform vec3 zenith; varying vec3 dir;
      void main() {
        vec3 d = normalize(dir);
        float turn = atan(d.x, -d.z) / 3.14159265;
        float up = asin(clamp(d.y, -1.0, 1.0)) / 0.82;
        vec2 at = vec2(turn + drift, clamp(up + 0.04, 0.004, 0.996));
        // The seam of atan would pick the smallest mip level: choose it by hand.
        vec3 c = textureLod(map, at, 0.0).rgb;
        gl_FragColor = vec4(mix(c, zenith, smoothstep(0.62, 1.0, up)), 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(80, 32, 20), mat);
  dome.renderOrder = -3;
  dome.frustumCulled = false;
  return dome;
}

/** The painting's mountains and forests, without the meadow, four times round (every other one mirrored). */
function mountains(terrain: HTMLImageElement): THREE.Mesh {
  const keep = 0.68;
  const c = document.createElement('canvas');
  c.width = 2048;
  c.height = Math.round((2048 * terrain.height * keep) / terrain.width);
  const g = c.getContext('2d')!;
  g.drawImage(terrain, 0, 0, terrain.width, terrain.height * keep, 0, 0, c.width, c.height);
  // Fades out at the foot, into the real ground.
  g.globalCompositeOperation = 'destination-out';
  const fade = g.createLinearGradient(0, c.height * 0.84, 0, c.height);
  fade.addColorStop(0, 'rgba(0,0,0,0)');
  fade.addColorStop(1, 'rgba(0,0,0,1)');
  g.fillStyle = fade;
  g.fillRect(0, c.height * 0.84, c.width, c.height);
  const tex = textureOf(c);
  tex.wrapS = THREE.MirroredRepeatWrapping;
  tex.repeat.x = 4;
  tex.offset.x = 0.5;
  const height = (((Math.PI * 2 * RING) / 4) * c.height) / c.width;
  const geo = new THREE.CylinderGeometry(RING, RING, height, 64, 1, true);
  geo.translate(0, height / 2, 0);
  const ring = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, side: THREE.BackSide, transparent: true, depthWrite: false, fog: false }));
  ring.position.y = -height * 0.2;
  ring.renderOrder = -1;
  return ring;
}

/** Seamless grass: blades and patches in the painting's own greens, drawn once. */
function grassTexture(): THREE.Texture {
  const size = 1024;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const rnd = seeded(7);
  g.fillStyle = '#4b4c24';
  g.fillRect(0, 0, size, size);
  const wrapped = (x: number, y: number, r: number, draw: (x: number, y: number) => void): void => {
    for (const dx of [-size, 0, size]) {
      for (const dy of [-size, 0, size]) {
        if (x + dx > -r && x + dx < size + r && y + dy > -r && y + dy < size + r) draw(x + dx, y + dy);
      }
    }
  };
  const patches = ['#5d5a2a', '#3b4220', '#6a5f30', '#454b22', '#343a1c'];
  for (let i = 0; i < 150; i++) {
    const r = 30 + rnd() * 110;
    const color = patches[Math.floor(rnd() * patches.length)]!;
    wrapped(rnd() * size, rnd() * size, r, (x, y) => {
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, `${color}88`);
      grad.addColorStop(1, `${color}00`);
      g.fillStyle = grad;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    });
  }
  const blades = ['#7a7236', '#5f6229', '#2e3318', '#8a7a3c', '#434a20', '#393f1c'];
  g.lineCap = 'round';
  for (let i = 0; i < 9000; i++) {
    const len = 5 + rnd() * 13;
    const lean = (rnd() - 0.5) * 9;
    g.strokeStyle = blades[Math.floor(rnd() * blades.length)]!;
    g.globalAlpha = 0.25 + rnd() * 0.45;
    g.lineWidth = 1 + rnd() * 1.6;
    wrapped(rnd() * size, rnd() * size, 20, (x, y) => {
      g.beginPath();
      g.moveTo(x, y);
      g.quadraticCurveTo(x + lean * 0.3, y - len * 0.6, x + lean, y - len);
      g.stroke();
    });
  }
  const tex = textureOf(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

function ground(): THREE.Mesh {
  const rings = 44;
  const spokes = 72;
  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const index: number[] = [];
  const grass = new THREE.Color(1, 1, 1);
  const dirt = new THREE.Color(1.75, 1.32, 0.98);
  const color = new THREE.Color();
  for (let i = 0; i <= rings; i++) {
    const r = 62 * Math.pow(i / rings, 1.7);
    for (let j = 0; j <= spokes; j++) {
      const a = (j / spokes) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      pos.push(x, groundHeight(x, z), z);
      uv.push(x / 4, z / 4);
      // A worn road runs between the two castles.
      const road = Math.exp(-(((z + 5.6 - Math.sin(x * 0.5) * 0.4) / 0.8) ** 2)) * THREE.MathUtils.smoothstep(16 - Math.abs(x), 0, 8);
      color.copy(grass).lerp(dirt, road * 0.85);
      const light = 1.06 + groundHeight(x, z) * 0.1;
      col.push(color.r * light, color.g * light, color.b * light);
    }
  }
  const stride = spokes + 1;
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < spokes; j++) {
      const a = i * stride + j;
      index.push(a, a + 1, a + stride, a + 1, a + stride + 1, a + stride);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(index);
  return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: grassTexture(), vertexColors: true, side: THREE.DoubleSide }));
}

type Frame = [number, number, number, number];
interface Spot {
  x: number;
  z: number;
  height: number;
  frame: number;
}

/** Many painted props of one sheet as a single mesh, each turned towards the player. */
function props(sheet: THREE.Texture, frames: Frame[], spots: Spot[]): THREE.Mesh {
  const { width, height } = sheet.image as HTMLImageElement;
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  for (const s of spots) {
    const [fx, fy, fw, fh] = frames[s.frame % frames.length]!;
    const half = (s.height * fw) / fh / 2;
    const d = Math.hypot(s.x, s.z) || 1;
    const rx = -s.z / d;
    const rz = s.x / d;
    const y = groundHeight(s.x, s.z) - s.height * 0.04;
    const n = pos.length / 3;
    pos.push(s.x - rx * half, y + s.height, s.z - rz * half, s.x + rx * half, y + s.height, s.z + rz * half);
    pos.push(s.x - rx * half, y, s.z - rz * half, s.x + rx * half, y, s.z + rz * half);
    const u0 = fx / width;
    const u1 = (fx + fw) / width;
    const v0 = 1 - fy / height;
    const v1 = 1 - (fy + fh) / height;
    uv.push(u0, v0, u1, v0, u0, v1, u1, v1);
    index.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(index);
  return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: sheet, alphaTest: 0.45, side: THREE.DoubleSide }));
}

function scatter(rnd: () => number, count: number, near: number, far: number, size: [number, number], frames: number[]): Spot[] {
  const spots: Spot[] = [];
  for (let tries = 0; spots.length < count && tries < count * 20; tries++) {
    const a = rnd() * Math.PI * 2;
    const r = near + Math.sqrt(rnd()) * (far - near);
    const x = Math.sin(a) * r;
    const z = -Math.cos(a) * r;
    // Clear of the castles and of the space between them and the player.
    if (Math.abs(x) < 6.4 && z < -1.5 && z > -9.5 && size[1] > 0.6) continue;
    if (Math.hypot(Math.abs(x) - 3.05, z + 5.7) < 2.6) continue;
    spots.push({ x, z, height: size[0] + rnd() * (size[1] - size[0]), frame: frames[Math.floor(rnd() * frames.length)]! });
  }
  return spots;
}

/** A painted wall without its ragged, see-through sides: repeated, they would leave a slit at every joint. */
async function masonry(path: string): Promise<THREE.Texture> {
  const image = await loadImage(path);
  const edge = 14;
  const c = document.createElement('canvas');
  c.width = image.width - edge * 2;
  c.height = image.height;
  c.getContext('2d')!.drawImage(image, -edge, 0);
  return textureOf(c);
}

/** The watchtower under the player's feet, with a low parapet. */
async function watchtower(): Promise<THREE.Group> {
  const [crown, shaft] = await Promise.all([masonry('castles/arquitecta/wall-crown.webp'), masonry('castles/arquitecta/wall-shaft.webp')]);
  const group = new THREE.Group();
  crown.wrapS = shaft.wrapS = shaft.wrapT = THREE.MirroredRepeatWrapping;
  crown.repeat.x = 6;
  const radius = 1.25;
  const height = 0.62;
  const mat = new THREE.MeshBasicMaterial({ map: crown, alphaTest: 0.5, side: THREE.DoubleSide, color: 0xd8cfc4 });
  for (const r of [radius, radius + 0.16]) {
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(r, r, height, 40, 1, true), mat);
    wall.position.y = 0.42 - height / 2;
    group.add(wall);
  }
  const rim = new THREE.Mesh(new THREE.RingGeometry(radius, radius + 0.16, 40), new THREE.MeshBasicMaterial({ color: 0x9a7d55 }));
  rim.rotation.x = -Math.PI / 2;
  rim.position.y = 0.24;
  const body = shaft.clone();
  body.repeat.set(6, 1.4);
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(radius + 0.16, radius + 0.2, 2.4, 40, 1, true), new THREE.MeshBasicMaterial({ map: body, color: 0xb8aa98 }));
  trunk.position.y = -1.38;
  const paving = shaft.clone();
  paving.repeat.set(2, 2);
  // In rings, not one fan of long triangles from under the player: those lose their texture when cut by the view.
  const floor = new THREE.Mesh(new THREE.RingGeometry(0.001, radius, 40, 6), new THREE.MeshBasicMaterial({ map: paving, color: 0x9d9184 }));
  floor.rotation.x = -Math.PI / 2;
  group.add(rim, trunk, floor);
  return group;
}

export interface World {
  /** Everything on the field. Its origin is the ground under the player; the castles go in here. */
  field: THREE.Group;
  update(time: number): void;
}

export async function buildWorld(scene: THREE.Scene): Promise<World> {
  scene.background = new THREE.Color(HAZE);
  scene.fog = new THREE.Fog(HAZE, 16, 95);
  const [skyTex, terrain, manifest, tower] = await Promise.all([
    loadTexture('scenery/sky.webp'),
    loadImage('scenery/terrain.webp'),
    fetch(artUrl('castles/manifest.json')).then((r) => r.json() as Promise<{ _escenario: { props: Record<string, { frames: Frame[] }> } }>),
    watchtower(),
  ]);
  const dome = sky(skyTex);
  const field = new THREE.Group();
  field.position.y = GROUND_Y;
  field.add(ground());

  const rnd = seeded(41);
  const sheets: [string, Spot[]][] = [
    ['trees', [...scatter(rnd, 90, 13, 36, [2.6, 5.2], [0, 1, 1, 1, 2]), { x: -7.6, z: -8.5, height: 3.4, frame: 0 }, { x: 7.8, z: -9.2, height: 3.6, frame: 2 }, { x: 0.9, z: -13, height: 3.2, frame: 1 }]],
    ['rocks', scatter(rnd, 26, 4, 22, [0.25, 0.55], [0, 1, 2, 3])],
    ['grass', scatter(rnd, 150, 2.6, 16, [0.22, 0.5], [0, 1, 2, 3])],
    ['farm', [{ x: -11, z: -12.5, height: 1.9, frame: 0 }, { x: 10.5, z: -14, height: 2.2, frame: 1 }, { x: 8.6, z: -12.2, height: 1.1, frame: 2 }, { x: -8.9, z: -11.4, height: 1.1, frame: 3 }]],
  ];
  const textures = await Promise.all(sheets.map(([name]) => loadTexture(`castles/_escenario/${name}.webp`)));
  sheets.forEach(([name, spots], i) => field.add(props(textures[i]!, manifest._escenario.props[name]!.frames, spots)));

  const ring = mountains(terrain);
  ring.position.y += GROUND_Y;
  scene.add(dome, ring, field, tower);
  const drift = (dome.material as THREE.ShaderMaterial).uniforms.drift!;
  return {
    field,
    update(time) {
      drift.value = time * 0.0006;
    },
  };
}
