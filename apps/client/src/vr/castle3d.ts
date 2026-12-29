import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { HeroId } from '@cardcraft-castles/engine';
import { artUrl } from '../ui/assets';
import { loadImage, pixelsOf, textureOf } from './art';

/**
 * A hero's castle in volume, made from the same paintings as the flat game.
 *
 * Each tower is turned on a lathe: the painted outline gives the radius at
 * every height and the painting is wrapped around it (mirrored at the back).
 * What sticks out to one side only (a crane, a telescope, torches) stays as a
 * thin cut-out through the tower's axis. The Wall is a square enclosure of
 * thick stretches with a round tower on each corner.
 *
 * Nothing is rebuilt when a castle grows: the shafts are long and start below
 * the ground, so raising a tower is moving it up.
 */

/** Metres per pixel of the paintings. */
const PX = 0.0036;
const SEGMENTS = 32;
/** Half the side of the enclosure. */
const YARD = 1.42;
const WALL_DEPTH = 0.17;
const CORNER_RADIUS = 0.25;

interface BandMeta {
  width: number;
  crown: number;
  shaft: number;
  base: number;
  shaftLeft: number;
  shaftWidth: number;
}
interface FlagMeta {
  cloth: [number, number];
  pole: [number, number];
  poleAxis: number;
  clothTop: number;
}
type Manifest = Record<string, { keep?: BandMeta; tower1?: BandMeta; tower2?: BandMeta; wall?: BandMeta; flag?: FlagMeta }>;

let manifest: Promise<Manifest> | null = null;
function loadManifest(): Promise<Manifest> {
  manifest ??= fetch(artUrl('castles/manifest.json')).then((r) => {
    if (!r.ok) throw new Error(`castles/manifest.json: ${r.status}`);
    return r.json() as Promise<Manifest>;
  });
  manifest.catch(() => (manifest = null));
  return manifest;
}

/** Soft daylight from the front right: the paintings already carry their own light. */
function shade(nx: number, nz: number): number {
  return 0.84 + 0.2 * (nx * 0.55 + nz * 0.83);
}

/** For each row, how far the painting reaches from the axis on its narrower side (0..1 of the width). */
function outline(pixels: ImageData, axis: number): { radius: Row[]; floor: number } {
  const { width, height, data } = pixels;
  const mid = axis * width;
  const radius: number[] = [];
  /** First row (from the top) where the outline is filled from side to side: the walkway behind the battlements. */
  let floor = -1;
  let solid = 0;
  for (let y = 0; y < height; y++) {
    let left = -1;
    let right = -1;
    let filled = 0;
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3]! < 128) continue;
      if (left < 0) left = x;
      right = x + 1;
      filled++;
    }
    const r = left < 0 ? 0 : Math.max(0, Math.min(mid - left, right - mid));
    radius.push(r / width);
    if (floor < 0 && left >= 0) {
      solid = filled >= (right - left) * 0.97 && r > width * 0.2 ? solid + 1 : 0;
      if (solid >= 3) floor = y;
    }
  }
  // Single odd rows (a nail, a leaf) would leave rings around the tower.
  const smooth = radius.map((_, i) => {
    const near = radius.slice(Math.max(0, i - 1), i + 2).sort((a, b) => a - b);
    return near[near.length >> 1]!;
  });
  return { radius: thin(smooth), floor: floor < 0 ? 0 : floor / height };
}

/**
 * The same outline with fewer rows: a headset draws everything twice, 72 times
 * a second. Rows are kept where the outline turns (cornices, battlements).
 */
function thin(radius: number[]): Row[] {
  const last = radius.length - 1;
  const rows: Row[] = [{ v: 0, r: radius[0]! }];
  let from = 0;
  for (let i = 1; i <= last; i++) {
    let bend = i === last || i - from >= 24;
    if (!bend) {
      const slope = (radius[i + 1]! - radius[from]!) / (i + 1 - from);
      for (let k = from + 1; k <= i && !bend; k++) bend = Math.abs(radius[from]! + slope * (k - from) - radius[k]!) > 0.006;
    }
    if (!bend) continue;
    rows.push({ v: i / last, r: radius[i]! });
    from = i;
  }
  return rows;
}

/** One ring of a turned piece: how far down (0..1) and its radius as a fraction of the image width. */
interface Row {
  v: number;
  r: number;
}
const straight = (r: number): Row[] => [
  { v: 0, r },
  { v: 1, r },
];

interface LatheOptions {
  /** From top to bottom. */
  profile: Row[];
  /** Image size in metres. */
  width: number;
  height: number;
  /** Axis across the image, 0..1. */
  axis: number;
  /** Texture repeats downwards this many times. */
  repeat?: number;
}

/** A painted band turned around its axis. Its top is at y = 0 and it hangs down. */
function lathe({ profile, width, height, axis, repeat = 1 }: LatheOptions): THREE.BufferGeometry {
  const rows = profile.length;
  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const index: number[] = [];
  for (let i = 0; i < rows; i++) {
    const { v, r } = profile[i]!;
    for (let j = 0; j <= SEGMENTS; j++) {
      const a = -Math.PI + (j / SEGMENTS) * Math.PI * 2;
      const nx = Math.sin(a);
      const nz = Math.cos(a);
      // Seen from the front the painting stays as painted; towards the sides
      // it opens up a little so the stones do not smear, and the back mirrors the front.
      const front = Math.abs(a) <= Math.PI / 2 ? a : Math.sign(a) * Math.PI - a;
      const across = Math.sin(front) * 0.55 + (front / (Math.PI / 2)) * 0.45;
      pos.push(nx * r * width, -v * height * repeat, nz * r * width);
      uv.push(axis + across * r * 0.965, 1 - v * repeat);
      const s = shade(nx, nz);
      col.push(s, s, s);
    }
  }
  const stride = SEGMENTS + 1;
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < SEGMENTS; j++) {
      const a = i * stride + j;
      index.push(a, a + stride, a + 1, a + 1, a + stride, a + stride + 1);
    }
  }
  return geometry(pos, uv, col, index);
}

function geometry(pos: number[], uv: number[], col: number[], index: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(index);
  return g;
}

function painted(texture: THREE.Texture): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ map: texture, vertexColors: true, alphaTest: 0.5, side: THREE.DoubleSide });
}

/** The floor behind the battlements. */
function walkway(radius: number): THREE.BufferGeometry {
  return new THREE.CircleGeometry(radius, 24).rotateX(-Math.PI / 2);
}

function averageColor(image: HTMLImageElement, k: number): THREE.Color {
  const { data } = pixelsOf(image, 24);
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! < 200) continue;
    r += data[i]!;
    g += data[i + 1]!;
    b += data[i + 2]!;
    n++;
  }
  n = Math.max(1, n) * 255;
  return new THREE.Color().setRGB((r / n) * k, (g / n) * k, (b / n) * k, THREE.SRGBColorSpace);
}

type Band = { crown: HTMLImageElement; shaft: HTMLImageElement; base: HTMLImageElement };

async function bands(hero: string, piece: string): Promise<Band> {
  const [crown, shaft, base] = await Promise.all(['crown', 'shaft', 'base'].map((band) => loadImage(`castles/${hero}/${piece}-${band}.webp`)));
  return { crown: crown!, shaft: shaft!, base: base! };
}

/** One tower: a base on the ground and a body (crown and shaft) that slides up out of it. */
class Tower {
  readonly group = new THREE.Group();
  private readonly body = new THREE.Group();
  readonly crownHeight: number;
  readonly baseHeight: number;

  constructor(meta: BandMeta, art: Band, scale: number) {
    const px = PX * scale;
    const w = meta.width * px;
    const axis = (meta.shaftLeft + meta.shaftWidth / 2) / meta.width;
    this.crownHeight = meta.crown * px;
    this.baseHeight = meta.base * px;

    const crown = outline(pixelsOf(art.crown), axis);
    const crownMat = painted(textureOf(art.crown));
    // What only one side has, as a cut-out through the axis.
    const cut = new THREE.PlaneGeometry(w, this.crownHeight);
    cut.translate((0.5 - axis) * w, -this.crownHeight / 2, 0);
    cut.setAttribute('color', new THREE.Float32BufferAttribute(new Array(12).fill(0.95), 3));
    cut.deleteAttribute('normal');
    this.body.add(new THREE.Mesh(mergeGeometries([lathe({ profile: crown.radius, width: w, height: this.crownHeight, axis }), cut]), crownMat));
    const under = crown.radius.find((row) => row.v > crown.floor) ?? crown.radius.at(-1)!;
    const floor = new THREE.Mesh(walkway(under.r * w * 0.98), new THREE.MeshBasicMaterial({ color: averageColor(art.shaft, 0.7), side: THREE.DoubleSide }));
    floor.position.y = -crown.floor * this.crownHeight - 0.02;
    this.body.add(floor);

    const shaftTex = textureOf(art.shaft);
    shaftTex.wrapT = THREE.RepeatWrapping;
    const shaftH = meta.shaft * px;
    const half = meta.shaftWidth / meta.width / 2;
    const shaft = new THREE.Mesh(lathe({ profile: straight(half), width: w, height: shaftH, axis, repeat: 2 }), painted(shaftTex));
    shaft.position.y = -this.crownHeight + 0.004;
    this.body.add(shaft);

    const base = outline(pixelsOf(art.base), axis);
    const baseMesh = new THREE.Mesh(lathe({ profile: base.radius, width: w, height: this.baseHeight, axis }), painted(textureOf(art.base)));
    baseMesh.position.y = this.baseHeight - 0.015;
    this.group.add(baseMesh, this.body);
  }

  /** `height`: from the ground to the tower's highest point, in metres. */
  setHeight(height: number): void {
    this.body.position.y = height;
  }
}

/** The enclosure: four stretches and four corner towers that rise together. */
class Enclosure {
  readonly group = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly feet: THREE.Mesh;

  constructor(meta: BandMeta, art: Band) {
    const px = PX * 0.92;
    const crownH = meta.crown * px;
    const shaftH = meta.shaft * px;
    const baseH = meta.base * px;
    const left = meta.shaftLeft / meta.width;
    const span = meta.shaftWidth / meta.width;
    const pixels = pixelsOf(art.crown);
    const floorV = outline(pixels, left + span / 2).floor;

    const crownMat = painted(textureOf(art.crown));
    const shaftTex = textureOf(art.shaft);
    shaftTex.wrapT = THREE.RepeatWrapping;
    const shaftMat = painted(shaftTex);
    const baseMat = painted(textureOf(art.base));
    const floors: THREE.BufferGeometry[] = [];

    const crown = { pos: [] as number[], uv: [] as number[], col: [] as number[], index: [] as number[] };
    const shaft = { pos: [] as number[], uv: [] as number[], col: [] as number[], index: [] as number[] };
    const base = { pos: [] as number[], uv: [] as number[], col: [] as number[], index: [] as number[] };
    const quad = (to: typeof crown, a: THREE.Vector3, b: THREE.Vector3, top: number, bottom: number, u: [number, number], v: [number, number], light: number): void => {
      const n = to.pos.length / 3;
      to.pos.push(a.x, top, a.z, b.x, top, b.z, a.x, bottom, a.z, b.x, bottom, b.z);
      to.uv.push(u[0], v[0], u[1], v[0], u[0], v[1], u[1], v[1]);
      for (let i = 0; i < 12; i++) to.col.push(light);
      to.index.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
    };

    const tiles = 2;
    for (let side = 0; side < 4; side++) {
      const turn = (side * Math.PI) / 2;
      const nx = Math.sin(turn);
      const nz = Math.cos(turn);
      for (const face of [0, 1]) {
        const out = YARD - face * WALL_DEPTH;
        const light = shade(face ? -nx : nx, face ? -nz : nz) * (face ? 0.86 : 1);
        for (let i = 0; i < tiles; i++) {
          // Every other stretch is mirrored: the painting is darker at one end and the joint would show.
          const ends: [number, number] = [left + 0.004, left + span - 0.004];
          const across: [number, number] = i % 2 ? [ends[1], ends[0]] : ends;
          const at = (k: number): THREE.Vector3 => {
            const along = -YARD + (k / tiles) * YARD * 2;
            return new THREE.Vector3(nz * along + nx * out, 0, -nx * along + nz * out);
          };
          quad(crown, at(i), at(i + 1), 0, -crownH, across, [1, 0], light);
          quad(shaft, at(i), at(i + 1), -crownH + 0.003, -crownH - shaftH * 2, across, [1, -1], light);
          if (face === 0) {
            const foot = (k: number): THREE.Vector3 => at(k).add(new THREE.Vector3(nx * 0.012, 0, nz * 0.012));
            quad(base, foot(i), foot(i + 1), baseH - 0.02, -0.02, across, [1, 0], light);
          }
        }
      }
      // The walkway between the two faces.
      const mid = YARD - WALL_DEPTH / 2;
      floors.push(new THREE.PlaneGeometry(YARD * 2, WALL_DEPTH).rotateX(-Math.PI / 2).rotateY(turn).translate(nx * mid, -floorV * crownH - 0.03, nz * mid));
    }
    const crowns = [geometry(crown.pos, crown.uv, crown.col, crown.index)];
    const shafts = [geometry(shaft.pos, shaft.uv, shaft.col, shaft.index)];
    this.feet = new THREE.Mesh(geometry(base.pos, base.uv, base.col, base.index), baseMat);

    const round = { profile: straight(span / 2), width: (CORNER_RADIUS * 2) / span, axis: left + span / 2 };
    const cornerCrown = lathe({ ...round, height: crownH });
    const cornerShaft = lathe({ ...round, height: shaftH, repeat: 2 });
    for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      const x = sx * (YARD - 0.06);
      const z = sz * (YARD - 0.06);
      crowns.push(cornerCrown.clone().translate(x, 0.16, z));
      shafts.push(cornerShaft.clone().translate(x, 0.163 - crownH, z));
      floors.push(walkway(CORNER_RADIUS * 0.98).translate(x, 0.13 - floorV * crownH, z));
    }
    this.body.add(
      new THREE.Mesh(mergeGeometries(crowns), crownMat),
      new THREE.Mesh(mergeGeometries(shafts), shaftMat),
      new THREE.Mesh(mergeGeometries(floors), new THREE.MeshBasicMaterial({ color: averageColor(art.shaft, 0.72), side: THREE.DoubleSide })),
    );
    this.group.add(this.body, this.feet);
  }

  setHeight(height: number): void {
    this.body.position.y = height;
    this.group.visible = height > 0.02;
    // The gate and the footing never stand taller than the Wall itself.
    this.feet.visible = height > 0.5;
  }
}

class Flag {
  readonly group = new THREE.Group();
  private readonly cloth: THREE.Mesh<THREE.PlaneGeometry>;
  private readonly rest: Float32Array;
  private readonly width: number;

  constructor(meta: FlagMeta, cloth: HTMLImageElement, pole: HTMLImageElement) {
    const px = 0.0026;
    const poleH = meta.pole[1] * px;
    const mast = new THREE.PlaneGeometry(meta.pole[0] * px, poleH);
    mast.translate((0.5 - meta.poleAxis / meta.pole[0]) * meta.pole[0] * px, poleH / 2, 0);
    const mat = new THREE.MeshBasicMaterial({ map: textureOf(pole), alphaTest: 0.5, side: THREE.DoubleSide });
    const a = new THREE.Mesh(mast, mat);
    const b = new THREE.Mesh(mast, mat);
    b.rotation.y = Math.PI / 2;
    this.width = meta.cloth[0] * px;
    const height = meta.cloth[1] * px;
    const sheet = new THREE.PlaneGeometry(this.width, height, 10, 4);
    sheet.translate(-this.width / 2, poleH - meta.clothTop * px - height / 2, 0);
    this.cloth = new THREE.Mesh(sheet, new THREE.MeshBasicMaterial({ map: textureOf(cloth), alphaTest: 0.4, side: THREE.DoubleSide }));
    this.rest = Float32Array.from(sheet.attributes.position!.array);
    this.group.add(a, b, this.cloth);
  }

  update(time: number): void {
    const pos = this.cloth.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = this.rest[i * 3]!;
      const free = -x / this.width;
      pos.setZ(i, Math.sin(time * 4.2 + x * 9 + this.rest[i * 3 + 1]! * 2) * 0.075 * free);
    }
    pos.needsUpdate = true;
  }
}

/** Metres from the ground to the top of the Keep. */
function keepHeight(value: number, tower: Tower): number {
  return tower.crownHeight + tower.baseHeight * 0.3 + Math.max(0, value) * 0.03;
}
function wallHeight(value: number): number {
  return value <= 0 ? 0 : 0.42 + value * 0.024;
}

export class Castle3D {
  readonly group = new THREE.Group();
  private readonly keep: Tower;
  private readonly back: { tower: Tower; share: number }[];
  private readonly wall: Enclosure;
  private readonly flag: Flag | null;
  private readonly ruins: THREE.Group;
  private readonly standing = new THREE.Group();
  private readonly shown = { keep: 50, wall: 15 };
  private readonly target = { keep: 50, wall: 15 };
  private fallen = false;

  private constructor(keep: Tower, back: { tower: Tower; share: number }[], wall: Enclosure, flag: Flag | null, ruins: THREE.Group) {
    this.keep = keep;
    this.back = back;
    this.wall = wall;
    this.flag = flag;
    this.ruins = ruins;
    keep.group.position.set(0, 0, 0.2);
    this.standing.add(keep.group, wall.group);
    back.forEach(({ tower }, i) => {
      tower.group.position.set(i ? 0.82 : -0.82, 0, -0.78);
      this.standing.add(tower.group);
    });
    if (flag) {
      flag.group.position.set(-0.98, 0, 0.98);
      this.standing.add(flag.group);
    }
    ruins.visible = false;
    this.group.add(this.standing, ruins, groundShadow());
    this.place();
  }

  static async load(hero: HeroId): Promise<Castle3D> {
    const entry = (await loadManifest())[hero];
    if (!entry?.keep || !entry.wall) throw new Error(`No painted castle for ${hero}`);
    const { keep, tower1, tower2, wall, flag } = entry;
    const optional = (path: string): Promise<HTMLImageElement | null> => loadImage(path).catch(() => null);
    const [keepArt, wallArt, art1, art2, cloth, pole, ruinsArt] = await Promise.all([
      bands(hero, 'keep'),
      bands(hero, 'wall'),
      tower1 ? bands(hero, 'tower1') : null,
      tower2 ? bands(hero, 'tower2') : null,
      flag ? optional(`castles/${hero}/flag-cloth.webp`) : null,
      flag ? optional(`castles/${hero}/flag-pole.webp`) : null,
      optional(`castles/${hero}/ruins.webp`),
    ]);
    const back: { tower: Tower; share: number }[] = [];
    if (tower1 && art1) back.push({ tower: new Tower(tower1, art1, 0.88), share: 0.86 });
    if (tower2 && art2) back.push({ tower: new Tower(tower2, art2, 0.88), share: 0.68 });
    const ruins = new THREE.Group();
    if (ruinsArt) {
      const w = 3.1;
      const h = (w * ruinsArt.height) / ruinsArt.width;
      const mat = new THREE.MeshBasicMaterial({ map: textureOf(ruinsArt), alphaTest: 0.5, side: THREE.DoubleSide });
      const heap = new THREE.PlaneGeometry(w, h);
      heap.translate(0, h / 2 - 0.08, 0);
      // Three crossed sheets: a heap of rubble from any side.
      for (let i = 0; i < 3; i++) {
        const sheet = new THREE.Mesh(heap, mat);
        sheet.rotation.y = (i * Math.PI) / 3;
        ruins.add(sheet);
      }
    }
    const banner = flag && cloth && pole ? new Flag(flag, cloth, pole) : null;
    return new Castle3D(new Tower(keep, keepArt, 1), back, new Enclosure(wall, wallArt), banner, ruins);
  }

  /** New heights. They are reached smoothly, or at once with `now`. */
  set(keep: number, wall: number, now = false): void {
    this.target.keep = keep;
    this.target.wall = wall;
    if (now) {
      Object.assign(this.shown, this.target);
      this.place();
    }
  }

  setFallen(fallen: boolean): void {
    this.fallen = fallen;
    this.standing.visible = !fallen;
    this.ruins.visible = fallen;
  }

  get isFallen(): boolean {
    return this.fallen;
  }

  /** Top of the Keep and of the Wall over the ground, for effects and labels. */
  get keepTop(): number {
    return keepHeight(this.shown.keep, this.keep);
  }
  get wallTop(): number {
    return wallHeight(this.shown.wall);
  }

  private place(): void {
    const height = keepHeight(this.shown.keep, this.keep);
    this.keep.setHeight(height);
    for (const { tower, share } of this.back) {
      tower.setHeight(Math.min(height * 0.96, tower.crownHeight + tower.baseHeight * 0.3 + Math.max(0, this.shown.keep) * 0.03 * share));
    }
    this.wall.setHeight(wallHeight(this.shown.wall));
  }

  update(dt: number, time: number): void {
    const k = 1 - Math.exp(-dt * 4.5);
    let moved = false;
    for (const part of ['keep', 'wall'] as const) {
      const gap = this.target[part] - this.shown[part];
      if (gap === 0) continue;
      this.shown[part] = Math.abs(gap) < 0.02 ? this.target[part] : this.shown[part] + gap * k;
      moved = true;
    }
    if (moved) this.place();
    this.flag?.update(time);
  }

  dispose(): void {
    this.group.removeFromParent();
    this.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      (o.geometry as THREE.BufferGeometry).dispose();
      const mat = o.material as THREE.MeshBasicMaterial;
      mat.map?.dispose();
      mat.dispose();
    });
  }
}

/** The dark patch where the castle meets the grass. */
function groundShadow(): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 26, 64, 64, 64);
  grad.addColorStop(0, 'rgba(12,10,6,0.72)');
  grad.addColorStop(0.55, 'rgba(12,10,6,0.45)');
  grad.addColorStop(1, 'rgba(12,10,6,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 5.6), new THREE.MeshBasicMaterial({ map: textureOf(c), transparent: true, depthWrite: false }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(-0.25, 0.025, -0.1);
  return mesh;
}
