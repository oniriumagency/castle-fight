import { Application, Assets, Container, Graphics, MeshRope, Point, Rectangle, Sprite, Texture, TilingSprite } from 'pixi.js';
import { DEFAULT_RULES, type PlayerId, type Resource } from '@cardcraft-castles/engine';
import { consoleBrowser, density, effectsLow, particleBudget, reportSlowFrames } from '../app/quality';
import { settings } from '../app/settings';
import { artUrl, emblemFile } from '../ui/assets';
import { DEFAULT_SKY, type SkyMood } from '../ui/theme';
import { Castle, WIND } from './castle';
import { castleKit, type ScarKind } from './paintedCastle';
import { trackArt } from './artProgress';
import {
  KEEP_STONE,
  WALL_STONE,
  cloudTexture,
  crystalTexture,
  flareTexture,
  emberTexture,
  flameTextures,
  glintTexture,
  iceShardTextures,
  glowTexture,
  gradientTexture,
  particleTexture,
  raysTexture,
  ringTexture,
  debrisTextures,
  rubbleTexture,
  seededRandom,
  smokeTexture,
  smokeTextures,
  sparkTexture,
  stoneTexture,
  towerShadeTexture,
  svgTexture,
} from './textures';
import { Tweens, ease } from './tween';

/**
 * The painted battlefield behind the interface: sky, clouds, mountains,
 * ground and the two castles, plus the effects drawn over them: a pooled
 * particle system (debris, sparks, smoke, flames, ice), shockwave rings,
 * light rays, lightning, projectiles, status auras on the castles and a
 * smooth screen shake. `fx/director.ts` decides which effect plays when.
 */

/**
 * Room kept above a winning Keep for its crown, roof and flags, in Keep
 * widths (the tallest, the Sorceress's spires and pennants, take about 2.3).
 */
const CROWN_ROOM = 2.4;
/** The shortest a winning Keep's stones may stand, in Keep widths. */
const KEEP_BODY_MIN = 4.5;

export interface FieldRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Particle {
  sprite: Sprite;
  vx: number;
  vy: number;
  gravity: number;
  drag: number;
  life: number;
  maxLife: number;
  spin: number;
  /** Per-frame scale growth (smoke) or shrink (sparks). */
  grow: number;
  baseScale: number;
  /** Growing smoke stops here, so a cloud never covers half the screen. */
  maxScale: number;
  stretch: boolean;
  alpha: number;
  colorFrom: number;
  colorTo: number | null;
  floor: boolean;
  /** Where a falling chunk lands (a little in front of or behind the castle line). */
  floorY: number;
  /** Colours over the particle's life (fire: white-hot, yellow, orange, red, soot). */
  ramp: number[] | null;
  /** Side-to-side sway in px per frame, its speed and phase. */
  wobble: number;
  wobbleFreq: number;
  wobblePhase: number;
  /** Part of its life spent fading in (smoke and mist swell in instead of popping). */
  fadeIn: number;
  /** How its size moves over its life: a flame licks up and dies down, a glint pops. */
  curve: 'none' | 'flame' | 'pop';
  /** Stands up and leans with the draught instead of turning to its flight (flames). */
  upright: boolean;
  /** Random brightness flicker, 0 to 1 (embers). */
  flicker: number;
  /** Sideways push of the wind (smoke and embers drift with the flags). */
  wind: number;
}

export type ParticleShape = 'glow' | 'rubble' | 'smoke' | 'spark' | 'crystal' | 'flame' | 'ember' | 'shard' | 'glint';

export interface BurstOptions {
  count?: number;
  color?: number | number[];
  speed?: number;
  /** Radians; default all around. */
  angle?: number;
  spread?: number;
  gravity?: number;
  size?: number;
  life?: number;
  texture?: ParticleShape;
  blend?: 'add' | 'normal';
  /** Spawn area around the point, in px. */
  area?: { w: number; h: number };
  /** Colour at the end of each particle's life. */
  colorTo?: number;
  /** Scale change per frame: >1 grows (smoke), <1 shrinks. */
  grow?: number;
  drag?: number;
  alpha?: number;
  /** Colours over each particle's life, in place of `color` → `colorTo`. */
  ramp?: number[];
  /** Side-to-side sway, px per frame. */
  wobble?: number;
  /** Part of the life spent fading in. */
  fadeIn?: number;
  /** Random brightness flicker, 0 to 1. */
  flicker?: number;
  /** Sideways drift with the wind, px per frame. */
  wind?: number;
  /** Spin per frame, radians (default: a little, random). */
  spin?: number;
}

/** A colour along a ramp, `t` from 0 to 1. */
function rampColor(ramp: number[], t: number): number {
  if (ramp.length === 1) return ramp[0]!;
  const x = Math.max(0, Math.min(0.9999, t)) * (ramp.length - 1);
  const i = Math.floor(x);
  return lerpColor(ramp[i]!, ramp[i + 1]!, x - i);
}

/** Fire's colours over a flame's life from its tint: white-hot, the tint, `to`, then soot (dark goes clear in additive light). */
export function fireRamp(color: number, to: number): number[] {
  return [lerpColor(color, 0xffffff, 0.65), color, to, lerpColor(to, 0x200400, 0.7)];
}

export type ProjectileStyle = 'orb' | 'boulder' | 'bolt' | 'fire' | 'arrows' | 'comet' | 'charge' | 'frost';

interface Flash {
  sprite: Sprite;
  life: number;
  maxLife: number;
  from: number;
  to: number;
  alpha: number;
  spin: number;
}

interface Aura {
  burn: number;
  frost: number;
  danger: number;
  timer: number;
}

function lerpColor(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const br = (b >> 16) & 255;
  const bg = (b >> 8) & 255;
  const bb = b & 255;
  return (Math.round(ar + (br - ar) * t) << 16) | (Math.round(ag + (bg - ag) * t) << 8) | Math.round(ab + (bb - ab) * t);
}

/**
 * The painted battlefield, in two layers from `art/scenery/` (see
 * design/art-prompts.md):
 * - `sky.jpg`: clouds only. A panorama at least 2.8 times wider than tall is
 *   taken as seamless and drifts endlessly; any other sky covers the screen
 *   with a little room to spare and sways slowly from side to side.
 * - `terrain.png`: mountains, hills and the valley floor with the sky cut out.
 *   Its ground line, where the castles stand, is TERRAIN_GROUND down the image.
 * A single `backdrop.jpg` (sky and land in one) also works. Missing files keep
 * the drawn landscape for that layer.
 */
/**
 * Consoles, phones and low effects load the light copies (`-lite`, about
 * 2,400 px of sky instead of ~4,000): the full ones cost too much GPU memory
 * there. PCs keep the full ones.
 */
function liteScenery(): boolean {
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  return consoleBrowser() || effectsLow() || coarse;
}
const scenery = (name: string, ext: string, lite: boolean): string => `scenery/${name}${lite ? '-lite' : ''}.${ext}`;
const TERRAIN_GROUND = 0.72;
/**
 * On a short, wide screen (a phone on its side) the painting below its ground
 * line is too shallow to reach the bottom edge, behind the hand. That meadow is
 * stretched taller, up to this much, so the castles keep standing on the
 * painted ground line instead of the whole painting sliding down under them.
 */
const MAX_FORE_STRETCH = 2;
/** The sky is drawn this much wider than the screen, and sways across the extra. */
const SKY_OVERSCAN = 0.12;
/** One full sway, left and back, in milliseconds. */
const SKY_SWAY_MS = 180_000;
/** Endless drift of a seamless sky, in screen pixels per second. */
const SKY_DRIFT = 5;
const SEAMLESS_ASPECT = 2.8;
/**
 * The painted sky sits this far (of its height) above the horizon, so its
 * clouds clear the mountains; below it, its own horizon colour fills down.
 */
const SKY_LIFT = 0.2;
const SKY_HORIZON = 0xbe8364;
/**
 * Over a painted sky, a battle event's own sky gradient is multiplied on top
 * this strongly, so an eclipse, a storm or the dusk of the Twilight Fury
 * still reads at a glance. The default mood leaves the painting alone.
 */
const SKY_WASH = 0.8;

function isDefaultMood(mood: SkyMood): boolean {
  return mood.top === DEFAULT_SKY.top && mood.middle === DEFAULT_SKY.middle;
}

/**
 * A worker's run cycle (Motín), cut from a generated video by
 * `animaciones-cartas/sprites/herramientas/video-a-sprite.py`: one row of
 * frames, and a second sheet with only the clothes, in grey, to tint with the
 * castle's flag colour.
 */
const RUNNERS: Record<Resource, { name: string; steps: number[] }> = {
  piedra: { name: 'cantero', steps: [10, 22] },
  acero: { name: 'herrero', steps: [1, 13] },
  mana: { name: 'arcanista', steps: [5, 17] },
};
const RUN_FRAMES = 24;
const RUN_FPS = 24;

interface RunnerSheet {
  body: Texture[];
  cloth: Texture[];
  /** Frames of the cycle where a foot lands. */
  steps: number[];
}

async function loadRunner(res: Resource): Promise<RunnerSheet | null> {
  const { name, steps } = RUNNERS[res];
  const url = (file: string): string => `${import.meta.env.BASE_URL}sprites/${file}.webp`;
  try {
    const [body, cloth] = await Promise.all([Assets.load<Texture>(url(`${name}-carrera`)), Assets.load<Texture>(url(`${name}-carrera-ropa`))]);
    if (!body?.width || !cloth?.width) return null;
    const cut = (sheet: Texture): Texture[] => {
      const w = sheet.width / RUN_FRAMES;
      return Array.from({ length: RUN_FRAMES }, (_, i) => new Texture({ source: sheet.source, frame: new Rectangle(i * w, 0, w, sheet.height) }));
    };
    return { body: cut(body), cloth: cut(cloth), steps };
  } catch {
    return null;
  }
}

/**
 * Troops and siege engines of the attack cards, cut from generated videos by
 * `animaciones-cartas/sprites/herramientas/hojas.py` (the catapult, `catapulta.py`): frames in a grid of
 * `cols` per row, and a second sheet with only the clothes, in grey, to tint
 * with the castle's flag colour.
 */
const UNIT_SHEETS = {
  'escaramuza-carrera': { frames: 24, cols: 24 },
  'lancero-carrera': { frames: 31, cols: 25 },
  'caballero-galope': { frames: 22, cols: 19 },
  'ariete-rueda': { frames: 20, cols: 15 },
  'ariete-golpe': { frames: 71, cols: 15 },
  'jinete-galope': { frames: 29, cols: 24 },
  'jinete-lanza': { frames: 37, cols: 24 },
  'zapador-pico': { frames: 59, cols: 31 },
  'arquero-salva': { frames: 78, cols: 32 },
  'ballestero-disparo': { frames: 33, cols: 21 },
  'balista-disparo': { frames: 48, cols: 17 },
  'emboscada-tajo': { frames: 72, cols: 22 },
  'trabuquete-disparo': { frames: 77, cols: 16 },
} as const;
export type UnitSheetName = keyof typeof UNIT_SHEETS;

interface UnitSheet {
  body: Texture[];
  cloth: Texture[];
  /** Width over height of one frame. */
  aspect: number;
}

/** The catapult in pieces (Catapulta): the frame with its crewman, the throwing arm and its stone. */
interface CatapultKit {
  base: Texture;
  cloth: Texture;
  arm: Texture;
  stone: Texture;
}
/** Where the pieces meet, in px of the base texture (from `catapulta.py`). */
const CATAPULT = { pivotInBase: { x: 305.5, y: 34.2 }, armPivot: { x: 209.3, y: 14 }, stoneInArm: { x: 18, y: -6 }, cocked: -0.36 };

/**
 * The trebuchet's sling: where the arm's end is, frame by frame until the release (fractions of
 * the frame, from `hoja-trabuquete.py`), and where its stone rests on the ground at the start.
 */
export const TREBUCHET_SLING = {
  tip: [[0.335, 0.859], [0.335, 0.859], [0.335, 0.859], [0.335, 0.859], [0.335, 0.859], [0.335, 0.859], [0.335, 0.859], [0.335, 0.859], [0.335, 0.859], [0.335, 0.859], [0.335, 0.859], [0.335, 0.859], [0.335, 0.859], [0.335, 0.859], [0.315, 0.859], [0.290, 0.859], [0.278, 0.845], [0.238, 0.686], [0.230, 0.623], [0.230, 0.555], [0.242, 0.482], [0.258, 0.395], [0.286, 0.327], [0.323, 0.259], [0.330, 0.160], [0.359, 0.055], [0.476, 0.091], [0.524, 0.050], [0.569, 0.027], [0.601, 0.018]] as [number, number][],
  rest: [0.44, 0.87] as [number, number],
};

const spriteUrl = (file: string): string => `${import.meta.env.BASE_URL}sprites/${file}.webp`;

async function loadUnitSheet(name: UnitSheetName): Promise<UnitSheet | null> {
  const { frames, cols } = UNIT_SHEETS[name];
  try {
    const [body, cloth] = await Promise.all([Assets.load<Texture>(spriteUrl(name)), Assets.load<Texture>(spriteUrl(`${name}-ropa`))]);
    if (!body?.width || !cloth?.width) return null;
    const rows = Math.ceil(frames / cols);
    const w = body.width / cols;
    const h = body.height / rows;
    const cut = (sheet: Texture): Texture[] =>
      Array.from({ length: frames }, (_, i) => new Texture({ source: sheet.source, frame: new Rectangle((i % cols) * w, Math.floor(i / cols) * h, w, h) }));
    return { body: cut(body), cloth: cut(cloth), aspect: w / h };
  } catch {
    return null;
  }
}

async function loadCatapult(): Promise<CatapultKit | null> {
  try {
    const [base, cloth, arm, stone] = await Promise.all(['catapulta-base', 'catapulta-base-ropa', 'catapulta-brazo', 'catapulta-piedra'].map((f) => Assets.load<Texture>(spriteUrl(f))));
    return base?.width && cloth?.width && arm?.width && stone?.width ? { base, cloth, arm, stone } : null;
  } catch {
    return null;
  }
}

/** One troop on the field: its body and its clothes in the flag colour, standing on its feet. */
interface Actor {
  show(frame: number, x: number, y: number, alpha?: number): void;
  destroy(): void;
}

async function loadArt(path: string): Promise<Texture | null> {
  try {
    const texture = await trackArt(Assets.load<Texture>({ src: artUrl(path), parser: 'loadTextures' }));
    return texture?.width ? texture : null;
  } catch {
    return null;
  }
}

function hexColor(css: string): number {
  return parseInt(css.replace('#', ''), 16);
}

/** Per channel, how far `c` is from `base` (lighter or darker), as a tint that leaves `base` unchanged. */
function ratioTint(pairs: [number, number][]): number {
  let out = 0;
  for (const shift of [16, 8, 0]) {
    const k = pairs.reduce((sum, [c, base]) => sum + (((c >> shift) & 255) + 24) / (((base >> shift) & 255) + 24), 0) / pairs.length;
    out |= Math.round(Math.min(1, Math.max(0.3, k)) * 255) << shift;
  }
  return out;
}

function skyTint(mood: SkyMood): number {
  return ratioTint([
    [hexColor(mood.top), hexColor(DEFAULT_SKY.top)],
    [hexColor(mood.middle), hexColor(DEFAULT_SKY.middle)],
  ]);
}

/**
 * Battle events recolour the painted backdrop by how far their land colours
 * are from the default ones: the default mood leaves it as painted.
 */
function paintTint(mood: SkyMood): number {
  return ratioTint([
    [mood.far, DEFAULT_SKY.far],
    [mood.near, DEFAULT_SKY.near],
  ]);
}

export class Battlefield {
  readonly tweens: Tweens;
  /** Every castle the scene can show; only the first `count` are on the field. */
  readonly castles: Castle[];
  /** Castles on the field: two in a duel, three in a free-for-all. */
  private count = 2;
  /** Castles taken off the field (fallen ones, when an observer's phone needs the room). */
  private readonly offField = new Set<PlayerId>();
  /** Layer above the castles for effects. */
  readonly fxLayer = new Container();

  private readonly world = new Container();
  private readonly skyA = new Sprite();
  private readonly skyB = new Sprite();
  private readonly sun: Sprite;
  private readonly clouds: Sprite[] = [];
  private readonly far = new Graphics();
  private readonly mid = new Graphics();
  private readonly near = new Graphics();
  private readonly ground = new Graphics();
  private backdropLoad: Promise<void> = Promise.resolve();
  private readonly paintedSky = new Sprite();
  /** A seamless sky, drawn instead of `paintedSky`. */
  private readonly skyTile = new TilingSprite();
  /** Horizon colour under the lifted sky, behind the mountains. */
  private readonly skyFloor = new Graphics();
  /** Holds the gradient skies when they wash over a painted one. */
  private readonly skyWash = new Container();
  private paintedSkyLoaded = false;
  private skySway = { x: 0, room: 0, time: 0 };
  /** The drawn sun glow; a painted sky has its own light, so it is off. */
  private paintedLight = false;
  private readonly painted = new Sprite();
  /** The painting below its ground line, stretched down to the bottom edge when it falls short. */
  private readonly paintedFore = new Sprite();
  /** Under the painted land, in case the screen is taller than its foreground. */
  private readonly paintedFloor = new Graphics();
  private paintedTint = { from: 0xffffff, to: 0xffffff, skyFrom: 0xffffff, skyTo: 0xffffff };
  private readonly weather = new Container();
  private readonly particles: Particle[] = [];
  private readonly pool: Sprite[] = [];
  private readonly flashes: Flash[] = [];
  private readonly textures: Record<ParticleShape, Texture>;
  /** Shapes drawn in several variants, picked at random per particle. */
  private readonly variants: Partial<Record<ParticleShape, Texture[]>>;
  private readonly debrisTex: Texture[];
  /** Last heights seen while a castle animates, to shed stones or motes as it moves. */
  private readonly lastTops: ({ keep: number; wall: number } | null)[] = [null, null, null];
  private readonly ringTex: Texture;
  private readonly raysTex: Texture;
  private readonly flareTex: Texture;
  private readonly bolts = new Graphics();
  private readonly flashOverlay = new Graphics();
  private readonly auras: Aura[] = [
    { burn: 0, frost: 0, danger: 0, timer: 0 },
    { burn: 0, frost: 0, danger: 0, timer: 0 },
    { burn: 0, frost: 0, danger: 0, timer: 0 },
  ];
  /** Called for ambient sounds the scene makes on its own (storm thunder). */
  onAmbient: ((kind: 'thunder') => void) | null = null;
  private trauma = 0;
  private shakeTime = 0;
  /** A ground tremor (Terremoto): time left, its length and its size in px. */
  private tremorState: { left: number; total: number; amp: number; t: number } | null = null;
  private slowFrames = 0;
  private lightningTimer = 4000;
  private mood: SkyMood = DEFAULT_SKY;
  private tint = { far: DEFAULT_SKY.far, mid: DEFAULT_SKY.near, near: DEFAULT_SKY.near, ground: DEFAULT_SKY.ground };
  private width = 0;
  private height = 0;
  private groundY = 0;
  /** Keep height that fills the field: the winning Keep of the current rules. */
  private maxPoints = DEFAULT_RULES.keepWin;
  private lastRect: FieldRect | undefined;
  private weatherTimer = 0;
  /** Bumped by every height change of a castle, so an older tween stops moving it. */
  private castleMoves: number[] = [];
  private castleTargets: { keep: number; wall: number }[] = [
    { keep: 30, wall: 10 },
    { keep: 30, wall: 10 },
    { keep: 30, wall: 10 },
  ];

  /** Each worker's run cycle, once loaded (until then Motín draws a silhouette). */
  private runners: Partial<Record<Resource, RunnerSheet>> = {};
  /** Troops of the attack cards, once loaded (until then those cards fall back to their projectiles). */
  private units: Partial<Record<UnitSheetName, UnitSheet>> = {};
  private catapultKit: CatapultKit | null = null;
  private ribbons = new Map<number, Texture>();

  constructor(private readonly app: Application) {
    this.tweens = new Tweens(app.ticker);
    for (const res of Object.keys(RUNNERS) as Resource[]) {
      void loadRunner(res).then((sheet) => {
        if (sheet) this.runners[res] = sheet;
      });
    }
    // The troops of the attack cards load a moment later, behind the castles and the art.
    setTimeout(() => {
      for (const name of Object.keys(UNIT_SHEETS) as UnitSheetName[]) {
        void loadUnitSheet(name).then((sheet) => {
          if (sheet) this.units[name] = sheet;
        });
      }
      void loadCatapult().then((kit) => (this.catapultKit = kit));
    }, 2500);
    this.textures = {
      glow: particleTexture(),
      rubble: rubbleTexture(),
      smoke: smokeTexture(),
      spark: sparkTexture(),
      crystal: crystalTexture(),
      flame: Texture.EMPTY,
      ember: emberTexture(),
      shard: Texture.EMPTY,
      glint: glintTexture(),
    };
    this.variants = { flame: flameTextures(), smoke: smokeTextures(), shard: iceShardTextures(), rubble: (this.debrisTex = debrisTextures()) };
    this.textures.flame = this.variants.flame![0]!;
    this.textures.shard = this.variants.shard![0]!;
    this.ringTex = ringTexture();
    this.raysTex = raysTexture();
    this.flareTex = flareTexture();
    this.sun = new Sprite(glowTexture('255,214,150', 256));
    this.sun.anchor.set(0.5);
    this.sun.blendMode = 'add';
    for (let i = 0; i < 5; i++) {
      const cloud = new Sprite(cloudTexture(100 + i));
      cloud.anchor.set(0.5);
      cloud.alpha = 0.35 + (i % 3) * 0.12;
      this.clouds.push(cloud);
    }
    const textures = { keepStone: stoneTexture(KEEP_STONE), wallStone: stoneTexture(WALL_STONE), shade: towerShadeTexture() };
    // Each castle is drawn in its hero's style; the menu shows two contrasting ones.
    // The third castle only stands in a free-for-all: in the middle, facing the player.
    this.castles = [
      new Castle(1, textures, 0xc8963e, 'arquitecta'),
      new Castle(-1, textures, 0xa8322d, 'mariscal'),
      new Castle(-1, textures, 0x3f6fb0, 'guardian'),
    ];
    this.castles[2].visible = false;
    // Sawdust and a wisp of dust where each plank of a scaffold goes up or comes down.
    for (const c of this.castles) {
      c.onPlank = (x, y, w, up) => {
        const at = { x: x + this.world.x, y: y + this.world.y };
        this.burst(at.x, at.y, { count: up ? 4 : 3, texture: 'rubble', color: [0xa87a48, 0x8a5e34, 0xc89a64], speed: up ? 0.9 : 1.4, angle: -Math.PI / 2, spread: Math.PI * 1.4, gravity: 0.22, size: 4, life: 900, area: { w: w * 0.8, h: 3 } });
        this.burst(at.x, at.y, { count: 1, texture: 'smoke', color: 0xc8b090, speed: 0.3, gravity: -0.004, size: w * 0.5, life: 700, alpha: 0.22, area: { w: w * 0.7, h: 3 } });
      };
    }

    this.painted.visible = false;
    this.paintedFore.visible = false;
    this.paintedSky.visible = false;
    this.skyTile.visible = false;
    this.world.addChild(this.skyA, this.skyB, this.skyFloor, this.paintedSky, this.skyTile, this.paintedFloor, this.painted, this.paintedFore, this.sun, ...this.clouds, this.far, this.mid, this.near, this.ground);
    const [c0, c1, c2] = this.castles as [Castle, Castle, Castle];
    this.world.addChild(c2.sceneryBack, c0.sceneryBack, c1.sceneryBack, c2, c0, c1, c2.sceneryFront, c0.sceneryFront, c1.sceneryFront, this.fxLayer, this.bolts, this.weather);
    app.stage.addChild(this.world, this.flashOverlay);
    this.applySky(DEFAULT_SKY, this.skyA);
    this.skyB.alpha = 0;

    app.ticker.add((t) => this.update(t.deltaMS));
    this.backdropLoad = this.loadBackdrop().catch(() => undefined);
  }

  /**
   * Resolves once the paintings of what is on screen have arrived (backdrop,
   * the standing castles, decals and scenery props), or after `maxMs`. Until
   * then the scene would show its drawn stand-ins, so the loading screen
   * stays up.
   */
  artReady(maxMs = 12_000): Promise<void> {
    const castles = this.castles.filter((c) => c.visible).map((c) => c.whenPainted());
    const all = Promise.all([this.backdropLoad, castleKit().catch(() => null), ...castles]).then(() => undefined);
    return Promise.race([all, new Promise<void>((resolve) => setTimeout(resolve, maxMs))]);
  }

  /** Swaps the drawn sky and land for the painted layers that exist. */
  private async loadBackdrop(): Promise<void> {
    const lite = liteScenery();
    const [sky, terrain] = await Promise.all([loadArt(scenery('sky', 'jpg', lite)), loadArt(scenery('terrain', 'png', lite))]);
    const land = terrain ?? (await loadArt(scenery('backdrop', 'jpg', lite)));
    if (sky) {
      this.paintedSky.texture = sky;
      this.skyTile.texture = sky;
      const seamless = sky.width / sky.height >= SEAMLESS_ASPECT;
      this.paintedSky.visible = !seamless;
      this.skyTile.visible = seamless;
      this.paintedSky.tint = this.skyTile.tint = this.skyFloor.tint = skyTint(this.mood);
      // The gradient skies move above the painting, multiplied, as the events' wash.
      this.paintedSkyLoaded = true;
      this.skyA.blendMode = this.skyB.blendMode = 'multiply';
      this.skyWash.addChild(this.skyA, this.skyB);
      this.world.addChildAt(this.skyWash, this.world.getChildIndex(this.skyTile) + 1);
      this.skyWash.alpha = isDefaultMood(this.mood) ? 0 : SKY_WASH;
      // Painted clouds are in the picture; the drawn ones only drift faintly over it.
      for (const cloud of this.clouds) cloud.alpha *= 0.45;
    }
    if (land) {
      this.painted.texture = land;
      this.painted.visible = true;
      const f = land.frame;
      const cut = Math.round(f.height * TERRAIN_GROUND);
      this.paintedFore.texture = new Texture({ source: land.source, frame: new Rectangle(f.x, f.y + cut, f.width, f.height - cut) });
      this.painted.tint = this.paintedFore.tint = this.paintedFloor.tint = paintTint(this.mood);
      for (const castle of this.castles) castle.setAmbient(this.painted.tint as number);
      for (const layer of [this.far, this.mid, this.near, this.ground]) layer.visible = false;
      // A whole backdrop brings its own sky.
      if (!terrain && !sky) {
        this.skyA.visible = this.skyB.visible = false;
        for (const cloud of this.clouds) cloud.alpha *= 0.45;
      }
    }
    if (sky || (land && !terrain)) {
      this.paintedLight = true;
      this.sun.alpha = this.mood.sunAlpha * this.sunGainFor(this.mood);
    }
    this.layoutBackdrop();
  }

  /**
   * The drawn sun glow is off over a painting, events included: the painting
   * has its own light, and at full strength (Mercado, Cosecha, Terremoto...)
   * the glow washed the middle of the valley out to white. The events still
   * read through the sky wash, the land tint and their weather.
   */
  private sunGainFor(_mood: SkyMood): number {
    return this.paintedLight ? 0 : 1;
  }

  /** Covers the screen with the painting, its ground line on the castles' ground. */
  private layoutBackdrop(): void {
    const skyTex = this.paintedSky.texture;
    this.skyFloor.clear();
    if ((this.skyTile.visible || this.paintedSky.visible) && skyTex.width) {
      const full = this.groundY + 8;
      this.skyFloor.rect(0, full * (1 - SKY_LIFT) - 4, this.width, full * SKY_LIFT + 4).fill({ color: SKY_HORIZON });
    }
    if (this.skyTile.visible && skyTex.width) {
      const h = (this.groundY + 8) * (1 - SKY_LIFT);
      const k = Math.max(h / skyTex.height, this.width / skyTex.width);
      this.skyTile.width = this.width;
      this.skyTile.height = h;
      this.skyTile.tileScale.set(k);
      this.skyTile.tilePosition.y = h - skyTex.height * k;
    }
    if (this.paintedSky.visible && skyTex.width) {
      // The sky covers the screen down to just below the ground line, where
      // the terrain covers it, with its warm bottom glow on the horizon.
      const h = (this.groundY + 8) * (1 - SKY_LIFT);
      const k = Math.max(h / skyTex.height, (this.width * (1 + SKY_OVERSCAN)) / skyTex.width);
      this.paintedSky.scale.set(k);
      const room = skyTex.width * k - this.width;
      this.skySway = { ...this.skySway, x: -room / 2, room };
      this.paintedSky.position.set(this.skySway.x, h - skyTex.height * k);
    }
    const tex = this.painted.texture;
    if (!this.painted.visible || !tex.width) return;
    const groundPx = Math.round(tex.height * TERRAIN_GROUND);
    // Wide enough for the screen and tall enough to reach the top, its ground
    // line on the castles' ground.
    const scale = Math.max(this.width / tex.width, this.groundY / groundPx);
    let y = this.groundY - groundPx * scale;
    // Below the ground line the painting may fall short of the bottom edge (a
    // phone on its side: wide, so the scale is set by the width). Its meadow is
    // stretched down first, so the castles stay on the painted ground; only past
    // that does the whole painting move down, while its top stays above the
    // screen, and then the floor colour fills the rest.
    const forePx = tex.height - groundPx;
    const need = this.height - this.groundY;
    const stretch = Math.min(MAX_FORE_STRETCH, Math.max(1, need / (forePx * scale)));
    y = Math.min(0, y + Math.max(0, need - forePx * scale * stretch));
    const left = (this.width - tex.width * scale) / 2;
    this.painted.scale.set(scale);
    this.painted.position.set(left, y);
    this.paintedFore.visible = stretch > 1;
    this.paintedFore.scale.set(scale, scale * stretch);
    this.paintedFore.position.set(left, y + groundPx * scale);
    const bottom = y + groundPx * scale + forePx * scale * stretch;
    this.paintedFloor.clear();
    if (bottom < this.height) this.paintedFloor.rect(0, bottom - 2, this.width, this.height - bottom + 2).fill({ color: 0x2c2f1e });
  }

  /** Two castles for a duel, three for a free-for-all (the third stands in the middle). */
  setCount(count: number): void {
    const next = Math.max(2, Math.min(3, count));
    if (next === this.count) return;
    this.count = next;
    this.offField.clear();
    this.castles.forEach((castle, i) => (castle.visible = i < next));
    if (next === 2) this.setAura(2, { burn: 0, frost: 0, danger: 0 });
    this.layout(this.lastRect);
  }

  /**
   * Takes these castles off the field and spreads the others over it, as in
   * a duel when two are left. For an observer on a phone: the fallen castles
   * give their room to the ones still fighting. An empty list puts them back.
   */
  setOffField(players: readonly PlayerId[]): void {
    const next = players.filter((p) => p < this.count);
    if (next.length === this.offField.size && next.every((p) => this.offField.has(p))) return;
    this.offField.clear();
    for (const p of next) this.offField.add(p);
    this.castles.forEach((castle, i) => (castle.visible = i < this.count && !this.offField.has(i)));
    this.layout(this.lastRect);
  }

  /** Whether a castle stands on the field now. */
  onField(player: PlayerId): boolean {
    return player < this.count && !this.offField.has(player);
  }

  /** Castles on the field. */
  get castleCount(): number {
    return this.count;
  }

  /** Lays out the scene. `field` is the free area between the HUD panels (CSS px). */
  /** Scales the castles so a winning Keep fills the field. */
  setMaxPoints(points: number): void {
    if (points === this.maxPoints) return;
    this.maxPoints = points;
    this.layout(this.lastRect);
  }

  layout(field?: FieldRect): void {
    // The screens lay out on the window's resize event, before Pixi's own
    // (deferred) resize: bring the canvas to the window size first, or the
    // scene would be laid out for the old size.
    this.app.resize();
    this.width = this.app.screen.width;
    this.height = this.app.screen.height;
    if (field) this.lastRect = field;
    const rect = field ?? { left: 0, top: this.height * 0.12, width: this.width, height: this.height * 0.62 };
    this.groundY = rect.top + rect.height * 0.94;

    for (const sky of [this.skyA, this.skyB]) {
      sky.width = this.width;
      sky.height = this.groundY + 4;
    }
    this.sun.position.set(this.width * 0.5, this.groundY - rect.height * 0.32);
    this.sun.scale.set(Math.max(this.width, this.height) / 256 * 0.9);
    this.clouds.forEach((cloud, i) => {
      cloud.position.set(((i * 0.23 + 0.1) % 1) * this.width, rect.top + rect.height * (0.08 + (i % 3) * 0.1));
      cloud.scale.set((this.width / 512) * (0.5 + (i % 2) * 0.25));
    });
    this.drawLandscape();
    this.layoutBackdrop();

    // The castles sit in the field between the panels.
    const sideRoom = Math.min(rect.width * 0.23, 260);
    // Left to right: the player, the middle rival, the next rival.
    const order = (this.count > 2 ? [0, 2, 1] : [0, 1]).filter((p) => !this.offField.has(p));
    const three = order.length > 2;
    // A winning Keep stands as tall as the field allows, so every point gained
    // or lost is plainly visible, yet its roof, flags and scaffold stay whole
    // below the top bar. On a short field (a phone held sideways) the castles
    // narrow as well, so a full Keep keeps its proportions instead of becoming
    // all crown.
    const room = Math.max(40, this.groundY - rect.top - 6);
    const wide = Math.max(three ? 28 : 34, Math.min(rect.width * (three ? 0.062 : 0.075), three ? 84 : 96));
    const keepWidth = Math.max(14, Math.min(wide, room / (CROWN_ROOM + KEEP_BODY_MIN)));
    const unit = Math.max(0.4, (room - keepWidth * CROWN_ROOM) / this.maxPoints);
    const common = { groundY: this.groundY, unit, keepWidth, wallWidth: keepWidth * 0.42, gap: keepWidth * 0.55, maxPoints: this.maxPoints * 1.1 };
    const leftX = rect.left + sideRoom * 0.75;
    const rightX = rect.left + rect.width - sideRoom * 0.75;
    if (order.length === 2 && this.count > 2) {
      // Two of three still standing: they take the duel places. A castle off
      // the field keeps a place out of sight, for effects aimed at it.
      const [a, b] = order as [PlayerId, PlayerId];
      this.castles[a].setLayout({ ...common, x: leftX });
      this.castles[b].setLayout({ ...common, x: rightX });
      for (const p of this.offField) this.castles[p].setLayout({ ...common, x: p === 0 ? rect.left - rect.width : rect.left + rect.width * 2 });
    } else {
      this.castles[0].setLayout({ ...common, x: leftX });
      this.castles[1].setLayout({ ...common, x: rightX });
      // The middle castle sits a little right of centre so its Wall (facing left) stays clear of the others.
      this.castles[2].setLayout({ ...common, x: rect.left + rect.width * 0.56 });
    }

    this.flashOverlay.clear().rect(0, 0, this.width, this.height).fill({ color: 0xffffff });
    this.flashOverlay.alpha = 0;
  }

  private drawLandscape(): void {
    const w = this.width;
    const gy = this.groundY;
    const ridge = (g: Graphics, seed: number, base: number, amp: number, roughness: number): void => {
      const r = seededRandom(seed);
      const points: number[] = [0, this.height];
      const steps = 28;
      let y = base;
      for (let i = 0; i <= steps; i++) {
        y = base - amp * (0.4 + 0.6 * Math.abs(Math.sin(i * 0.7 + seed))) - (r() - 0.5) * amp * roughness;
        points.push((w * i) / steps, y);
      }
      points.push(w, this.height);
      g.clear().poly(points).fill({ color: 0xffffff });
    };
    ridge(this.far, 3, gy - this.height * 0.06, this.height * 0.2, 0.5);
    ridge(this.mid, 9, gy - this.height * 0.02, this.height * 0.1, 0.6);
    ridge(this.near, 17, gy + 2, this.height * 0.035, 0.8);
    this.far.alpha = 0.75;
    this.mid.alpha = 0.9;
    const g = this.ground.clear();
    g.rect(0, gy, w, this.height - gy).fill({ color: 0xffffff });
    this.applyTints();
  }

  private applyTints(): void {
    this.far.tint = this.tint.far;
    this.mid.tint = lerpColor(this.tint.far, this.tint.near, 0.55);
    this.near.tint = this.tint.near;
    this.ground.tint = this.tint.ground;
  }

  private applySky(mood: SkyMood, sprite: Sprite): void {
    sprite.texture = gradientTexture([
      [0, mood.top],
      [0.55, mood.middle],
      [1, mood.horizon],
    ]);
    sprite.width = this.width || this.app.screen.width;
    sprite.height = (this.groundY || this.app.screen.height * 0.7) + 4;
  }

  /** Cross-fades the sky, land colours and weather to a new mood (battle events). */
  setMood(mood: SkyMood, ms = 1600): Promise<void> {
    if (mood === this.mood) return Promise.resolve();
    const from = { ...this.tint };
    const to = { far: mood.far, mid: mood.near, near: mood.near, ground: mood.ground };
    this.mood = mood;
    this.applySky(mood, this.skyB);
    this.skyB.alpha = 0;
    const sunFrom = this.sun.alpha;
    const sunTo = mood.sunAlpha * this.sunGainFor(mood);
    const washFrom = this.skyWash.alpha;
    const washTo = this.paintedSkyLoaded && !isDefaultMood(mood) ? SKY_WASH : 0;
    this.paintedTint = { from: this.painted.tint as number, to: paintTint(mood), skyFrom: this.paintedSky.tint as number, skyTo: skyTint(mood) };
    this.sun.texture = glowTexture(mood.sun, 256);
    return this.tweens
      .run(ms, (t) => {
        this.skyB.alpha = t;
        this.sun.alpha = sunFrom + (sunTo - sunFrom) * t;
        this.skyWash.alpha = washFrom + (washTo - washFrom) * t;
        this.tint = {
          far: lerpColor(from.far, to.far, t),
          mid: lerpColor(from.mid, to.mid, t),
          near: lerpColor(from.near, to.near, t),
          ground: lerpColor(from.ground, to.ground, t),
        };
        this.applyTints();
        this.painted.tint = this.paintedFore.tint = this.paintedFloor.tint = lerpColor(this.paintedTint.from, this.paintedTint.to, t);
        for (const castle of this.castles) castle.setAmbient(this.painted.tint as number);
        this.paintedSky.tint = this.skyTile.tint = this.skyFloor.tint = lerpColor(this.paintedTint.skyFrom, this.paintedTint.skyTo, t);
      }, ease.inOutCubic)
      .then(() => {
        this.applySky(mood, this.skyA);
        this.skyB.alpha = 0;
      });
  }

  setBanners(colors: number[]): void {
    colors.forEach((color, i) => this.castles[i]?.setBanner(color));
  }

  /** Draws each castle in its hero's style (towers, roofs, stone) with the hero's banner colour. */
  setHeroes(heroes: string[]): void {
    heroes.forEach((hero, i) => this.castles[i]?.setHero(hero));
  }

  /** Scene tops of every standing tower of a castle, Keep first (screen CSS px). */
  towerTops(player: PlayerId): { x: number; y: number; width: number }[] {
    return this.castles[player].towerTops().map((t) => ({ ...t, x: t.x + this.world.x, y: t.y + this.world.y }));
  }

  /** Jump straight to these heights (new game, resume, layout). */
  setCastles(values: { keep: number; wall: number }[]): void {
    values.forEach((v, i) => {
      this.castleMoves[i] = (this.castleMoves[i] ?? 0) + 1;
      this.castleTargets[i] = { ...v };
      this.castles[i]?.setHeights(v.keep, v.wall);
    });
  }

  /** Grow or shrink one castle smoothly, shedding stones as it falls and motes of light as it rises. */
  animateCastle(player: PlayerId, keep: number, wall: number, ms = 700): Promise<void> {
    const castle = this.castles[player];
    const from = { keep: castle.keep, wall: castle.wall };
    this.castleTargets[player] = { keep, wall };
    const growing = keep >= from.keep && wall >= from.wall;
    this.lastTops[player] = null;
    // A newer move (or a jump) takes over: this one stops touching the castle.
    const move = (this.castleMoves[player] = (this.castleMoves[player] ?? 0) + 1);
    return this.tweens.run(
      ms,
      (t) => {
        if (this.castleMoves[player] !== move) return;
        castle.setHeights(from.keep + (keep - from.keep) * t, from.wall + (wall - from.wall) * t);
        this.shed(player);
      },
      growing ? ease.outBack : ease.outCubic,
    );
  }

  /** Stone colours of a castle's debris (its own masonry, trim and roof). */
  stoneColors(player: PlayerId): number[] {
    return this.castles[player]?.debrisColors() ?? [0xb8a582];
  }

  /**
   * Called on every frame of a height change: a part that drops sheds grit
   * and dust from its broken top; a part that rises leaves a line of mortar
   * dust and golden motes where the new course is being laid.
   */
  private shed(player: PlayerId): void {
    const castle = this.castles[player];
    const b = castle?.bodies();
    if (!b || settings.get().reducedMotion) return;
    const last = this.lastTops[player];
    this.lastTops[player] = { keep: b.keep.top, wall: b.wall.top };
    if (!last) return;
    for (const part of ['keep', 'wall'] as const) {
      const body = b[part];
      const moved = body.top - last[part];
      if (Math.abs(moved) < 0.5 || b.groundY - body.top < 1) continue;
      const x = body.x + this.world.x;
      const y = body.top + this.world.y;
      if (moved > 0) {
        const n = Math.min(6, moved / 3);
        if (Math.random() < n) {
          this.burst(x, y + 3, { count: Math.ceil(n), texture: 'rubble', color: this.stoneColors(player), speed: 1.4, angle: -Math.PI / 2, spread: Math.PI * 1.5, gravity: 0.3, size: 6, life: 1800, area: { w: body.w * 0.9, h: 4 } });
        }
        if (Math.random() < 0.35) this.burst(x, y, { count: 1, texture: 'smoke', color: 0xa89878, speed: 0.5, gravity: -0.006, size: body.w * 0.7, life: 1200, alpha: 0.35, area: { w: body.w, h: 6 } });
      } else {
        if (Math.random() < Math.min(1, -moved / 4)) {
          this.burst(x, y, { count: 2, color: [0xffe7a0, 0xfff4d0], speed: 0.6, angle: -Math.PI / 2, spread: 1.2, gravity: -0.02, size: 7, life: 900, area: { w: body.w, h: 3 } });
          this.burst(x, y + 2, { count: 1, texture: 'smoke', color: 0xd8c8a8, speed: 0.4, gravity: -0.004, size: body.w * 0.45, life: 900, alpha: 0.3, area: { w: body.w, h: 3 } });
        }
      }
    }
  }

  /** Dust that rolls out along the ground from `x`, both ways. */
  groundDust(x: number, y: number, width: number, power = 1, color = 0x9c8a72): void {
    for (const dir of [-1, 1]) {
      this.burst(x + dir * width * 0.3, y - 6, {
        count: 2 + power * 3,
        texture: 'smoke',
        color,
        speed: 1.4 + power * 0.9,
        angle: dir > 0 ? -0.08 : Math.PI + 0.08,
        spread: 0.35,
        gravity: -0.006,
        drag: 0.972,
        size: 36 + power * 20,
        life: 1500 + power * 500,
        alpha: 0.5,
        area: { w: width * 0.4, h: 6 },
      });
    }
  }

  /** A painted wound (cracks, a hole, scorch) on a castle's Keep or Wall. */
  scar(player: PlayerId, part: 'keep' | 'wall', kind: ScarKind): void {
    this.castles[player]?.scar(part, kind);
  }

  /** Masons at work: every wound of the part is mended. */
  mend(player: PlayerId, part: 'keep' | 'wall'): void {
    this.castles[player]?.mend(part);
  }

  /**
   * The masons' scaffold goes up against the part, plank by plank, to the
   * height it is about to reach (`value` points). Resolves once the last plank
   * is up (at once with no scaffold, or with reduced motion). `speed` scales it.
   */
  raiseScaffold(player: PlayerId, part: 'keep' | 'wall', value: number, speed = 1): Promise<void> {
    const c = this.castles[player];
    if (!c || settings.get().reducedMotion) return Promise.resolve();
    const ms = c.raiseScaffold(part, value, speed);
    return ms > 0 ? this.tweens.run(ms, () => {}, (t) => t) : Promise.resolve();
  }

  /** The scaffold comes down plank by plank from the top (not awaited: the game moves on). */
  lowerScaffold(player: PlayerId, part: 'keep' | 'wall'): void {
    this.castles[player]?.lowerScaffold(part);
  }

  /** Chunks of a castle's own stone break off a part and tumble down its face, with dust at its foot. */
  crumble(player: PlayerId, target: 'keep' | 'wall', amount: number): void {
    const b = this.castles[player]?.bodies();
    if (!b) return;
    const part = b[target];
    const x = part.x + this.world.x;
    const top = part.top + this.world.y;
    const colors = this.stoneColors(player);
    const n = Math.min(26, 5 + amount * 1.4);
    this.burst(x, top + 4, { count: n, texture: 'rubble', color: colors, speed: 2.2 + Math.min(4, amount * 0.14), angle: -Math.PI / 2, spread: Math.PI * 1.3, gravity: 0.32, size: 9 + Math.min(9, amount * 0.45), life: 2600, area: { w: part.w * 0.8, h: 8 } });
    this.burst(x, top + 12, { count: Math.ceil(n * 0.7), texture: 'rubble', color: colors, speed: 0.5, angle: Math.PI / 2, spread: 0.5, gravity: 0.25, size: 5, life: 2000, area: { w: part.w * 0.95, h: 24 } });
    this.burst(x, top, { count: 2 + Math.round(amount / 4), texture: 'smoke', color: 0xa89878, speed: 0.8, gravity: -0.01, size: part.w * 0.8, life: 1500, alpha: 0.45, area: { w: part.w, h: 10 } });
    this.groundDust(x, b.groundY + this.world.y, part.w, Math.min(2, 0.5 + amount / 10));
  }

  /**
   * The Keep comes down: a rain of its stones and roof from its whole height,
   * a column of dust and a wave of it rolling out along the ground. Call it
   * before the height animates to 0.
   */
  collapse(player: PlayerId): void {
    const b = this.castles[player]?.bodies();
    if (!b) return;
    const x = b.keep.x + this.world.x;
    const gy = b.groundY + this.world.y;
    const h = Math.max(b.keep.w, b.groundY - b.keep.top);
    const w = b.keep.w;
    const colors = this.stoneColors(player);
    const steps = 6;
    for (let i = 0; i < steps; i++) {
      void this.tweens.run(i * 110, () => {}, (t) => t).then(() => {
        const y = gy - h * (1 - i / steps);
        this.burst(x, y, { count: 9, texture: 'rubble', color: colors, speed: 2.4, angle: -Math.PI / 2, spread: Math.PI * 1.6, gravity: 0.34, size: 10 + Math.random() * 8, life: 3200, area: { w: w * 1.1, h: h / steps } });
        this.burst(x, y, { count: 2, texture: 'smoke', color: 0x8c7c66, speed: 1, angle: -Math.PI / 2, spread: 1.4, gravity: -0.012, size: w * 0.9, life: 2000, alpha: 0.4, area: { w, h: h / steps } });
      });
    }
    this.burst(x, gy - 10, { count: 10, texture: 'rubble', color: colors, speed: 5, angle: -Math.PI / 2, spread: Math.PI * 0.9, gravity: 0.32, size: 18, life: 3400, area: { w: w * 1.2, h: 10 } });
    this.groundDust(x, gy, w * 1.4, 2.2, 0x8a7a66);
    this.flare(x, gy - h * 0.3, 0xffd8a0, w * 4, 600, 0.35);
  }

  /**
   * Masons at work: blocks of the castle's stone drop one by one onto the top
   * of the part being built, each landing with a puff of mortar and a glint.
   */
  placeBlocks(player: PlayerId, target: 'keep' | 'wall', count: number): void {
    const castle = this.castles[player];
    if (!castle?.bodies() || settings.get().reducedMotion) return;
    const colors = this.stoneColors(player);
    const n = Math.max(2, Math.min(8, Math.round(count)));
    for (let i = 0; i < n; i++) {
      void this.tweens.run(60 + i * 95, () => {}, (t) => t).then(() => {
        const b = castle.bodies();
        if (!b) return;
        const part = b[target];
        const sprite = this.takeSprite(this.debrisTex[i % this.debrisTex.length]!);
        if (!sprite) return;
        const size = part.w * (0.2 + Math.random() * 0.08);
        const dx = (Math.random() - 0.5) * part.w * 0.7;
        sprite.tint = colors[i % colors.length]!;
        sprite.blendMode = 'normal';
        sprite.scale.set(size / 32);
        const fromY = part.top - part.w * (0.9 + Math.random() * 0.6);
        const spin = (Math.random() - 0.5) * 2;
        const ms = 300 + Math.random() * 80;
        void this.tweens
          .run(
            ms,
            (t) => {
              // Follow the top as it grows, so each block lands on the newest course.
              const now = castle.bodies();
              const landY = (now ? now[target].top : part.top) + this.world.y;
              const x = (now ? now[target].x : part.x) + dx + this.world.x;
              sprite.position.set(x, fromY + this.world.y + (landY - (fromY + this.world.y)) * t);
              sprite.rotation = spin * (1 - t);
              sprite.alpha = Math.min(1, t * 4);
            },
            (t) => t * t,
          )
          .then(() => {
            this.releaseSprite(sprite);
            const at = { x: sprite.x, y: sprite.y };
            this.burst(at.x, at.y, { count: 2, texture: 'smoke', color: 0xd8c8a8, speed: 0.9, angle: -Math.PI / 2, spread: Math.PI, gravity: -0.004, size: part.w * 0.4, life: 800, alpha: 0.4 });
            this.burst(at.x, at.y, { count: 4, texture: 'spark', color: [0xffe7a0, 0xffffff], speed: 2.2, angle: -Math.PI / 2, spread: Math.PI * 0.9, gravity: 0.06, size: 10, life: 360 });
          });
      });
    }
  }

  /** Where an attack from `from` meets the Shield dome (screen px), or null without one. */
  domePoint(player: PlayerId, from: PlayerId): { x: number; y: number } | null {
    const d = this.castles[player].dome;
    if (!d) return null;
    // The hit comes from the attacker's side of the dome.
    const dir = from === player ? 0 : this.castles[from]!.x < this.castles[player]!.x ? -1 : 1;
    const a = (dir === 0 ? 90 : 48) * (Math.PI / 180);
    return { x: d.cx + dir * Math.cos(a) * d.rx + this.world.x, y: d.gy - Math.sin(a) * d.ry + this.world.y };
  }

  /** A hit stopped by the dome: it lights up. */
  shieldHit(player: PlayerId): void {
    this.castles[player].flashShield();
  }

  /** The dome breaks into shards (last charge spent). */
  shatterShield(player: PlayerId): void {
    const d = this.castles[player].dome;
    if (!d) return;
    const x = d.cx + this.world.x;
    const gy = d.gy + this.world.y;
    for (let i = 0; i < 14; i++) {
      const t = Math.PI + (Math.random() * 0.9 + 0.05) * Math.PI;
      this.burst(x + Math.cos(t) * d.rx, gy + Math.sin(t) * d.ry, { count: 3, texture: 'crystal', color: [0xaee8ff, 0xd8c8ff, 0xffffff], speed: 3, angle: t, spread: 0.8, gravity: 0.08, size: 12, life: 900 });
    }
    this.flare(x, gy - d.ry * 0.5, 0xaee8ff, d.rx * 2.2, 500, 0.5);
  }

  /** A fallen player's gravestone on their castle: rises with dust, or appears at once (`instant`). */
  setFallen(player: PlayerId, on: boolean, instant = false): void {
    const castle = this.castles[player];
    if (!castle || castle.fallen === on) return;
    castle.setFallen(on, instant);
    if (!on || instant) return;
    const base = this.anchor(player, 'base');
    const w = castle.keepWidth;
    this.burst(base.x, base.y - 4, { count: 16, texture: 'smoke', color: 0x9a8a70, speed: 1.6, angle: -Math.PI / 2, spread: 2.2, gravity: -0.01, size: w * 1.2, life: 1600, alpha: 0.55, area: { w: w * 1.2, h: 6 } });
    this.burst(base.x, base.y - 6, { count: 14, texture: 'rubble', speed: 3, angle: -Math.PI / 2, spread: 1.4, gravity: 0.3, size: 7, life: 900, area: { w: w, h: 4 } });
    this.shake(5);
  }

  setShield(player: PlayerId, charges: number): void {
    this.castles[player].setShield(charges);
  }

  /** Screen position (CSS px) of a castle part. */
  anchor(player: PlayerId, target: 'keep' | 'wall' | 'base'): { x: number; y: number } {
    const p = this.castles[player].anchor(target);
    return { x: p.x + this.world.x, y: p.y + this.world.y };
  }

  /** Adds screen shake; strong hits stack up to a cap and fade smoothly. */
  shake(power = 8): void {
    if (!settings.get().screenShake || settings.get().reducedMotion) return;
    this.trauma = Math.min(1, this.trauma + power / 24);
  }

  /**
   * The ground trembles under everything for `ms`: a low, quick rumble of a
   * few pixels that swells and dies away, mostly up and down. Only for an
   * earthquake: a hit on a castle never moves it.
   */
  tremor(ms = 1800, amp = 2.5): void {
    if (!settings.get().screenShake || settings.get().reducedMotion) return;
    this.tremorState = { left: ms, total: ms, amp, t: 0 };
  }

  flash(color = 0xffffff, alpha = 0.35, ms = 260): void {
    if (settings.get().reducedMotion) alpha *= 0.4;
    this.flashOverlay.tint = color;
    this.flashOverlay.alpha = Math.max(this.flashOverlay.alpha, alpha);
    void this.tweens.to(this.flashOverlay, { alpha: 0 }, ms);
  }

  /** Screen width and height. */
  get size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  private takeSprite(texture: Texture): Sprite | null {
    if (this.particles.length >= particleBudget()) return null;
    const sprite = this.pool.pop() ?? new Sprite();
    sprite.texture = texture;
    sprite.anchor.set(0.5);
    sprite.rotation = 0;
    sprite.alpha = 1;
    sprite.visible = true;
    if (!sprite.parent) this.fxLayer.addChild(sprite);
    return sprite;
  }

  private releaseSprite(sprite: Sprite): void {
    sprite.visible = false;
    this.pool.push(sprite);
  }

  burst(x: number, y: number, opts: BurstOptions = {}): void {
    const count = Math.max(1, Math.round((opts.count ?? 16) * density()));
    const shape = opts.texture ?? 'glow';
    const colors = Array.isArray(opts.color) ? opts.color : [opts.color ?? (shape === 'rubble' ? 0xb8a582 : 0xffd27a)];
    const additive = shape === 'glow' || shape === 'spark' || shape === 'flame' || shape === 'crystal' || shape === 'ember' || shape === 'glint';
    const kinds = this.variants[shape];
    const flame = shape === 'flame';
    const ramp = opts.ramp ?? (flame ? fireRamp(colors[0]!, opts.colorTo ?? 0xff3010) : null);
    for (let i = 0; i < count; i++) {
      const texture = kinds ? kinds[(Math.random() * kinds.length) | 0]! : this.textures[shape];
      const sprite = this.takeSprite(texture);
      if (!sprite) return;
      // Flames grow from their base.
      if (flame) sprite.anchor.set(0.5, 0.78);
      const px = x + (opts.area ? (Math.random() - 0.5) * opts.area.w : 0);
      const py = y + (opts.area ? (Math.random() - 0.5) * opts.area.h : 0);
      sprite.position.set(px, py);
      const color = colors[i % colors.length];
      sprite.tint = color;
      sprite.blendMode = opts.blend ?? (additive ? 'add' : 'normal');
      const size = (opts.size ?? 10) * (0.6 + Math.random() * 0.8) * (flame ? 1.5 : shape === 'smoke' ? 1.2 : 1);
      const base = size / Math.max(texture.width, texture.height);
      sprite.scale.set(base);
      const angle = (opts.angle ?? -Math.PI / 2) + (Math.random() - 0.5) * (opts.spread ?? Math.PI * 2);
      const speed = (opts.speed ?? 4) * (0.4 + Math.random() * 0.9);
      const life = (opts.life ?? 900) * (0.6 + Math.random() * 0.6);
      const alpha = opts.alpha ?? 1;
      sprite.alpha = alpha;
      this.particles.push({
        sprite,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        gravity: opts.gravity ?? 0.12,
        drag: opts.drag ?? (shape === 'smoke' ? 0.96 : flame ? 0.97 : 0.985),
        life,
        maxLife: life,
        spin: opts.spin !== undefined ? opts.spin * (0.5 + Math.random()) * (Math.random() < 0.5 ? -1 : 1) : shape === 'spark' ? 0 : (Math.random() - 0.5) * (shape === 'rubble' || shape === 'shard' ? 0.3 : shape === 'glint' ? 0.04 : 0.08),
        grow: opts.grow ?? (shape === 'smoke' ? 1.012 : shape === 'rubble' || shape === 'crystal' || shape === 'shard' || flame ? 1 : 0.992),
        baseScale: base,
        maxScale: shape === 'smoke' ? base * (effectsLow() ? 2.2 : 3.5) : Infinity,
        stretch: shape === 'spark',
        alpha,
        colorFrom: color,
        colorTo: opts.colorTo ?? null,
        floor: shape === 'rubble' || shape === 'shard',
        floorY: this.groundY + 2 + Math.random() * 16,
        ramp,
        wobble: opts.wobble ?? (flame ? 0.35 : shape === 'smoke' ? 0.15 : shape === 'ember' ? 0.5 : 0),
        wobbleFreq: 0.004 + Math.random() * 0.006,
        wobblePhase: Math.random() * Math.PI * 2,
        fadeIn: opts.fadeIn ?? (shape === 'smoke' ? 0.18 : flame ? 0.08 : 0),
        curve: flame ? 'flame' : shape === 'glint' ? 'pop' : 'none',
        upright: flame,
        flicker: opts.flicker ?? (shape === 'ember' ? 0.55 : flame ? 0.15 : 0),
        wind: opts.wind ?? 0,
      });
      if (shape === 'crystal' || shape === 'rubble' || shape === 'shard') sprite.rotation = Math.random() * Math.PI * 2;
      if (flame) sprite.scale.set(0.001);
      if (ramp) sprite.tint = ramp[0]!;
    }
  }

  /** A sprite that scales and fades on its own (rings, flares, rays). */
  private pulse(texture: Texture, x: number, y: number, o: { color: number; from: number; to: number; ms: number; alpha?: number; spin?: number; blend?: 'add' | 'normal' }): void {
    const sprite = this.takeSprite(texture);
    if (!sprite) return;
    sprite.position.set(x, y);
    sprite.tint = o.color;
    sprite.blendMode = o.blend ?? 'add';
    const k = 1 / Math.max(texture.width, texture.height);
    sprite.scale.set(o.from * k);
    sprite.alpha = o.alpha ?? 1;
    this.flashes.push({ sprite, life: o.ms, maxLife: o.ms, from: o.from * k, to: o.to * k, alpha: o.alpha ?? 1, spin: o.spin ?? 0 });
  }

  /** An expanding shockwave ring. */
  ring(x: number, y: number, color = 0xffffff, radius = 140, ms = 600, alpha = 0.9): void {
    this.pulse(this.ringTex, x, y, { color, from: radius * 0.15, to: radius * 2, ms, alpha });
  }

  /** A bright bloom of light. */
  flare(x: number, y: number, color = 0xffe0a0, size = 220, ms = 500, alpha = 1): void {
    this.pulse(this.flareTex, x, y, { color, from: size * 0.6, to: size, ms, alpha });
  }

  /** Slowly turning light rays (legendaries, ultimates, victory). */
  rays(x: number, y: number, color = 0xffd27a, size = 420, ms = 1400, alpha = 0.7): void {
    if (effectsLow()) return this.flare(x, y, color, size * 0.6, ms * 0.6, alpha * 0.8);
    this.pulse(this.raysTex, x, y, { color, from: size * 0.6, to: size, ms, alpha, spin: 0.004 });
  }

  /** A forked bolt of lightning between two points. */
  lightning(from: { x: number; y: number }, to: { x: number; y: number }, color = 0xcfe6ff, ms = 380): void {
    const g = this.bolts;
    const draw = (width: number, alpha: number, c: number): void => {
      const segs = 12;
      let px = from.x;
      let py = from.y;
      g.moveTo(px, py);
      for (let i = 1; i <= segs; i++) {
        const t = i / segs;
        const jitter = (1 - Math.abs(t - 0.5) * 2) * 38 + 6;
        const nx = from.x + (to.x - from.x) * t + (i < segs ? (Math.random() - 0.5) * jitter : 0);
        const ny = from.y + (to.y - from.y) * t + (i < segs ? (Math.random() - 0.5) * jitter * 0.4 : 0);
        g.lineTo(nx, ny);
        if (i > 3 && i < segs - 2 && Math.random() < 0.25) {
          g.lineTo(nx + (Math.random() - 0.5) * 70, ny + 30 + Math.random() * 40);
          g.moveTo(nx, ny);
        }
        px = nx;
        py = ny;
      }
      g.stroke({ width, color: c, alpha, cap: 'round', join: 'round' });
    };
    g.clear();
    draw(9, 0.25, color);
    draw(3, 1, 0xffffff);
    g.alpha = 1;
    g.blendMode = 'add';
    void this.tweens.to(g, { alpha: 0 }, ms).then(() => {
      if (g.alpha === 0) g.clear();
    });
    this.flare(to.x, to.y, color, 200, 400);
  }

  /** Brief hit tint and recoil on a castle. */
  hitCastle(player: PlayerId, color = 0xff8a70, power = 1): void {
    this.castles[player].hit(color, power);
  }

  /** A castle shining in a colour for a while (its hero fired the ultimate). */
  radiateCastle(player: PlayerId, color: number, ms = 2800): void {
    this.castles[player].radiate(color, ms);
  }

  /** Persistent effects on a castle: burning, frozen, close to falling. */
  setAura(player: PlayerId, aura: { burn?: number; frost?: number; danger?: number }): void {
    Object.assign(this.auras[player], aura);
    this.castles[player].setFrost(this.auras[player].frost > 0);
  }

  /** A projectile from one castle to the other. Resolves on impact. */
  projectile(from: { x: number; y: number }, to: { x: number; y: number }, color = 0xffb35a, ms = 520, style: ProjectileStyle = 'orb'): Promise<void> {
    if (style === 'arrows') return this.volley(from, to, color, ms);
    if (style === 'charge') return this.charge(from, to, color, ms);
    const comet = style === 'comet';
    const start = comet ? { x: to.x + (from.x < to.x ? -this.width * 0.35 : this.width * 0.35), y: -40 } : from;
    const fiery = style === 'fire' || comet;
    const shape: ParticleShape = style === 'boulder' ? 'rubble' : style === 'frost' ? 'shard' : 'glow';
    const head = this.takeSprite(this.textures[shape]);
    if (!head) return new Promise((r) => setTimeout(r, ms));
    const headSize = style === 'boulder' ? 26 : comet ? 54 : style === 'fire' ? 34 : style === 'frost' ? 46 : 30;
    const headScale = headSize / Math.max(head.texture.width, head.texture.height);
    head.scale.set(headScale);
    // A fireball's heart is white-hot; an ice lance keeps its own colours.
    head.tint = style === 'boulder' ? 0xb0a080 : fiery ? 0xfff2cc : style === 'frost' ? 0xffffff : color;
    head.blendMode = style === 'boulder' || style === 'frost' ? 'normal' : 'add';
    const glow = style === 'boulder' ? null : this.takeSprite(this.textures.glow);
    const glowScale = (headSize * (fiery ? 3 : 2.2)) / 32;
    if (glow) {
      glow.tint = fiery ? 0xff7a1e : style === 'frost' ? 0xaee8ff : color;
      glow.blendMode = 'add';
      glow.alpha = fiery ? 0.75 : 0.6;
      glow.scale.set(glowScale);
    }
    const lift = comet ? 0 : Math.min(style === 'boulder' ? 320 : style === 'bolt' ? 120 : 260, Math.abs(to.x - start.x) * (style === 'boulder' ? 0.45 : 0.3));
    const cx = (start.x + to.x) / 2;
    const cy = Math.min(start.y, to.y) - lift;
    let frame = 0;
    const trail = (x: number, y: number, dx: number, dy: number): void => {
      frame++;
      const back = Math.atan2(-dy, -dx);
      switch (style) {
        case 'boulder':
          if (frame % 2 === 0) this.burst(x, y, { count: 1, texture: 'smoke', color: 0x9a8a70, speed: 0.3, gravity: -0.01, size: 22, life: 700, alpha: 0.5 });
          break;
        case 'bolt':
          this.burst(x, y, { count: 2, texture: 'spark', color: [color, 0xffffff], speed: 1.2, angle: back, spread: 0.5, gravity: 0, size: 26, life: 260 });
          if (frame % 3 === 0) this.burst(x, y, { count: 1, texture: 'crystal', color, speed: 0.6, gravity: 0, size: 10, life: 500 });
          break;
        case 'frost':
          // Frosty vapour streaming off the lance, motes and glints of cold.
          this.burst(x, y, { count: 1, texture: 'ember', color: [0xffffff, 0xcff2ff], speed: 0.9, angle: back, spread: 1.2, gravity: 0.01, size: 4, life: 600, flicker: 0.3 });
          if (frame % 2 === 0) this.burst(x, y, { count: 1, texture: 'smoke', color: 0xe0f6ff, speed: 0.3, angle: back, spread: 0.8, gravity: 0.004, size: 30, life: 900, alpha: 0.35, fadeIn: 0.1 });
          if (frame % 4 === 0) this.burst(x, y, { count: 1, texture: 'glint', color: 0xffffff, speed: 0.2, gravity: 0, size: 22, life: 420 });
          break;
        case 'fire':
        case 'comet': {
          // Flames torn off the ball, licking up as they fall behind; embers and soot.
          // Spread along the stretch flown since the last frame, so the tail is unbroken.
          const ramp = [0xffd98a, 0xff8f2e, 0xd8400c, 0x2a0500];
          const n = Math.max(1, Math.min(4, Math.round(Math.hypot(dx, dy) / 12)));
          for (let j = 0; j < n; j++) {
            const f = j / n;
            this.burst(x - dx * f, y - dy * f, { count: comet ? 2 : 1, texture: 'flame', ramp, speed: 0.9, angle: back, spread: 0.9, gravity: -0.04, size: comet ? 40 : 28, life: 480, alpha: 0.85 });
          }
          if (frame % 2 === 0) this.burst(x, y, { count: 1, texture: 'ember', ramp: [0xfff0b0, 0xffa030, 0xc8340a, 0x300600], speed: 1.6, angle: back, spread: 1.4, gravity: 0.04, size: 5, life: 900 });
          if (frame % 2 === 1) this.burst(x, y, { count: 1, texture: 'smoke', ramp: [0x5e4232, 0x2c2624, 0x3c3836], speed: 0.4, gravity: -0.03, size: comet ? 46 : 30, life: 1100, alpha: 0.5, fadeIn: 0.1, wind: 0.4 });
          break;
        }
        default:
          if (frame % 2 === 0) this.burst(x, y, { count: 2, color, speed: 0.6, gravity: 0, size: 14, life: 380 });
      }
    };
    let prev = { x: start.x, y: start.y };
    return this.tweens
      .run(
        ms,
        (t) => {
          const x = (1 - t) ** 2 * start.x + 2 * (1 - t) * t * cx + t * t * to.x;
          const y = (1 - t) ** 2 * start.y + 2 * (1 - t) * t * cy + t * t * to.y;
          head.position.set(x, y);
          glow?.position.set(x, y);
          if (style === 'boulder') head.rotation += 0.25;
          // The shard is drawn tip up: turn its tip into the flight.
          else if (style === 'frost') head.rotation = Math.atan2(y - prev.y, x - prev.x) + Math.PI / 2;
          else head.rotation = Math.atan2(y - prev.y, x - prev.x);
          if (fiery) {
            // A living fire: the heart and its glow flicker as it flies.
            head.scale.set(headScale * (0.88 + Math.random() * 0.24));
            if (glow) glow.scale.set(glowScale * (0.9 + Math.random() * 0.2));
          }
          trail(x, y, x - prev.x, y - prev.y);
          prev = { x, y };
        },
        style === 'bolt' ? ease.inOutCubic : ease.inCubic,
      )
      .then(() => {
        this.releaseSprite(head);
        if (glow) this.releaseSprite(glow);
      });
  }

  /** A volley of arrows; resolves when the first lands. */
  private volley(from: { x: number; y: number }, to: { x: number; y: number }, color: number, ms: number): Promise<void> {
    const n = effectsLow() ? 4 : 7;
    const flights: Promise<void>[] = [];
    for (let i = 0; i < n; i++) {
      const arrow = this.takeSprite(this.textures.spark);
      if (!arrow) break;
      arrow.tint = i % 2 ? 0xfff0d0 : color;
      arrow.blendMode = 'add';
      arrow.scale.set(0.9, 0.5);
      const delay = i * 45;
      const spreadX = (Math.random() - 0.5) * 50;
      const spreadY = (Math.random() - 0.5) * 30;
      const target = { x: to.x + spreadX, y: to.y + spreadY };
      const lift = Math.min(260, Math.abs(target.x - from.x) * 0.4);
      const cx = (from.x + target.x) / 2;
      const cy = Math.min(from.y, target.y) - lift;
      arrow.visible = false;
      flights.push(
        new Promise<void>((r) => setTimeout(r, delay))
          .then(() => {
            arrow.visible = true;
            let prev = { x: from.x, y: from.y };
            return this.tweens.run(ms * 0.9, (t) => {
              const x = (1 - t) ** 2 * from.x + 2 * (1 - t) * t * cx + t * t * target.x;
              const y = (1 - t) ** 2 * from.y + 2 * (1 - t) * t * cy + t * t * target.y;
              arrow.position.set(x, y);
              arrow.rotation = Math.atan2(y - prev.y, x - prev.x);
              prev = { x, y };
            }, ease.linear);
          })
          .then(() => {
            this.releaseSprite(arrow);
            this.burst(target.x, target.y, { count: 3, texture: 'spark', color: 0xffe0a0, speed: 3, spread: 1.6, gravity: 0.1, size: 14, life: 300 });
          }),
      );
    }
    return flights.length ? Promise.race(flights) : Promise.resolve();
  }

  /** A charge across the field: a rolling dust cloud with glinting spears. */
  private charge(from: { x: number; y: number }, to: { x: number; y: number }, color: number, ms: number): Promise<void> {
    const y = this.groundY - 6;
    const startX = from.x;
    let frame = 0;
    return this.tweens.run(
      ms * 1.2,
      (t) => {
        const x = startX + (to.x - startX) * t;
        frame++;
        if (frame % 2 === 0) this.burst(x, y - 6, { count: 2, texture: 'smoke', color: 0xb09670, speed: 1.2, angle: -Math.PI / 2, spread: 1.4, gravity: -0.01, size: 40, life: 900, alpha: 0.65, area: { w: 30, h: 10 } });
        if (frame % 3 === 0) this.burst(x, y - 18, { count: 1, texture: 'spark', color: [color, 0xffffff], speed: 2, angle: -Math.PI / 2 + (to.x > startX ? 0.4 : -0.4), spread: 0.3, gravity: 0.05, size: 18, life: 250 });
        if (frame % 4 === 0) this.shake(1.2);
      },
      ease.inCubic,
    );
  }

  /** A resource as a flying piece: a stone block, a sword or a crystal (the HUD's own emblems). */
  private pieceTexture(res: Resource): Texture {
    return svgTexture(emblemFile(res), 96);
  }

  /**
   * A whirlwind over a castle (Drenaje): a dark funnel forms at its foot,
   * sweeps across it and sucks up the pieces it names, stone blocks, swords
   * and crystals, spinning them up into the sky. `onTaken` fires when the
   * first pieces leave the castle. Resolves when the funnel has blown away.
   */
  vortex(player: PlayerId, pieces: Resource[], onTaken?: () => void, ms = 2600): Promise<void> {
    const base = this.anchor(player, 'base');
    const keep = this.anchor(player, 'keep');
    const w = Math.max(60, this.castles[player].keepWidth);
    const ground = base.y - 4;
    const height = Math.max(240, base.y - keep.y + 170);
    const rBottom = 10;
    const rTop = Math.max(130, w * 1.8);
    const lean = (player === 0 ? 1 : -1) * w * 0.35;
    const low = effectsLow();
    const radius = (h: number): number => rBottom + (rTop - rBottom) * Math.pow(Math.max(0, h), 1.5);

    // The funnel: wisps of dark cloud and violet streaks orbiting the axis.
    interface Wisp { sprite: Sprite; h: number; angle: number; spin: number; rise: number; size: number; streak: boolean }
    const wisps: Wisp[] = [];
    const add = (streak: boolean): void => {
      const sprite = this.takeSprite(streak ? this.textures.spark : this.textures.smoke);
      if (!sprite) return;
      sprite.blendMode = streak ? 'add' : 'normal';
      const dark = [0x3a2e52, 0x5a4a78, 0x7a6a96, 0x9a8aa8, 0x4a3c62];
      sprite.tint = streak ? [0xb79cff, 0x7fdcf5, 0xe0d4ff][wisps.length % 3] : dark[wisps.length % dark.length];
      sprite.alpha = 0;
      wisps.push({ sprite, h: Math.random(), angle: Math.random() * Math.PI * 2, spin: 0.011 + Math.random() * 0.006, rise: 0.00022 + Math.random() * 0.00018, size: streak ? 22 + Math.random() * 16 : 0.9 + Math.random() * 0.5, streak });
    };
    for (let i = 0; i < (low ? 34 : 80); i++) add(false);
    // The wind: many thin lines wrapped around the funnel, each a short arc of
    // its ring, turning and climbing; brighter in front, faint behind.
    interface Gust { h: number; angle: number; len: number; spin: number; rise: number; width: number; color: number }
    const gusts: Gust[] = [];
    const gustColors = [0xf2ecff, 0xd8ccf0, 0xbfb0dc, 0xe6f6ff];
    for (let i = 0; i < (low ? 40 : 90); i++) {
      gusts.push({ h: Math.random(), angle: Math.random() * Math.PI * 2, len: 0.6 + Math.random() * 1.4, spin: 0.012 + Math.random() * 0.006, rise: 0.00018 + Math.random() * 0.00016, width: 0.8 + Math.random() * 1.2, color: gustColors[i % gustColors.length] });
    }
    const wind = new Graphics();
    this.fxLayer.addChild(wind);

    // The pieces it steals, torn out of the castle one after another.
    interface Piece { sprite: Sprite; x0: number; y0: number; start: number; angle: number; h0: number; glow: number }
    const loot: Piece[] = [];
    const span = 0.42;
    pieces.forEach((res, i) => {
      const sprite = this.takeSprite(this.pieceTexture(res));
      if (!sprite) return;
      sprite.visible = false;
      sprite.blendMode = 'normal';
      sprite.tint = 0xffffff;
      const y0 = keep.y + Math.random() * (base.y - keep.y) * 0.85;
      const x0 = base.x + (Math.random() - 0.5) * w * 1.6;
      loot.push({ sprite, x0, y0, start: 0.2 + (span * i) / Math.max(1, pieces.length), angle: Math.random() * Math.PI * 2, h0: (ground - y0) / height, glow: res === 'mana' ? 0x7fdcf5 : res === 'acero' ? 0xdfe6ee : 0xe0b25a });
    });
    const pieceLife = 0.36;

    let taken = false;
    let last = 0;
    let frame = 0;
    this.flare(base.x, base.y - 40, 0x6a4a9e, 260, 900, 0.5);
    this.ring(base.x, ground, 0x9a86c0, 160, 900, 0.6);
    return this.tweens
      .run(
        ms,
        (t) => {
          const dt = Math.max(0, (t - last) * ms);
          last = t;
          frame++;
          // It forms, sweeps across the castle, then lifts off and thins out.
          const grow = Math.min(1, t / 0.16);
          const fade = t > 0.82 ? 1 - (t - 0.82) / 0.18 : 1;
          const lift = t > 0.78 ? ((t - 0.78) / 0.22) ** 2 * height * 0.6 : 0;
          const cx = base.x + Math.sin(t * Math.PI * 1.6 - 0.6) * w * 0.45;
          const axis = (h: number): number => cx + h * lean + Math.sin(t * 9 + h * 4) * 6 * h;
          const yAt = (h: number): number => ground - lift - h * height * (0.35 + 0.65 * grow);
          for (const wsp of wisps) {
            wsp.angle += wsp.spin * dt * (1.6 - wsp.h * 0.8);
            wsp.h += wsp.rise * dt;
            if (wsp.h > 1) wsp.h -= 1;
            const r = radius(wsp.h) * (0.4 + 0.6 * grow);
            const depth = Math.sin(wsp.angle);
            const x = axis(wsp.h) + Math.cos(wsp.angle) * r;
            const y = yAt(wsp.h) + depth * r * 0.18;
            wsp.sprite.position.set(x, y);
            const edge = Math.min(1, wsp.h * 6, (1 - wsp.h) * 5);
            // Smoke puffs follow the funnel's width (narrow at the ground, wide at the top); streaks keep their length.
            const px = wsp.streak ? wsp.size * (0.7 + wsp.h * 1.3) : wsp.size * (34 + r * 1.3);
            const k = px / Math.max(wsp.sprite.texture.width, wsp.sprite.texture.height);
            if (wsp.streak) {
              wsp.sprite.rotation = -Math.sin(wsp.angle) * 0.25 + (depth > 0 ? Math.PI : 0);
              wsp.sprite.scale.set(k * 2.4, k * 0.5);
              wsp.sprite.alpha = (depth > 0 ? 0.9 : 0.3) * edge * fade;
            } else {
              wsp.sprite.rotation += 0.02;
              wsp.sprite.scale.set(k);
              wsp.sprite.alpha = (0.5 + depth * 0.15) * edge * fade * grow;
            }
          }
          wind.clear();
          for (const g of gusts) {
            g.angle += g.spin * dt * (1.7 - g.h * 0.8);
            g.h += g.rise * dt;
            if (g.h > 1) g.h -= 1;
            const r = radius(g.h) * (0.4 + 0.6 * grow);
            const cxh = axis(g.h);
            const cyh = yAt(g.h);
            const edge = Math.min(1, g.h * 8, (1 - g.h) * 6) * fade * grow;
            if (edge <= 0.02) continue;
            // The arc in a few steps, split where it passes behind the funnel.
            const steps = 8;
            let prevFront: boolean | null = null;
            for (let k = 0; k <= steps; k++) {
              const a = g.angle - (g.len * k) / steps;
              const x = cxh + Math.cos(a) * r;
              const y = cyh + Math.sin(a) * r * 0.2 - (g.len * k * 2) / steps;
              const front = Math.sin(a) > 0;
              if (prevFront === null) wind.moveTo(x, y);
              else if (front !== prevFront) {
                wind.lineTo(x, y);
                wind.stroke({ width: g.width * (prevFront ? 1 : 0.7), color: g.color, alpha: (prevFront ? 0.85 : 0.22) * edge, cap: 'round' });
                wind.moveTo(x, y);
              } else wind.lineTo(x, y);
              prevFront = front;
            }
            wind.stroke({ width: g.width * (prevFront ? 1 : 0.7), color: g.color, alpha: (prevFront ? 0.85 : 0.22) * edge, cap: 'round' });
          }
          // Dust whipped up where it touches the ground.
          if (frame % 3 === 0 && fade > 0.3 && lift < 20) {
            this.burst(axis(0), ground, { count: 2, texture: 'smoke', color: [0xa08870, 0x8a7a8e], speed: 2.2, angle: -Math.PI / 2, spread: 2.6, gravity: -0.02, size: 40, life: 900, alpha: 0.5, area: { w: 50, h: 6 } });
          }
          if (frame % 5 === 0 && fade > 0.3) {
            this.burst(axis(0.1), ground - 8, { count: 1, texture: 'rubble', speed: 3, angle: -Math.PI / 2, spread: 1.6, gravity: 0.25, size: 6, life: 800 });
          }
          // The pieces: they pop out of the castle, are dragged to the funnel and ride it up.
          for (const p of loot) {
            const u = (t - p.start) / pieceLife;
            if (u < 0) continue;
            if (!p.sprite.visible) {
              p.sprite.visible = true;
              this.flare(p.x0, p.y0, p.glow, 70, 300, 0.7);
              this.burst(p.x0, p.y0, { count: 5, texture: 'rubble', color: this.stoneColors(player), speed: 2, gravity: 0.25, size: 6, life: 700 });
              if (!taken) {
                taken = true;
                onTaken?.();
              }
            }
            if (u >= 1) {
              if (p.sprite.visible && p.sprite.alpha > 0) p.sprite.alpha = 0;
              continue;
            }
            const h = p.h0 + (1.15 - p.h0) * u * u;
            const angle = p.angle + u * Math.PI * 4.5;
            const r = radius(Math.min(1, h)) * 0.8;
            const fx = axis(Math.min(1, h)) + Math.cos(angle) * r;
            const fy = yAt(h) + Math.sin(angle) * r * 0.18;
            const pull = Math.min(1, u / 0.3);
            const k = pull * pull * (3 - 2 * pull);
            const x = p.x0 + (fx - p.x0) * k;
            const y = p.y0 + (fy - p.y0) * k;
            p.sprite.position.set(x, y);
            p.sprite.rotation += 0.18;
            const size = 40 * (1 - 0.4 * u) * (1 + Math.sin(angle) * 0.12 * k);
            p.sprite.scale.set(size / Math.max(1, p.sprite.texture.width));
            p.sprite.alpha = Math.min(1, (1 - u) * 4) * (Math.sin(angle) < 0 && k > 0.5 ? 0.7 : 1);
            if (frame % 3 === 0) this.burst(x, y, { count: 1, color: p.glow, speed: 0.3, gravity: 0, size: 12, life: 350, alpha: 0.7 });
          }
        },
        ease.linear,
      )
      .then(() => {
        for (const wsp of wisps) this.releaseSprite(wsp.sprite);
        wind.destroy();
        for (const p of loot) this.releaseSprite(p.sprite);
        if (!taken) onTaken?.();
      });
  }

  /**
   * Stolen pieces carried off (Saqueo Nocturno and every other steal): they
   * slip out of the victim's castle, fly in a shadowy arc and drop into the
   * thief's keep with a glint. `onArrive` fires when the first one lands.
   */
  carry(from: PlayerId, to: PlayerId, pieces: Resource[], onLeave?: () => void, onArrive?: () => void, ms = 820): Promise<void> {
    const src = this.anchor(from, 'keep');
    const srcBase = this.anchor(from, 'base');
    const dst = this.anchor(to, 'keep');
    const w = Math.max(50, this.castles[from].keepWidth);
    this.burst(src.x, (src.y + srcBase.y) / 2, { count: 6, texture: 'smoke', color: [0x2a2238, 0x3d3150], speed: 1.2, gravity: -0.01, size: 60, life: 1100, alpha: 0.6, area: { w: w, h: 60 } });
    onLeave?.();
    let arrived = false;
    const flights = pieces.map((res, i) => {
      const sprite = this.takeSprite(this.pieceTexture(res));
      if (!sprite) return Promise.resolve();
      sprite.blendMode = 'normal';
      sprite.tint = 0xffffff;
      sprite.visible = false;
      const start = { x: src.x + (Math.random() - 0.5) * w, y: src.y + 20 + Math.random() * (srcBase.y - src.y) * 0.5 };
      const end = { x: dst.x + (Math.random() - 0.5) * 30, y: dst.y + 10 + Math.random() * 20 };
      const cx = (start.x + end.x) / 2;
      const cy = Math.min(start.y, end.y) - Math.min(260, Math.abs(end.x - start.x) * 0.35) - Math.random() * 40;
      const glow = res === 'mana' ? 0x7fdcf5 : res === 'acero' ? 0xdfe6ee : 0xe0b25a;
      let frame = 0;
      return new Promise<void>((r) => setTimeout(r, i * 90))
        .then(() => {
          sprite.visible = true;
          return this.tweens.run(ms, (t) => {
            frame++;
            const x = (1 - t) ** 2 * start.x + 2 * (1 - t) * t * cx + t * t * end.x;
            const y = (1 - t) ** 2 * start.y + 2 * (1 - t) * t * cy + t * t * end.y;
            sprite.position.set(x, y);
            sprite.rotation += 0.14;
            sprite.scale.set((34 * (1 + Math.sin(t * Math.PI) * 0.25)) / Math.max(1, sprite.texture.width));
            if (frame % 2 === 0) this.burst(x, y, { count: 1, texture: 'smoke', color: 0x2e2440, speed: 0.3, gravity: -0.01, size: 22, life: 600, alpha: 0.45 });
            if (frame % 3 === 0) this.burst(x, y, { count: 1, color: glow, speed: 0.4, gravity: 0, size: 10, life: 320 });
          }, ease.inOutCubic);
        })
        .then(() => {
          this.releaseSprite(sprite);
          this.flare(end.x, end.y, glow, 90, 320, 0.8);
          this.burst(end.x, end.y, { count: 6, texture: 'spark', color: [glow, 0xffffff], speed: 3, gravity: 0.08, size: 14, life: 380 });
          if (!arrived) {
            arrived = true;
            onArrive?.();
          }
        });
    });
    return Promise.all(flights).then(() => undefined);
  }

  /** A small worker on the run with a torch, in a tunic of their trade's colour (Motín). */
  private workerTexture(tunic: string): Texture {
    // A dark running silhouette, tunic in the trade's colour, torch held high.
    const ink = '#2b1e16';
    return svgTexture(
      `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="128" viewBox="0 0 48 64" stroke-linecap="round" stroke-linejoin="round" fill="none">` +
        `<path d="M38 13 L42 2" stroke="#5a3418" stroke-width="3"/>` +
        `<path d="M26 34 L17 43 L9 46" stroke="${ink}" stroke-width="6"/>` +
        `<path d="M29 34 L37 44 L35 57" stroke="${ink}" stroke-width="6"/>` +
        `<path d="M32 58 L39 58" stroke="${ink}" stroke-width="4"/>` +
        `<path d="M8 44 L7 50" stroke="${ink}" stroke-width="4"/>` +
        `<path d="M23 20 L14 28" stroke="${ink}" stroke-width="4.5"/>` +
        `<path d="M21 17 Q27 14 32 17 L33 33 Q28 36 23 35 Z" fill="${tunic}" stroke="${ink}" stroke-width="1.6"/>` +
        `<path d="M23 31 L33 30" stroke="${ink}" stroke-width="2.4"/>` +
        `<path d="M31 19 L39 11" stroke="${ink}" stroke-width="4.5"/>` +
        `<circle cx="29" cy="10" r="5.6" fill="${ink}"/>` +
        `</svg>`,
      96,
      128,
    );
  }

  /**
   * Mutiny: a worker storms out of the castle gate and runs off the field,
   * kicking up dust, in clothes of the castle's flag colour: the worker of
   * that resource's trade. `tunic`: the trade's colour, for the drawn
   * silhouette while the sprite loads. `onStep` is called on each footfall.
   */
  runaway(player: PlayerId, trade: Resource, tunic: string, ms = 1500, onStep?: () => void): Promise<void> {
    const base = this.anchor(player, 'base');
    // Out of the gate and off across the open field, where the grass shows them clearly.
    const dir = player === 1 ? -1 : 1;
    const runner = this.runners[trade] ?? null;
    const sprite = this.takeSprite(runner ? runner.body[0]! : this.workerTexture(tunic));
    if (!sprite) return Promise.resolve();
    const cloth = runner ? this.takeSprite(runner.cloth[0]!) : null;
    for (const s of [sprite, cloth]) {
      if (!s) continue;
      s.blendMode = 'normal';
      s.tint = 0xffffff;
    }
    if (cloth) cloth.tint = this.castles[player]?.banner ?? 0xffffff;
    const h = runner ? 46 : 42;
    const k = h / Math.max(1, sprite.texture.height || 128);
    const startX = base.x;
    const y0 = base.y + 8 - h / 2;
    const run = Math.min(380, this.width * 0.26);
    this.burst(startX, base.y - 4, { count: 6, texture: 'smoke', color: 0xa89070, speed: 1.6, spread: Math.PI * 0.8, gravity: -0.01, size: 36, life: 900, alpha: 0.5 });
    if (!runner) this.flare(startX, y0, 0xff8a40, 120, 400, 0.6);
    let tick = 0;
    let lastFrame = -1;
    return this.tweens
      .run(
        ms,
        (t) => {
          tick++;
          const x = startX + dir * run * t;
          const grow = Math.min(1, t / 0.12);
          const alpha = t > 0.8 ? (1 - t) / 0.2 : 1;
          if (runner) {
            // The run cycle carries its own stride and bob.
            const n = Math.floor(((t * ms) / 1000) * RUN_FPS);
            const f = n % RUN_FRAMES;
            if (n !== lastFrame) {
              if (runner.steps.includes(f) && lastFrame >= 0) onStep?.();
              lastFrame = n;
              sprite.texture = runner.body[f]!;
              if (cloth) cloth.texture = runner.cloth[f]!;
            }
            for (const s of [sprite, cloth]) {
              if (!s) continue;
              s.position.set(x, y0);
              s.scale.set(k * grow * dir, k * grow);
              s.rotation = 0;
              s.alpha = alpha;
            }
            if (tick % 3 === 0) this.burst(x - dir * 6, base.y + 12, { count: 1, texture: 'smoke', color: 0xb8a080, speed: 0.8, angle: -Math.PI / 2 - dir * 1.1, spread: 0.6, gravity: -0.01, size: 20, life: 600, alpha: 0.4 * alpha });
            return;
          }
          const hop = Math.abs(Math.sin(t * Math.PI * 9)) * 7;
          const y = y0 - hop;
          sprite.position.set(x, y);
          sprite.scale.set(k * grow * dir, k * grow);
          sprite.rotation = dir * (0.12 + Math.sin(t * Math.PI * 18) * 0.06);
          sprite.alpha = alpha;
          // The torch held up and back, and dust at the heels.
          const torch = { x: x + dir * 11 * grow, y: y - 18 * grow };
          this.burst(torch.x, torch.y, { count: 2, texture: 'flame', color: 0xffd060, colorTo: 0xff3a10, speed: 1.4, angle: -Math.PI / 2 - dir * 0.6, spread: 0.6, gravity: -0.05, size: 26, life: 420, alpha });
          if (tick % 4 === 0) this.flare(torch.x, torch.y, 0xff9a40, 90, 260, 0.5 * alpha);
          if (tick % 3 === 0) this.burst(x - dir * 8, base.y + 12, { count: 1, texture: 'smoke', color: 0xb8a080, speed: 0.8, angle: -Math.PI / 2 - dir * 1.1, spread: 0.6, gravity: -0.01, size: 22, life: 600, alpha: 0.45 * alpha });
        },
        ease.linear,
      )
      .then(() => {
        this.releaseSprite(sprite);
        if (cloth) this.releaseSprite(cloth);
      });
  }

  // ── Troops and siege engines of the attack cards ────────────────────────

  /**
   * The x where troops from `from` reach castle `target`: its Wall (or ring)
   * when it faces them, else the side of its Keep. Also where they leave
   * their own castle, with the two swapped.
   */
  private frontOf(target: PlayerId, from: PlayerId): number {
    const base = this.anchor(target, 'base');
    const dir = base.x >= this.anchor(from, 'base').x ? 1 : -1;
    const castle = this.castles[target]!;
    const edge = castle.frontX();
    if (edge !== null && castle.facing === -dir) return edge + this.world.x;
    return base.x - dir * (castle.bodies()?.keep.w ?? 60) * 0.55;
  }

  /** Direction (1 right, -1 left) from one castle to another. */
  private heading(from: PlayerId, to: PlayerId): 1 | -1 {
    return this.anchor(to, 'base').x >= this.anchor(from, 'base').x ? 1 : -1;
  }

  /** Where feet stand in front of a castle. */
  private feet(player: PlayerId): number {
    return this.anchor(player, 'base').y + 8;
  }

  /** Troops grow with the castles: sizes are given for a Keep 80 px wide. */
  private troopScale(): number {
    const w = this.castles[0]?.bodies()?.keep.w ?? 80;
    return Math.max(0.6, Math.min(1.5, w / 80));
  }

  private actor(sheet: UnitSheet, player: PlayerId, height: number, dir: 1 | -1): Actor {
    const body = new Sprite(sheet.body[0]);
    const cloth = new Sprite(sheet.cloth[0]);
    cloth.tint = this.castles[player]?.banner ?? 0xffffff;
    for (const s of [body, cloth]) {
      s.anchor.set(0.5, 1);
      this.fxLayer.addChild(s);
    }
    const k = height / Math.max(1, sheet.body[0]!.height);
    const last = sheet.body.length - 1;
    return {
      show(frame, x, y, alpha = 1) {
        const i = Math.max(0, Math.min(last, frame));
        body.texture = sheet.body[i]!;
        cloth.texture = sheet.cloth[i]!;
        for (const s of [body, cloth]) {
          s.position.set(x, y);
          s.scale.set(k * dir, k);
          s.alpha = alpha;
        }
      },
      destroy() {
        body.destroy();
        cloth.destroy();
      },
    };
  }

  /** Dust kicked up at a troop's heels. */
  private heelDust(x: number, y: number, dir: number, alpha = 1, size = 20): void {
    this.burst(x, y, { count: 1, texture: 'smoke', color: 0xb8a080, speed: 0.8, angle: -Math.PI / 2 - dir * 1.1, spread: 0.6, gravity: -0.01, size, life: 600, alpha: 0.4 * alpha });
  }

  /**
   * Escaramuza, Carga de Lanceros, Carga de Caballería: a few troops in the
   * castle's colours run from its gate to the rival's Wall and crash into it.
   * Resolves when the first gets there; null while the sprites still load.
   */
  troops(from: PlayerId, to: PlayerId, name: UnitSheetName, o: { count: number; height: number; fps: number; ms: number; steps?: number[]; onStep?: () => void }): Promise<void> | null {
    o = { ...o, height: o.height * this.troopScale() };
    const sheet = this.units[name];
    if (!sheet) return null;
    const dir = this.heading(from, to);
    const w = o.height * sheet.aspect;
    const startX = this.frontOf(from, to);
    const endX = this.frontOf(to, from) - dir * w * 0.42;
    const y = this.feet(to);
    const frames = sheet.body.length;
    // Back to front, so the nearer ones are drawn over the farther ones.
    const squad = Array.from({ length: o.count }, (_, i) => ({ lag: i * w * 0.62, dy: ((i * 5) % 3) * 3 - 3, phase: (i * 7) % frames, rank: i }))
      .sort((a, b) => a.dy - b.dy)
      .map((m) => ({ ...m, actor: this.actor(sheet, from, o.height * (1 + m.dy * 0.01), dir) }));
    let lastFrame = -1;
    let tick = 0;
    const draw = (lead: number, elapsed: number, fade: number): void => {
      tick++;
      for (const m of squad) {
        const x = lead - dir * m.lag;
        // Out of the gate: hidden until past it.
        const out = Math.max(0, Math.min(1, (dir * (x - startX)) / 24));
        const f = (Math.floor((elapsed / 1000) * o.fps) + m.phase) % frames;
        m.actor.show(f, x, y + m.dy, out * fade);
        if (out > 0 && tick % 3 === m.rank % 3) this.heelDust(x - dir * w * 0.2, y + m.dy, dir, out * fade, o.height * 0.4);
      }
      const lf = (Math.floor((elapsed / 1000) * o.fps) + squad.find((m) => m.rank === 0)!.phase) % frames;
      if (lf !== lastFrame) {
        if (lastFrame >= 0 && o.steps?.includes(lf)) o.onStep?.();
        lastFrame = lf;
      }
    };
    const distance = endX - startX;
    const arrive = this.tweens.run(o.ms, (t) => draw(startX + distance * t, t * o.ms, 1), ease.linear);
    return arrive.then(() => {
      // The rest pile in behind and vanish in the dust of the hit.
      const tail = squad.length > 1 ? squad[squad.length - 1]!.lag : 0;
      const more = Math.max(260, (o.ms * tail) / Math.max(1, Math.abs(distance)));
      void this.tweens
        .run(more, (t) => {
          const lead = endX + dir * w * 0.2 * t + (distance > 0 ? 1 : -1) * 0;
          for (const m of squad) {
            const x = Math.min(dir * (endX + dir * w * 0.25), dir * (lead - dir * m.lag + dir * tail * t)) * dir;
            const out = Math.max(0, Math.min(1, (dir * (x - startX)) / 24));
            const f = (Math.floor(((o.ms + t * more) / 1000) * o.fps) + m.phase) % frames;
            m.actor.show(f, x, y + m.dy, out * (1 - t));
          }
        }, ease.linear)
        .then(() => squad.forEach((m) => m.actor.destroy()));
    });
  }

  /**
   * Doble Salva, Saetas Negras: a shooter kneels in front of the castle and
   * plays its shot. Each of `shots` resolves at a release with the point the
   * missile leaves from; `done` when the shooter has gone. Null while loading.
   */
  shooter(
    from: PlayerId,
    to: PlayerId,
    name: UnitSheetName,
    o: { height: number; fps: number; releases: number[]; tip: { x: number; y: number }; carry?: { tip: [number, number][]; rest: [number, number]; size: number; sling: number } },
  ): { shots: Promise<{ x: number; y: number; vx?: number; vy?: number }>[]; done: Promise<void> } | null {
    o = { ...o, height: o.height * this.troopScale() };
    const sheet = this.units[name];
    if (!sheet) return null;
    const dir = this.heading(from, to);
    const w = o.height * sheet.aspect;
    const x = this.frontOf(from, to) + dir * w * 0.95;
    const y = this.feet(from);
    const actor = this.actor(sheet, from, o.height, dir);
    const frames = sheet.body.length;
    const ms = (frames / o.fps) * 1000;
    const tip = { x: x + dir * (o.tip.x - 0.5) * w, y: y - (1 - o.tip.y) * o.height };
    const resolvers: ((p: { x: number; y: number; vx?: number; vy?: number }) => void)[] = [];
    const shots = o.releases.map((_, i) => new Promise<{ x: number; y: number; vx?: number; vy?: number }>((r) => (resolvers[i] = r)));
    let next = 0;
    // A load it slings (the trebuchet's stone): it hangs from the arm's end on a rope and swings
    // with real pendulum physics, so it whips up and over the way a trebuchet's does.
    const carryTex = o.carry ? this.catapultKit?.stone ?? this.textures.rubble : null;
    const load = carryTex ? new Sprite(carryTex) : null;
    const rope = load ? new Graphics() : null;
    const at = (p: [number, number]) => ({ x: x + dir * (p[0] - 0.5) * w, y: y - (1 - p[1]) * o.height });
    const sling = o.carry
      ? (() => {
          const tips = o.carry.tip;
          const tipAt = (fr: number) => {
            const i = Math.max(0, Math.min(tips.length - 1, fr));
            const a = at(tips[Math.floor(i)]!);
            const b = at(tips[Math.min(tips.length - 1, Math.floor(i) + 1)]!);
            const u = i - Math.floor(i);
            return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
          };
          const pos = at(o.carry.rest);
          const radius = (o.carry.size * w) / 2;
          pos.y = Math.min(pos.y, y - radius);
          // The rope is slack at first: the stone stays put until the rising arm pulls it taut.
          const t0 = tipAt(0);
          const length = Math.max(Math.hypot(pos.x - t0.x, pos.y - t0.y), o.carry.sling * o.height);
          return { tipAt, pos, prev: { ...pos }, length, radius, clock: 0 };
        })()
      : null;
    if (load && rope && o.carry) {
      load.anchor.set(0.5);
      load.scale.set((o.carry.size * w) / Math.max(1, carryTex!.width));
      this.fxLayer.addChild(rope, load);
    }
    const msPerFrame = 1000 / o.fps;
    let last = 0;
    this.burst(x, y - 4, { count: 5, texture: 'smoke', color: 0xa89070, speed: 1.2, spread: Math.PI * 0.8, gravity: -0.01, size: o.height * 0.7, life: 800, alpha: 0.45 });
    const done = this.tweens
      .run(ms, (t) => {
        const f = Math.min(frames - 1, Math.floor(t * frames));
        const alpha = Math.min(1, t * ms / 160, (1 - t) * ms / 220);
        actor.show(f, x, y, alpha);
        if (sling && load && rope) {
          // Verlet steps of 4 ms: gravity, a rope that only pulls when taut, and the ground.
          const now = t * ms;
          const g = 0.0026 * (o.height / 230);
          for (let clock = last; clock < now; clock += 4) {
            const h = Math.min(4, now - clock);
            const tp = sling.tipAt((clock + h) / msPerFrame);
            const vx = (sling.pos.x - sling.prev.x) * 0.998;
            const vy = (sling.pos.y - sling.prev.y) * 0.998;
            sling.prev = { ...sling.pos };
            sling.pos.x += vx;
            sling.pos.y += vy + g * h * h;
            const dx = sling.pos.x - tp.x;
            const dy = sling.pos.y - tp.y;
            const d = Math.hypot(dx, dy);
            if (d > sling.length) {
              sling.pos.x = tp.x + (dx / d) * sling.length;
              sling.pos.y = tp.y + (dy / d) * sling.length;
            }
            if (sling.pos.y > y - sling.radius) {
              sling.pos.y = y - sling.radius;
              sling.prev.x = sling.pos.x - (sling.pos.x - sling.prev.x) * 0.6;
            }
          }
          last = now;
          if (next === 0) {
            const tp = sling.tipAt(now / msPerFrame);
            rope.clear().moveTo(tp.x, tp.y).lineTo(sling.pos.x, sling.pos.y).stroke({ color: 0x3a2a1c, width: Math.max(1.5, o.height * 0.012), alpha });
            load.position.set(sling.pos.x, sling.pos.y);
            load.alpha = alpha;
          }
        }
        while (next < o.releases.length && f >= o.releases[next]!) {
          const shot = sling
            ? { x: sling.pos.x, y: sling.pos.y, vx: (sling.pos.x - sling.prev.x) / 4, vy: (sling.pos.y - sling.prev.y) / 4 }
            : tip;
          resolvers[next++]!(shot);
          rope?.clear();
          // The flying stone takes over from the next frame on: hide this one then, so there is no gap.
          if (load) requestAnimationFrame(() => (load.visible = false));
        }
      }, ease.linear)
      .then(() => {
        while (next < resolvers.length) resolvers[next++]!(tip);
        actor.destroy();
        load?.destroy();
        rope?.destroy();
      });
    return { shots, done };
  }

  /** A painted missile: an arrow, a black bolt, a javelin or the catapult's stone. */
  private missileTexture(kind: 'arrow' | 'bolt' | 'javelin' | 'spear'): Texture {
    const shaft = kind === 'bolt' ? '#1e1b1f' : kind === 'spear' ? '#4a3524' : '#7a5634';
    const head = kind === 'bolt' ? '#2b2a30' : kind === 'spear' ? '#8e949c' : '#c9ccd2';
    const len = kind === 'javelin' || kind === 'spear' ? 120 : kind === 'bolt' ? 70 : 90;
    const fletch = kind === 'javelin' ? '' : `<path d="M4 9 L18 12 L4 15 Z" fill="${kind === 'bolt' || kind === 'spear' ? '#3a3440' : '#e8e2d0'}"/>`;
    return svgTexture(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${len * 2}" height="48" viewBox="0 0 ${len} 24">` +
        `<rect x="6" y="11" width="${len - 20}" height="2.2" rx="1" fill="${shaft}"/>` +
        fletch +
        `<path d="M${len - 16} 7.5 L${len - 1} 12 L${len - 16} 16.5 Z" fill="${head}" stroke="#141214" stroke-width=".8"/>` +
        `</svg>`,
      len * 2,
      48,
    );
  }

  /**
   * Flies a missile on an arc from `from` to `to` (`lift` px above the
   * straight line at mid-flight), turned along its path. Resolves on landing.
   */
  missile(from: { x: number; y: number }, to: { x: number; y: number }, kind: 'arrow' | 'bolt' | 'javelin' | 'spear' | 'stone', ms: number, lift: number, scale = 1, ctrl?: { x: number; y: number }): Promise<void> {
    const texture = kind === 'stone' ? this.catapultKit?.stone ?? this.textures.rubble : this.missileTexture(kind);
    const sprite = new Sprite(texture);
    sprite.anchor.set(kind === 'stone' ? 0.5 : 0.85, 0.5);
    const size = (kind === 'stone' ? 30 : kind === 'spear' ? 86 : kind === 'javelin' ? 58 : kind === 'bolt' ? 40 : 44) * this.troopScale() * scale;
    const k = size / Math.max(1, texture.width);
    sprite.scale.set(k);
    sprite.position.set(from.x, from.y);
    this.fxLayer.addChild(sprite);
    const cx = ctrl?.x ?? (from.x + to.x) / 2;
    const cy = ctrl?.y ?? (from.y + to.y) / 2 - lift;
    let prev = from;
    let tick = 0;
    return this.tweens
      .run(ms, (t) => {
        const x = (1 - t) ** 2 * from.x + 2 * (1 - t) * t * cx + t * t * to.x;
        const y = (1 - t) ** 2 * from.y + 2 * (1 - t) * t * cy + t * t * to.y;
        sprite.position.set(x, y);
        if (kind === 'stone') sprite.rotation += 0.12 * Math.sign(to.x - from.x);
        else if (t > 0) sprite.rotation = Math.atan2(y - prev.y, x - prev.x);
        prev = { x, y };
        tick++;
        if (kind === 'stone' && tick % 2 === 0) this.burst(x, y, { count: 1, texture: 'smoke', color: 0x9c8a72, speed: 0.3, gravity: -0.01, size: 18, life: 500, alpha: 0.35 });
        if (kind === 'bolt' && tick % 2 === 0) this.burst(x, y, { count: 1, texture: 'smoke', color: 0x2a2430, speed: 0.2, gravity: 0, size: 10, life: 260, alpha: 0.5 });
      }, ease.linear)
      .then(() => sprite.destroy());
  }

  /**
   * Ariete de Hierro: the covered ram rolls from the castle to the rival's
   * Wall and swings its iron head twice. `onHit(i)` at each blow; resolves
   * at the second one. Null while loading.
   */
  ram(from: PlayerId, to: PlayerId, o: { height: number; ms: number; onHit: (i: number) => void; onRoll?: () => void }): Promise<void> | null {
    o = { ...o, height: o.height * this.troopScale() };
    const roll = this.units['ariete-rueda'];
    const swing = this.units['ariete-golpe'];
    if (!roll || !swing) return null;
    const dir = this.heading(from, to);
    const w = o.height * roll.aspect;
    const startX = this.frontOf(from, to) - dir * w * 0.2;
    const endX = this.frontOf(to, from) - dir * w * 0.47;
    const y = this.feet(to);
    const rolling = this.actor(roll, from, o.height, dir);
    const HITS = [26, 56];
    let tick = 0;
    o.onRoll?.();
    return this.tweens
      .run(o.ms, (t) => {
        tick++;
        const x = startX + (endX - startX) * (1 - (1 - t) ** 2);
        rolling.show(Math.floor((t * o.ms) / 1000 * 24) % roll.body.length, x, y, Math.min(1, t * 8));
        if (tick % 3 === 0) this.heelDust(x - dir * w * 0.3, y, dir, 1, o.height * 0.3);
      }, ease.linear)
      .then(() => {
        rolling.destroy();
        const hitting = this.actor(swing, from, o.height, dir);
        const frames = swing.body.length;
        const fps = 40;
        return new Promise<void>((resolve) => {
          let hit = 0;
          void this.tweens
            .run((frames / fps) * 1000 + 300, (t) => {
              const elapsed = t * ((frames / fps) * 1000 + 300);
              const f = Math.min(frames - 1, Math.floor((elapsed / 1000) * fps));
              if (hit < HITS.length && f >= HITS[hit]!) {
                o.onHit(hit);
                this.burst(endX + dir * w * 0.5, y - o.height * 0.35, { count: 8, texture: 'rubble', color: this.stoneColors(to), speed: 3, spread: 1.4, angle: -Math.PI / 2 - dir * 0.8, gravity: 0.3, size: 8, life: 1100 });
                if (++hit === HITS.length) resolve();
              }
              const fade = elapsed > (frames / fps) * 1000 ? 1 - (elapsed - (frames / fps) * 1000) / 300 : 1;
              hitting.show(f, endX, y, fade);
            }, ease.linear)
            .then(() => {
              hitting.destroy();
              resolve();
            });
        });
      });
  }

  /**
   * Zapadores: a sapper climbs out of a hole at the foot of the rival's Wall
   * and strikes it twice with the pickaxe. Resolves at the second blow.
   */
  sapper(
    from: PlayerId,
    to: PlayerId,
    o: { height: number; fps: number; onHit: (i: number) => void; name?: UnitSheetName; hits?: number[]; ambush?: boolean },
  ): Promise<void> | null {
    o = { ...o, height: o.height * this.troopScale() };
    const sheet = this.units[o.name ?? 'zapador-pico'];
    if (!sheet) return null;
    const dir = this.heading(from, to);
    const w = o.height * sheet.aspect;
    const x = this.frontOf(to, from) - dir * w * (o.ambush ? 0.62 : 0.47);
    const y = this.feet(to);
    const actor = this.actor(sheet, from, o.height, dir);
    const frames = sheet.body.length;
    const ms = (frames / o.fps) * 1000;
    const HITS = o.hits ?? [9, 39];
    if (o.ambush) {
      // Out of the brush: a burst of leaves and twigs.
      this.burst(x, y - o.height * 0.3, { count: 22, texture: 'rubble', color: [0x4f7a32, 0x6b8f3a, 0x3d5e28, 0x8a9a48], speed: 3.4, spread: Math.PI, angle: -Math.PI / 2, gravity: 0.12, size: 9, life: 1100, wobble: 0.6 });
    } else {
      this.burst(x, y - 6, { count: 8, texture: 'smoke', color: 0x8a7458, speed: 1.6, spread: Math.PI * 0.9, gravity: -0.01, size: o.height * 0.8, life: 900, alpha: 0.55 });
      this.burst(x, y - 4, { count: 10, texture: 'rubble', color: [0x6e5a44, 0x8a7458], speed: 3, spread: 1.6, gravity: 0.3, size: 7, life: 900 });
    }
    return new Promise<void>((resolve) => {
      let hit = 0;
      void this.tweens
        .run(ms, (t) => {
          const f = Math.min(frames - 1, Math.floor(t * frames));
          if (hit < HITS.length && f >= HITS[hit]!) {
            o.onHit(hit);
            const at = o.ambush ? { x: this.frontOf(to, from), y: y - o.height * 0.45 } : { x: x + dir * w * 0.42, y: y - 6 };
            if (o.ambush) this.slash(at.x, at.y, o.height * 0.9);
            this.burst(at.x, at.y, { count: 10, texture: 'rubble', color: this.stoneColors(to), speed: 3.4, spread: 1.6, angle: -Math.PI / 2 - dir * 0.5, gravity: 0.35, size: 8, life: 1000 });
            this.burst(at.x, at.y, { count: 6, texture: 'spark', color: [0xffe7b0, 0xffb060], speed: 4, gravity: 0.1, size: 14, life: 300 });
            if (++hit === HITS.length) resolve();
          }
          // Up out of the ground at the start, back down at the end.
          const rise = Math.min(1, (t * ms) / 220);
          const sink = Math.min(1, ((1 - t) * ms) / 260);
          actor.show(f, x, y + (1 - Math.min(rise, sink)) * o.height * 0.35, Math.min(rise, sink));
        }, ease.linear)
        .then(() => {
          actor.destroy();
          resolve();
        });
    });
  }

  /**
   * Hostigamiento: a light rider gallops out toward the rival and, halfway,
   * hurls a javelin. `onThrow(from)` at the release; resolves when the
   * rider has gone. Null while loading.
   */
  rider(from: PlayerId, to: PlayerId, o: { height: number; ms: number; onThrow: (at: { x: number; y: number }) => void; steps?: () => void }): Promise<void> | null {
    o = { ...o, height: o.height * this.troopScale() };
    const gallop = this.units['jinete-galope'];
    const throwing = this.units['jinete-lanza'];
    if (!gallop || !throwing) return null;
    const dir = this.heading(from, to);
    const w = o.height * gallop.aspect;
    const startX = this.frontOf(from, to) - dir * w * 0.3;
    const endX = this.frontOf(to, from);
    const y = this.feet(from) + 4;
    const actor = this.actor(gallop, from, o.height, dir);
    const thrower = this.actor(throwing, from, o.height, dir);
    thrower.show(0, -9999, -9999, 0);
    const RELEASE = 11;
    const span = (endX - startX) * 0.6;
    const throwMs = (throwing.body.length / 24) * 1000;
    const total = o.ms + throwMs;
    const speed = span / total;
    let thrown = false;
    let tick = 0;
    return this.tweens
      .run(total, (t) => {
        tick++;
        const elapsed = t * total;
        const x = startX + speed * elapsed;
        const alpha = Math.min(1, elapsed / 200, (total - elapsed) / 300);
        if (elapsed < o.ms * 0.55) {
          actor.show(Math.floor((elapsed / 1000) * 24) % gallop.body.length, x, y, alpha);
        } else {
          actor.show(0, x, y, 0);
          const f = Math.min(throwing.body.length - 1, Math.floor(((elapsed - o.ms * 0.55) / 1000) * 24));
          thrower.show(f, x, y, alpha);
          if (!thrown && f >= RELEASE) {
            thrown = true;
            o.onThrow({ x: x + dir * w * 0.1, y: y - o.height * 0.92 });
          }
        }
        if (tick % 3 === 0) this.heelDust(x - dir * w * 0.25, y, dir, alpha, o.height * 0.35);
      }, ease.linear)
      .then(() => {
        actor.destroy();
        thrower.destroy();
        if (!thrown) o.onThrow({ x: endX, y: y - o.height });
      });
  }

  /**
   * Catapulta: the catapult stands in front of the castle, cocked; its arm
   * whips up and over and lets the stone go. `launch` resolves with the
   * stone's point at the release, `done` once the catapult has gone.
   */
  catapult(from: PlayerId, to: PlayerId, o: { height: number }): { launch: Promise<{ x: number; y: number }>; done: Promise<void> } | null {
    o = { ...o, height: o.height * this.troopScale() };
    const kit = this.catapultKit;
    if (!kit) return null;
    const dir = this.heading(from, to);
    const k = o.height / kit.base.height;
    const w = kit.base.width * k;
    const cx = this.frontOf(from, to) + dir * w * 0.62;
    const y = this.feet(from);
    const left = cx - dir * w * 0.5; // the crewman's side
    const base = new Sprite(kit.base);
    const cloth = new Sprite(kit.cloth);
    const arm = new Sprite(kit.arm);
    const stone = new Sprite(kit.stone);
    cloth.tint = this.castles[from]?.banner ?? 0xffffff;
    // Arm behind the frame (the post covers it), stone in its cup.
    for (const s of [arm, stone, base, cloth]) this.fxLayer.addChild(s);
    base.anchor.set(0, 1);
    cloth.anchor.set(0, 1);
    arm.anchor.set(CATAPULT.armPivot.x / kit.arm.width, CATAPULT.armPivot.y / kit.arm.height);
    stone.anchor.set(0.5);
    const pivot = { x: left + dir * CATAPULT.pivotInBase.x * k, y: y - (kit.base.height - CATAPULT.pivotInBase.y) * k };
    // The stone sits in the cup, the arm's far end from the pivot.
    const cup = { x: -(CATAPULT.armPivot.x - CATAPULT.stoneInArm.x) * k, y: CATAPULT.stoneInArm.y * k };
    const place = (angle: number, alpha: number, withStone: boolean): { x: number; y: number } => {
      for (const s of [base, cloth]) {
        s.position.set(left, y);
        s.scale.set(k * dir, k);
        s.alpha = alpha;
      }
      arm.position.set(pivot.x, pivot.y);
      arm.scale.set(k * dir, k);
      arm.rotation = angle * dir;
      arm.alpha = alpha;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const p = { x: pivot.x + dir * (cup.x * c - cup.y * s), y: pivot.y + cup.x * s + cup.y * c };
      stone.position.set(p.x, p.y);
      stone.scale.set(k);
      stone.alpha = withStone ? alpha : 0;
      return p;
    };
    const RELEASE = 0.62;
    const TOP = 1.35;
    let launchAt: (p: { x: number; y: number }) => void = () => {};
    const launch = new Promise<{ x: number; y: number }>((r) => (launchAt = r));
    place(CATAPULT.cocked, 0, true);
    this.burst(cx, y - 4, { count: 6, texture: 'smoke', color: 0xa89070, speed: 1.4, spread: Math.PI * 0.8, gravity: -0.01, size: o.height * 0.6, life: 900, alpha: 0.45 });
    const done = this.tweens
      .run(260, (t) => place(CATAPULT.cocked, t, true), ease.outCubic)
      .then(() => this.tweens.run(220, (t) => place(CATAPULT.cocked + 0.04 * Math.sin(t * Math.PI * 3), 1, true), ease.linear))
      .then(() => {
        let released = false;
        return this.tweens.run(
          240,
          (t) => {
            const angle = CATAPULT.cocked + (TOP - CATAPULT.cocked) * t;
            const p = place(angle, 1, !released);
            if (!released && angle >= RELEASE) {
              released = true;
              launchAt(p);
            }
          },
          ease.inCubic,
        );
      })
      .then(() => {
        // The arm slams the crossbar, the frame jolts, and it bounces back a little.
        this.burst(pivot.x, pivot.y, { count: 6, texture: 'rubble', color: [0x6e4a2c, 0x8a6440], speed: 2, gravity: 0.3, size: 6, life: 700 });
        return this.tweens.run(520, (t) => place(TOP - 0.28 * Math.sin(t * Math.PI) * (1 - t * 0.5), 1, false), ease.linear);
      })
      .then(() => this.tweens.run(420, (t) => place(TOP - 0.14 * (1 - t), 1 - t, false), ease.linear))
      .then(() => {
        for (const s of [arm, stone, base, cloth]) s.destroy();
      });
    return { launch, done };
  }

  /**
   * The hourglass of the card (Reloj de Arena): dark wrought-iron frame with
   * scrollwork and twisted pillars, glowing turquoise sand. It appears high
   * over the keep, turns over in one stroke and pours its sand, wrapped in
   * swirling cyan wisps, sparkles and a few drifting autumn leaves.
   */
  hourglass(player: PlayerId, ms = 2200): Promise<void> {
    const keep = this.anchor(player, 'keep');
    const iron = '#2e2a26';
    const bronze = '#6e5e44';
    const rim = '#f2c66a';
    const sprite = this.takeSprite(
      svgTexture(
        `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="288" viewBox="0 0 96 144" stroke-linejoin="round" stroke-linecap="round">` +
          // Glass and sand (drawn first, the frame goes over it).
          `<path d="M20 26 C20 52 40 62 46 72 C40 82 20 92 20 118 H76 C76 92 56 82 50 72 C56 62 76 52 76 26 Z" fill="#9ff6ff" fill-opacity=".16" stroke="#d8fbff" stroke-opacity=".8" stroke-width="1.2"/>` +
          `<path d="M24 116 C26 100 38 92 48 86 C58 92 70 100 72 116 Z" fill="#33d6e0"/>` +
          `<path d="M30 112 C34 102 42 96 48 92 C54 96 60 102 64 112 Z" fill="#9ffcff" opacity=".75"/>` +
          `<path d="M34 34 H62 C60 44 52 50 48 56 C44 50 36 44 34 34 Z" fill="#33d6e0" opacity=".85"/>` +
          `<path d="M47.3 58 V84" stroke="#bffcff" stroke-width="1.4" opacity=".9"/>` +
          `<path d="M25 30 C26 48 36 58 42 66" fill="none" stroke="#fff" stroke-width="1.6" opacity=".55"/>` +
          // Twisted iron pillars.
          `<path d="M12 24 V120" stroke="${iron}" stroke-width="7"/><path d="M84 24 V120" stroke="${iron}" stroke-width="7"/>` +
          `<path d="M9 32 l6 5 M9 44 l6 5 M9 56 l6 5 M9 68 l6 5 M9 80 l6 5 M9 92 l6 5 M9 104 l6 5" stroke="${bronze}" stroke-width="1.6"/>` +
          `<path d="M81 32 l6 5 M81 44 l6 5 M81 56 l6 5 M81 68 l6 5 M81 80 l6 5 M81 92 l6 5 M81 104 l6 5" stroke="${bronze}" stroke-width="1.6"/>` +
          `<path d="M87 26 V118" stroke="${rim}" stroke-width="1" opacity=".8"/>` +
          // Scrollwork brackets at the four corners.
          `<path d="M16 28 C26 28 30 34 26 40 C23 44 18 40 21 36 M80 28 C70 28 66 34 70 40 C73 44 78 40 75 36 M16 116 C26 116 30 110 26 104 C23 100 18 104 21 108 M80 116 C70 116 66 110 70 104 C73 100 78 104 75 108" fill="none" stroke="${iron}" stroke-width="3.2"/>` +
          `<path d="M16 28 C26 28 30 34 26 40 M80 28 C70 28 66 34 70 40 M16 116 C26 116 30 110 26 104 M80 116 C70 116 66 110 70 104" fill="none" stroke="${bronze}" stroke-width="1"/>` +
          // Heavy round plates, top and bottom, rim-lit in gold.
          `<path d="M4 16 C4 10 92 10 92 16 V24 C92 30 4 30 4 24 Z" fill="${iron}" stroke="#14110e" stroke-width="1.2"/>` +
          `<ellipse cx="48" cy="15" rx="44" ry="5.5" fill="#4a423a" stroke="${bronze}" stroke-width="1.2"/>` +
          `<path d="M8 22 C20 27 76 27 88 22" fill="none" stroke="${bronze}" stroke-width="1.4"/>` +
          `<path d="M4 120 C4 114 92 114 92 120 V128 C92 134 4 134 4 128 Z" fill="${iron}" stroke="#14110e" stroke-width="1.2"/>` +
          `<ellipse cx="48" cy="119" rx="44" ry="5.5" fill="#4a423a" stroke="${bronze}" stroke-width="1.2"/>` +
          `<path d="M8 126 C20 131 76 131 88 126" fill="none" stroke="${bronze}" stroke-width="1.4"/>` +
          `<path d="M60 131 C76 130 88 128 91 124 M62 27 C76 26 88 24 91 20" fill="none" stroke="${rim}" stroke-width="1.4" opacity=".9"/>` +
          `</svg>`,
        192,
        288,
      ),
    );
    if (!sprite) return Promise.resolve();
    sprite.blendMode = 'normal';
    sprite.tint = 0xffffff;
    const cx = keep.x;
    const cy = Math.max(100, keep.y - 130);
    const height = 140;
    const k = height / Math.max(1, sprite.texture.height || 288);
    const halo = this.takeSprite(this.textures.glow);
    if (halo) {
      halo.blendMode = 'add';
      halo.tint = 0x30d8e0;
    }
    const wisps = new Graphics();
    this.fxLayer.addChildAt(wisps, Math.max(0, this.fxLayer.getChildIndex(sprite)));
    const ribbons = Array.from({ length: effectsLow() ? 3 : 6 }, (_, i) => ({ phase: (i / 6) * Math.PI * 2, tilt: (Math.random() - 0.5) * 0.6, width: 1.5 + Math.random() * 2.5, color: [0x5ff2f2, 0x9ffcff, 0x30c8d8][i % 3] }));
    this.flare(cx, cy, 0x40e0e8, 220, 900, 0.45);
    let flipped = false;
    let frame = 0;
    return this.tweens
      .run(
        ms,
        (t) => {
          frame++;
          const appear = Math.min(1, t / 0.14);
          const pop = appear < 1 ? 1 + Math.sin(appear * Math.PI) * 0.12 : 1;
          const fade = t > 0.86 ? (1 - t) / 0.14 : 1;
          const y = cy + Math.sin(t * 5) * 4;
          sprite.scale.set(k * appear * pop);
          sprite.position.set(cx, y);
          // Turns over between 18% and 42%, with a slight overshoot wobble after.
          const turn = Math.min(1, Math.max(0, (t - 0.18) / 0.24));
          const eased = turn < 0.5 ? 2 * turn * turn : 1 - (-2 * turn + 2) ** 2 / 2;
          const wobble = turn >= 1 ? Math.sin((t - 0.42) * 30) * Math.max(0, 0.08 - (t - 0.42) * 0.3) : 0;
          sprite.rotation = Math.PI * eased + wobble;
          sprite.alpha = fade;
          if (halo) {
            halo.position.set(cx, y);
            halo.scale.set((height * 0.9 * appear) / 32);
            halo.alpha = (0.3 + Math.sin(t * 20) * 0.05) * fade;
          }
          // Swirling turquoise wisps around the glass, brighter in front.
          wisps.clear();
          for (const r of ribbons) {
            const spin = t * 9 + r.phase;
            let prevFront: boolean | null = null;
            for (let n = 0; n <= 14; n++) {
              const u = n / 14;
              const a = spin + u * 2.6;
              const rx = height * (0.42 + 0.18 * Math.sin(u * Math.PI));
              const px = cx + Math.cos(a) * rx * appear;
              const py = y + (u - 0.5) * height * 1.25 + Math.sin(a) * 10 + Math.cos(a) * rx * r.tilt;
              const front = Math.sin(a) > 0;
              if (prevFront === null) wisps.moveTo(px, py);
              else {
                wisps.lineTo(px, py);
                if (front !== prevFront || n === 14) {
                  wisps.stroke({ width: r.width * (prevFront ? 1 : 0.6), color: r.color, alpha: (prevFront ? 0.75 : 0.25) * fade * appear * Math.sin(u * Math.PI + 0.2), cap: 'round' });
                  wisps.moveTo(px, py);
                }
              }
              prevFront = front;
            }
          }
          if (turn >= 1 && !flipped) {
            flipped = true;
            this.ring(cx, y, 0x9ffcff, 110, 700, 0.6);
            this.flare(cx, y, 0x9ffcff, 200, 500, 0.6);
            this.burst(cx, y, { count: 18, texture: 'crystal', color: [0x5ff2f2, 0xffffff, 0x9ffcff], speed: 4.5, gravity: 0.02, drag: 0.95, size: 12, life: 800 });
          }
          // Sand pours through the neck once it has turned.
          if (flipped && t < 0.86) {
            this.burst(cx, y - 4, { count: 1, color: [0x9ffcff, 0x5ff2f2], speed: 1.6, angle: Math.PI / 2, spread: 0.06, gravity: 0.05, size: 6, life: 340 });
          }
          if (frame % 2 === 0 && fade > 0.3) {
            this.burst(cx, y, { count: 1, texture: 'crystal', color: [0x9ffcff, 0xffffff, 0x5ff2f2], speed: 0.8, angle: -Math.PI / 2, spread: 2.4, gravity: -0.02, size: 8, life: 1000, area: { w: height * 0.9, h: height * 1.1 } });
          }
          // Golden embers off the bottom rim and a few autumn leaves drifting by.
          if (frame % 5 === 0 && fade > 0.3) {
            this.burst(cx, y + height * 0.46 * (flipped ? -1 : 1), { count: 1, texture: 'spark', color: [0xffd27a, 0xffb43c], speed: 1.2, angle: Math.PI / 2, spread: 1.6, gravity: 0.04, size: 10, life: 500, area: { w: height * 0.6, h: 4 } });
          }
          if (frame % 16 === 0 && fade > 0.5) {
            this.burst(cx + (Math.random() - 0.5) * height * 1.6, y - height * 0.7, { count: 1, texture: 'rubble', color: [0xd08a30, 0xb8642a, 0xe0b050], speed: 0.6, angle: Math.PI / 2, spread: 1.2, gravity: 0.03, size: 9, life: 1600 });
          }
        },
        ease.linear,
      )
      .then(() => {
        this.releaseSprite(sprite);
        if (halo) this.releaseSprite(halo);
        wisps.destroy();
      });
  }

  /** A crescent moon glides down onto the keep and bursts into silver light (Égida Lunar). Resolves on landing. */
  /** A soft ribbon for the fire trails: opaque at the head (u = 0), fading to the tail, soft at the edges. */
  private ribbon(height: number): Texture {
    const key = Math.max(4, Math.round(height));
    const cached = this.ribbons.get(key);
    if (cached) return cached;
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = key;
    const g = c.getContext('2d')!;
    const img = g.createImageData(c.width, c.height);
    for (let y = 0; y < c.height; y++) {
      const v = Math.abs((y + 0.5) / c.height - 0.5) * 2;
      for (let x = 0; x < c.width; x++) {
        const u = x / (c.width - 1);
        // A comet's flame: narrow at the head, flaring wide behind it, torn into tongues at the edge.
        const tongues = 0.12 * Math.sin(u * 31 + v * 3) + 0.08 * Math.sin(u * 57 - v * 5);
        const half = Math.min(1, 0.35 + Math.sqrt(u) * 0.9) + tongues;
        const edge = Math.max(0, Math.min(1, (half - v) / 0.35));
        const a = edge * Math.pow(1 - u, 1.2) * Math.min(1, u * 14 + 0.6);
        const i = (y * c.width + x) * 4;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
        img.data[i + 3] = Math.round(Math.min(1, a * 1.2) * 255);
      }
    }
    g.putImageData(img, 0, 0);
    const tex = Texture.from(c);
    this.ribbons.set(key, tex);
    return tex;
  }

  /**
   * A ball of living fire flying from `start` to `end`, built in layers like card-game VFX:
   * ribbons of flame that ripple behind it, a hot core with a halo, crackling arcs, sparks,
   * embers and smoke shed along the way. Resolves on arrival.
   */
  private fireball(start: { x: number; y: number }, end: { x: number; y: number }, ms: number, o: {
    size: number;
    tail: number;
    /** Ribbon colours from the outside in, the last is the core. */
    flame: number[];
    halo: number;
    sparks: number[];
    smoke: number;
    arcs?: number;
    accel?: number;
  }): Promise<void> {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / len;
    const uy = dy / len;
    const back = Math.atan2(-uy, -ux);
    const N = 22;
    const ropes = o.flame.map((color, li) => {
      const inner = li / Math.max(1, o.flame.length - 1);
      const width = o.size * (3.4 - inner * 2.6);
      const points = Array.from({ length: N }, () => new Point(start.x, start.y));
      const rope = new MeshRope({ texture: this.ribbon(width), points, textureScale: 0 });
      rope.tint = color;
      // The outer flames are painted (they hide what is behind), only the hot core glows.
      rope.blendMode = inner < 0.6 ? 'normal' : 'add';
      rope.alpha = inner < 0.6 ? 0.95 : 0.9;
      this.fxLayer.addChild(rope);
      return { rope, points, length: o.tail * (1 - inner * 0.45), amp: o.size * (0.5 - inner * 0.3), phase: Math.random() * 6, speed: 0.018 + inner * 0.012, freq: 1.6 + inner };
    });
    const halo = new Sprite(this.textures.glow);
    const core = new Sprite(this.textures.glow);
    for (const s of [halo, core]) {
      s.anchor.set(0.5);
      s.blendMode = 'add';
      this.fxLayer.addChild(s);
    }
    halo.tint = o.halo;
    core.tint = 0xffffff;
    const arcs = new Graphics();
    arcs.blendMode = 'add';
    this.fxLayer.addChild(arcs);
    const born = performance.now();
    let frame = 0;
    return this.tweens
      .run(ms, (t) => {
        frame++;
        const e = Math.pow(t, o.accel ?? 1.3);
        const x = start.x + dx * e;
        const y = start.y + dy * e;
        const now = performance.now() - born;
        const grow = Math.min(1, t / 0.18);
        for (const r of ropes) {
          for (let i = 0; i < N; i++) {
            const s = i / (N - 1);
            const d = s * r.length * grow;
            const wave = Math.sin(now * r.speed - s * r.freq * Math.PI * 2 + r.phase) * r.amp * s + Math.sin(now * r.speed * 2.3 - s * 11 + r.phase) * r.amp * 0.35 * s;
            r.points[i]!.set(x - ux * d - uy * wave, y - uy * d + ux * wave);
          }
        }
        const pulse = 1 + Math.sin(now * 0.05) * 0.08 + (Math.random() - 0.5) * 0.12;
        halo.position.set(x, y);
        halo.scale.set(((o.size * 5) / 32) * pulse);
        halo.alpha = 0.4;
        core.position.set(x, y);
        core.scale.set(((o.size * 2) / 32) * pulse);
        if (o.arcs && frame % 3 === 0) {
          arcs.clear();
          for (let a = 0; a < o.arcs; a++) {
            let ang = Math.random() * Math.PI * 2;
            let px = x;
            let py = y;
            arcs.moveTo(px, py);
            for (let j = 0; j < 4; j++) {
              ang += (Math.random() - 0.5) * 1.2;
              const step = o.size * (0.25 + Math.random() * 0.25);
              px += Math.cos(ang) * step;
              py += Math.sin(ang) * step;
              arcs.lineTo(px, py);
            }
          }
          arcs.stroke({ color: 0xbff8ff, width: Math.max(1.2, o.size * 0.05), alpha: 0.9 });
        }
        this.burst(x, y, { count: 2, texture: 'spark', ramp: o.sparks, angle: back, spread: 1.1, speed: 2.6, drag: 0.94, gravity: 0.04, size: o.size * 0.22, life: 520, area: { w: o.size * 0.5, h: o.size * 0.5 } });
        if (frame % 2 === 0) this.burst(x, y, { count: 1, texture: 'ember', color: [0xffa040, 0xff7a30], angle: back, spread: 0.7, speed: 1.6, gravity: 0.06, size: o.size * 0.16, life: 700, flicker: 0.5 });
        if (frame % 3 === 0) {
          const tail = ropes[0]!.points[Math.floor(N * 0.55)]!;
          this.burst(tail.x, tail.y, { count: 1, texture: 'smoke', blend: 'normal', color: o.smoke, alpha: 0.35, grow: 1.025, size: o.size * 0.9, life: 900, speed: 0.3, gravity: -0.01, fadeIn: 0.2 });
        }
      })
      .then(() => {
        for (const r of ropes) r.rope.destroy();
        halo.destroy();
        core.destroy();
        arcs.destroy();
      });
  }

  /** Lluvia de Ascuas: violet fireballs with orange hearts rain over a castle and splash in sparks. */
  emberRain(player: PlayerId, ms = 1600): Promise<void> {
    const keep = this.anchor(player, 'keep');
    const base = this.anchor(player, 'base');
    const w = Math.max(60, this.castles[player].keepWidth);
    const k = this.troopScale();
    const count = 12;
    const falls: Promise<void>[] = [];
    for (let i = 0; i < count; i++) {
      const delay = (i / count) * ms * 0.65 + Math.random() * 80;
      const land = { x: keep.x + (Math.random() - 0.5) * w * 2.4, y: keep.y - 10 + Math.random() * (base.y - keep.y) };
      const top = -30 - Math.random() * 60;
      const from = { x: land.x - (land.y - top) * 0.3, y: top };
      const size = (13 + Math.random() * 9) * k;
      falls.push(
        new Promise<void>((r) => setTimeout(r, delay))
          .then(() =>
            this.fireball(from, land, 560 + Math.random() * 240, {
              size,
              tail: size * 6,
              flame: [0x4a1c8a, 0x9a3fe8, 0xff7a2a, 0xffd27a],
              halo: 0xff7a40,
              sparks: [0xffe0a0, 0xff8a3a, 0xa04fff],
              smoke: 0x2a1840,
              accel: 1.5,
            }),
          )
          .then(() => {
            this.burst(land.x, land.y, { count: 10, texture: 'ember', ramp: [0xffe0a0, 0xff8a3a, 0xa04fff], speed: 2.6, angle: -Math.PI / 2, spread: 1.4, gravity: 0.12, size: size * 0.7, life: 650 });
            this.flare(land.x, land.y, 0xff9a50, size * 9, 320, 0.75);
          }),
      );
    }
    return Promise.all(falls).then(() => undefined);
  }

  /** Cometa del Ocaso: a blue-violet comet with crackling head dives onto `at` and bursts there. */
  comet(from: PlayerId, to: PlayerId, at: { x: number; y: number }, ms = 820): Promise<void> {
    const dir = to > from ? 1 : -1;
    const k = this.troopScale();
    const start = { x: at.x - dir * 560, y: -120 };
    return this.fireball(start, at, ms, {
      size: 40 * k,
      tail: 320 * k,
      flame: [0x2a1470, 0x6a34e0, 0x9a6bff, 0x4fd8ff, 0xe8fdff],
      halo: 0x6fd8ff,
      sparks: [0xffffff, 0x7fe8ff, 0xa06bff],
      smoke: 0x1c1440,
      arcs: 3,
      accel: 1.4,
    }).then(() => {
      this.flare(at.x, at.y, 0xbff8ff, 320 * k, 520, 1);
      this.ring(at.x, at.y, 0x8a6bff, 200 * k, 600, 0.9);
      this.burst(at.x, at.y, { count: 34, texture: 'spark', ramp: [0xffffff, 0x7fe8ff, 0x8a4dff], speed: 6, drag: 0.92, gravity: 0.05, size: 10 * k, life: 800 });
      this.burst(at.x, at.y, { count: 14, texture: 'smoke', blend: 'normal', color: 0x2a1c58, alpha: 0.55, grow: 1.03, speed: 1.6, size: 40 * k, life: 1300, gravity: -0.02 });
    });
  }

  moonfall(player: PlayerId, ms = 900): Promise<void> {
    const keep = this.anchor(player, 'keep');
    const moon = this.takeSprite(
      svgTexture(
        `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64"><path d="M40 4 A28 28 0 1 0 60 44 A22 22 0 1 1 40 4Z" fill="#f2f7ff" stroke="#bcd8ff" stroke-width="1.5"/><circle cx="22" cy="40" r="3" fill="#d6e4f7"/><circle cx="30" cy="52" r="2" fill="#d6e4f7"/><circle cx="16" cy="28" r="2" fill="#d6e4f7"/></svg>`,
        128,
      ),
    );
    const glow = this.takeSprite(this.textures.glow);
    if (!moon) return Promise.resolve();
    moon.blendMode = 'normal';
    moon.tint = 0xffffff;
    if (glow) {
      glow.blendMode = 'add';
      glow.tint = 0xaee8ff;
      glow.alpha = 0.7;
    }
    const start = { x: keep.x + (player === 1 ? -140 : 140), y: -60 };
    const end = { x: keep.x, y: keep.y - 30 };
    const size = 70;
    let frame = 0;
    return this.tweens
      .run(
        ms,
        (t) => {
          frame++;
          const x = start.x + (end.x - start.x) * t;
          const y = start.y + (end.y - start.y) * t;
          const s = size * (0.7 + t * 0.4);
          moon.position.set(x, y);
          moon.scale.set(s / Math.max(1, moon.texture.width || 128));
          moon.rotation = -0.4 + t * 0.4;
          glow?.position.set(x, y);
          glow?.scale.set((s * 3) / 32);
          if (frame % 2 === 0) this.burst(x, y, { count: 2, texture: 'crystal', color: [0xaee8ff, 0xffffff], speed: 0.6, gravity: 0.02, size: 9, life: 700, area: { w: s * 0.6, h: s * 0.6 } });
        },
        ease.inOutCubic,
      )
      .then(() => {
        this.releaseSprite(moon);
        if (glow) this.releaseSprite(glow);
        this.flash(0xdcecff, 0.25, 300);
        this.flare(end.x, end.y, 0xdcecff, 340, 700, 0.8);
        this.ring(end.x, end.y, 0xaee8ff, 260, 900, 0.9);
        this.burst(end.x, end.y, { count: 30, texture: 'crystal', color: [0xaee8ff, 0xffffff, 0xd8c8ff], speed: 5, gravity: 0.02, drag: 0.96, size: 13, life: 900 });
      });
  }

  /**
   * A breath of frost from one castle to another: a cone of icy mist and
   * snowflakes that rolls across the field. Resolves when it reaches the target.
   */
  frostBreath(from: PlayerId, to: PlayerId, power = 1, ms = 950): Promise<void> {
    const src = this.anchor(from, 'keep');
    const dst = this.anchor(to, 'keep');
    const dstBase = this.anchor(to, 'base');
    const target = { x: dst.x, y: (dst.y + dstBase.y) / 2 };
    const mouth = { x: src.x + (dst.x > src.x ? 30 : -30), y: src.y + 10 };
    const dist = Math.hypot(target.x - mouth.x, target.y - mouth.y);
    const angle = Math.atan2(target.y - mouth.y, target.x - mouth.x);
    const travel = 700;
    const speed = (dist / (travel / 16.67)) * 1.05;
    this.flare(mouth.x, mouth.y, 0xbff3ff, 160, 500, 0.7);
    const emit = ms * 0.75;
    let frame = 0;
    const flow = this.tweens.run(
      emit,
      () => {
        frame++;
        this.burst(mouth.x, mouth.y, { count: Math.round(4 * power), texture: 'smoke', color: [0xf0faff, 0xd4f0ff, 0xb8e4f8], speed, angle, spread: 0.26, gravity: 0, drag: 1, size: 56, grow: 1.02, life: travel * 1.1, alpha: 0.85, area: { w: 14, h: 14 } });
        this.burst(mouth.x, mouth.y, { count: Math.round(2 * power), color: [0xbff3ff, 0xffffff], speed, angle, spread: 0.18, gravity: 0, drag: 1, size: 34, life: travel, alpha: 0.6 });
        this.burst(mouth.x, mouth.y, { count: Math.round(2 * power), texture: 'crystal', color: [0xffffff, 0xbff3ff, 0x7fdcf5], speed: speed * 1.05, angle, spread: 0.3, gravity: 0, drag: 1, size: 18, life: travel, area: { w: 8, h: 8 } });
        if (frame % 2 === 0) this.burst(mouth.x, mouth.y, { count: 1, texture: 'spark', color: 0xe6faff, speed: speed * 1.1, angle, spread: 0.12, gravity: 0, drag: 1, size: 22, life: travel * 0.9 });
      },
      ease.linear,
    );
    void flow;
    return new Promise<void>((r) => setTimeout(r, travel)).then(() => {
      this.ring(target.x, target.y, 0xbff3ff, 200, 800, 0.9);
      this.flare(target.x, target.y, 0xdff6ff, 260, 600, 0.6);
      if (power > 1) {
        // Prisión de Hielo: shards of ice burst out of the ground all around.
        for (let i = 0; i < 3; i++) {
          setTimeout(() => this.burst(dstBase.x, dstBase.y - 6, { count: 14, texture: 'crystal', color: [0xbff3ff, 0xffffff, 0x7fdcf5], speed: 6, angle: -Math.PI / 2, spread: 0.9, gravity: 0.18, size: 18, life: 900, area: { w: 200, h: 6 } }), i * 140);
        }
      }
    });
  }

  /**
   * Resources arriving at a castle (Cantera Abierta, Transmutación, Manantial
   * de Maná...): pieces rise from the ground or fall from the sky and drop into
   * the keep with a glint. `transmute`: they start as crystals and turn into
   * what they become halfway. `onFirst` fires when the first one lands.
   */
  gather(player: PlayerId, pieces: Resource[], from: 'ground' | 'sky', onFirst?: () => void, transmute = false, ms = 760): Promise<void> {
    const keep = this.anchor(player, 'keep');
    const base = this.anchor(player, 'base');
    const w = Math.max(50, this.castles[player].keepWidth);
    let landed = false;
    const flights = pieces.map((res, i) => {
      const sprite = this.takeSprite(this.pieceTexture(transmute ? 'mana' : res));
      if (!sprite) return Promise.resolve();
      sprite.blendMode = 'normal';
      sprite.tint = 0xffffff;
      sprite.visible = false;
      const side = (i % 2 ? 1 : -1) * (0.6 + Math.random() * 0.8);
      // From the ground: in the open grass in front of the castle, towards the middle of the field.
      const inward = player === 1 ? -1 : 1;
      const start = from === 'ground' ? { x: base.x + inward * w * (1.6 + i * 0.55) + (Math.random() - 0.5) * 20, y: base.y + 16 } : { x: keep.x + side * w * 1.2, y: Math.max(-30, keep.y - 260 - Math.random() * 60) };
      const end = { x: keep.x + (Math.random() - 0.5) * 24, y: keep.y + 14 };
      const cx = (start.x + end.x) / 2 + (from === 'ground' ? side * 20 : 0);
      const cy = from === 'ground' ? Math.min(start.y, end.y) - 140 - Math.random() * 40 : (start.y + end.y) / 2;
      const glow = res === 'mana' ? 0x7fdcf5 : res === 'acero' ? 0xdfe6ee : 0xe0b25a;
      let swapped = !transmute;
      let frame = 0;
      return new Promise<void>((r) => setTimeout(r, i * (from === 'ground' ? 220 : 110)))
        .then(() => {
          if (from === 'ground') {
            // The ground cracks open and the block heaves out of it before it flies.
            this.shake(2);
            this.groundDust(start.x, start.y, 90, 1.4, 0xa08a6a);
            this.burst(start.x, start.y, { count: 16, texture: 'rubble', color: [0x8a7458, 0x6e5a44, 0xa89070], speed: 3.6, angle: -Math.PI / 2, spread: 1.4, gravity: 0.3, size: 11, life: 1000 });
            this.burst(start.x, start.y, { count: 7, texture: 'smoke', color: [0xa08a6a, 0xc0a880], speed: 1.8, angle: -Math.PI / 2, spread: 1.8, gravity: -0.01, size: 70, life: 1300, alpha: 0.7 });
          }
          sprite.visible = true;
          const flight = from === 'ground' ? ms * 1.35 : ms;
          return this.tweens.run(flight, (t) => {
            frame++;
            // From the ground the block first heaves slowly out of the earth, shaking, then flies.
            const heave = from === 'ground' ? 0.32 : 0;
            let x: number;
            let y: number;
            let rise = 1;
            if (t < heave) {
              const u = t / heave;
              rise = 0.35 + 0.65 * u;
              x = start.x + Math.sin(u * 40) * 2;
              y = start.y - 34 * u * u;
              if (frame % 2 === 0) this.burst(start.x, start.y, { count: 2, texture: 'rubble', color: [0x8a7458, 0x6e5a44, 0xa89070], speed: 2.4, angle: -Math.PI / 2, spread: 1.6, gravity: 0.3, size: 7, life: 700 });
            } else {
              const u = (t - heave) / (1 - heave);
              const sx = start.x;
              const sy = start.y - 34;
              x = (1 - u) ** 2 * sx + 2 * (1 - u) * u * cx + u * u * end.x;
              y = (1 - u) ** 2 * sy + 2 * (1 - u) * u * cy + u * u * end.y;
              sprite.rotation += 0.1;
            }
            sprite.position.set(x, y);
            sprite.scale.set((40 * rise * (1 - Math.max(0, t - heave) * 0.4)) / Math.max(1, sprite.texture.width));
            if (!swapped && t > 0.45) {
              swapped = true;
              sprite.texture = this.pieceTexture(res);
              this.flare(x, y, 0xc9a8ff, 110, 360, 0.9);
              this.burst(x, y, { count: 8, texture: 'spark', color: [0xc9a8ff, 0xffffff, glow], speed: 3, gravity: 0, size: 14, life: 400 });
            }
            if (frame % 3 === 0) this.burst(x, y, { count: 1, color: swapped ? glow : 0x7fdcf5, speed: 0.3, gravity: 0, size: 10, life: 320 });
          }, from === 'ground' ? ease.inOutCubic : ease.inCubic);
        })
        .then(() => {
          this.releaseSprite(sprite);
          this.flare(end.x, end.y, glow, 90, 320, 0.8);
          this.burst(end.x, end.y, { count: 6, texture: 'spark', color: [glow, 0xffffff], speed: 3, gravity: 0.08, size: 14, life: 380 });
          if (!landed) {
            landed = true;
            onFirst?.();
          }
        });
    });
    return Promise.all(flights).then(() => {
      if (!landed) onFirst?.();
    });
  }

  /** A quick blade slash across a point: a bright streak and sparks (Espía en la Corte). */
  slash(x: number, y: number, size = 120): void {
    const g = new Graphics();
    this.fxLayer.addChild(g);
    const a = { x: x - size * 0.5, y: y - size * 0.45 };
    const b = { x: x + size * 0.5, y: y + size * 0.45 };
    void this.tweens
      .run(
        260,
        (t) => {
          g.clear();
          const ex = a.x + (b.x - a.x) * Math.min(1, t * 1.6);
          const ey = a.y + (b.y - a.y) * Math.min(1, t * 1.6);
          const sx = a.x + (b.x - a.x) * Math.max(0, t * 1.6 - 0.6);
          const sy = a.y + (b.y - a.y) * Math.max(0, t * 1.6 - 0.6);
          g.moveTo(sx, sy).lineTo(ex, ey).stroke({ width: 9, color: 0xc9a8ff, alpha: 0.35 * (1 - t), cap: 'round' });
          g.moveTo(sx, sy).lineTo(ex, ey).stroke({ width: 3, color: 0xffffff, alpha: 1 - t * 0.6, cap: 'round' });
        },
        ease.outCubic,
      )
      .then(() => g.destroy());
    this.burst(x, y, { count: 14, texture: 'spark', color: [0xffffff, 0xc9a8ff], speed: 5, angle: Math.atan2(b.y - a.y, b.x - a.x), spread: 1, gravity: 0.1, size: 16, life: 420 });
  }

  /** A rocket that bursts into coloured sparks (victory). */
  firework(x: number, y: number, colors: number[]): void {
    const startY = this.groundY;
    const rocket = this.takeSprite(this.textures.glow);
    if (!rocket) return;
    rocket.tint = 0xfff0c0;
    rocket.blendMode = 'add';
    rocket.scale.set(0.5);
    rocket.position.set(x, startY);
    void this.tweens
      .run(
        700,
        (t) => {
          rocket.position.set(x + Math.sin(t * 6) * 6, startY + (y - startY) * t);
          this.burst(rocket.x, rocket.y, { count: 1, texture: 'spark', color: 0xffd080, speed: 0.6, angle: Math.PI / 2, spread: 0.3, gravity: 0.02, size: 14, life: 300 });
        },
        ease.outCubic,
      )
      .then(() => {
        this.releaseSprite(rocket);
        this.flare(x, y, colors[0], 180, 400, 0.8);
        this.burst(x, y, { count: 44, texture: 'spark', color: colors, speed: 6, gravity: 0.06, drag: 0.96, size: 22, life: 1400, colorTo: 0x402010 });
        this.burst(x, y, { count: 16, color: colors, speed: 3, gravity: 0.04, size: 12, life: 1800 });
      });
  }

  private update(dt: number): void {
    const step = dt / 16.67;
    this.monitorFrames(dt);
    const calm = settings.get().reducedMotion;
    for (const castle of this.castles) castle.tick(dt, calm);
    if (this.skyTile.visible && !calm) {
      const span = this.skyTile.texture.width * this.skyTile.tileScale.x;
      this.skyTile.tilePosition.x = (this.skyTile.tilePosition.x - (SKY_DRIFT * dt) / 1000) % span;
    }
    if (this.paintedSky.visible && !calm) {
      this.skySway.time = (this.skySway.time + dt) % SKY_SWAY_MS;
      const swing = Math.sin((this.skySway.time / SKY_SWAY_MS) * Math.PI * 2) * 0.45;
      this.paintedSky.x = this.skySway.x + swing * this.skySway.room;
    }
    // Clouds drift with the wind the flags stream in.
    for (const [i, cloud] of this.clouds.entries()) {
      cloud.x += WIND * (0.06 + i * 0.02) * step;
      if (cloud.x - cloud.width / 2 > this.width) cloud.x = -cloud.width / 2;
      else if (cloud.x + cloud.width / 2 < 0) cloud.x = this.width + cloud.width / 2;
    }
    // Particles.
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.releaseSprite(p.sprite);
        this.particles[i] = this.particles[this.particles.length - 1];
        this.particles.pop();
        continue;
      }
      p.vx *= p.drag;
      p.vy = p.vy * p.drag + p.gravity * step;
      p.sprite.x += p.vx * step;
      p.sprite.y += p.vy * step;
      const age = p.maxLife - p.life;
      if (p.wobble) p.sprite.x += Math.sin(age * p.wobbleFreq + p.wobblePhase) * p.wobble * step;
      if (p.wind) p.sprite.x += p.wind * WIND * step * Math.min(1, age / 600);
      if (p.floor && p.sprite.y > p.floorY && p.gravity > 0) {
        // Bounce, tumble a little less each time, then settle on the grass.
        p.sprite.y = p.floorY;
        if (Math.abs(p.vy) < 1.2) {
          p.vy = 0;
          p.gravity = 0;
          p.vx *= 0.5;
          p.spin = 0;
        } else {
          p.vy *= -0.32;
          p.vx *= 0.6;
          p.spin *= 0.5;
        }
      }
      if (p.floor && p.gravity === 0) p.vx *= 0.85;
      const k = p.life / p.maxLife;
      const t = 1 - k;
      let alpha = p.alpha * Math.min(1, k * 1.6);
      if (p.fadeIn) alpha *= Math.min(1, t / p.fadeIn);
      if (p.flicker) alpha *= 1 - p.flicker * Math.random();
      p.sprite.alpha = alpha;
      if (p.ramp) p.sprite.tint = rampColor(p.ramp, t);
      else if (p.colorTo !== null) p.sprite.tint = lerpColor(p.colorFrom, p.colorTo, t);
      if (p.upright) {
        // A flame licks up fast, then dies down as it rises and cools; it
        // leans with its drift and stretches as it climbs.
        const m = t < 0.12 ? 0.35 + (0.65 * t) / 0.12 : 1 - 0.75 * ((t - 0.12) / 0.88) ** 1.2;
        const sway = Math.sin(age * p.wobbleFreq + p.wobblePhase) * p.wobble;
        p.sprite.rotation = Math.max(-0.6, Math.min(0.6, (p.vx + sway) * 0.14));
        const rise = Math.min(0.5, Math.abs(p.vy) * 0.12);
        p.sprite.scale.set(p.baseScale * m * (1 - rise * 0.3), p.baseScale * m * (1 + rise));
      } else if (p.curve === 'pop') {
        p.sprite.rotation += p.spin * step;
        p.sprite.scale.set(p.baseScale * Math.sin(Math.PI * Math.min(1, t)) ** 0.7);
      } else if (p.stretch) {
        const speed = Math.hypot(p.vx, p.vy);
        p.sprite.rotation = Math.atan2(p.vy, p.vx);
        p.baseScale *= p.grow;
        p.sprite.scale.set(p.baseScale * Math.min(2.4, 0.7 + speed * 0.2), p.baseScale);
      } else {
        p.sprite.rotation += p.spin * step;
        p.baseScale = Math.min(p.maxScale, p.baseScale * p.grow ** step);
        p.sprite.scale.set(p.baseScale);
      }
    }
    // Rings, flares and rays.
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i];
      f.life -= dt;
      if (f.life <= 0) {
        this.releaseSprite(f.sprite);
        this.flashes.splice(i, 1);
        continue;
      }
      const t = 1 - f.life / f.maxLife;
      const e = 1 - (1 - t) ** 3;
      f.sprite.scale.set(f.from + (f.to - f.from) * e);
      f.sprite.alpha = f.alpha * (t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85);
      f.sprite.rotation += f.spin * dt;
    }
    this.updateAuras(dt);
    this.updateWeather(dt);
    // Camera shake: smooth noise scaled by trauma squared.
    let wx = 0;
    let wy = 0;
    if (this.trauma > 0.001) {
      this.shakeTime += dt * 0.045;
      const amount = this.trauma * this.trauma * 26;
      const n = (a: number, b: number): number => Math.sin(this.shakeTime * a + b) * 0.6 + Math.sin(this.shakeTime * a * 2.3 + b * 1.7) * 0.4;
      wx = n(1.9, 0.3) * amount;
      wy = n(2.3, 4.1) * amount * 0.8;
      this.trauma = Math.max(0, this.trauma - dt * 0.0016);
    } else {
      this.trauma = 0;
    }
    const q = this.tremorState;
    if (q) {
      q.left -= dt;
      q.t += dt;
      if (q.left <= 0) this.tremorState = null;
      else {
        // Swells in over the first fifth, fades over the rest; two close
        // frequencies beat against each other like a real rumble.
        const p = 1 - q.left / q.total;
        const env = Math.min(1, p / 0.2) * (1 - Math.max(0, (p - 0.2) / 0.8)) ** 1.5;
        const t = q.t * 0.001;
        wy += (Math.sin(t * 2 * Math.PI * 9) * 0.6 + Math.sin(t * 2 * Math.PI * 13.7 + 1.3) * 0.4) * q.amp * env;
        wx += Math.sin(t * 2 * Math.PI * 7.3 + 0.7) * q.amp * 0.45 * env;
      }
    }
    if (wx || wy || this.world.x || this.world.y) this.world.position.set(wx, wy);
  }

  /** Drops to low effects for the visit if frames keep running long. */
  private monitorFrames(dt: number): void {
    if (dt > 26 && dt < 250) this.slowFrames = Math.min(240, this.slowFrames + 1);
    else this.slowFrames = Math.max(0, this.slowFrames - 0.5);
    if (this.slowFrames > 150 && reportSlowFrames()) this.slowFrames = 0;
  }

  /** Flames, frost and danger smoke on the castles. */
  private updateAuras(dt: number): void {
    if (settings.get().reducedMotion) return;
    for (let player = 0; player < this.count; player++) {
      if (this.offField.has(player)) continue;
      const aura = this.auras[player]!;
      const dome = this.castles[player].dome;
      if (!aura.burn && !aura.danger && !aura.frost && !dome) continue;
      aura.timer += dt;
      if (aura.timer < (effectsLow() ? 100 : 50)) continue;
      aura.timer = 0;
      const castle = this.castles[player];
      if (dome && Math.random() < 0.4) {
        // Arcane motes drift up inside the dome and runes spark on its ring.
        const t = Math.random() * Math.PI * 2;
        const onRing = Math.random() < 0.4;
        const x = dome.cx + this.world.x + (onRing ? Math.cos(t) * dome.rx * 0.98 : (Math.random() - 0.5) * dome.rx * 1.4);
        const y = dome.gy + this.world.y + (onRing ? Math.sin(t) * dome.rx * 0.09 : -Math.random() * dome.ry * 0.5);
        this.burst(x, y, { count: 1, texture: onRing ? 'glow' : 'crystal', color: [0xb48cff, 0x7fd6ff, 0xe4f8ff], speed: onRing ? 0.8 : 0.4, angle: -Math.PI / 2, spread: 0.3, gravity: -0.01, size: onRing ? 9 : 8, life: onRing ? 900 : 2200, alpha: 0.85 });
      }
      if (!aura.burn && !aura.danger && !aura.frost) continue;
      const keep = this.anchor(player, 'keep');
      const w = castle.keepWidth;
      if (aura.burn) this.burnTick(player, aura.burn);
      if (aura.frost) this.frostTick(player);
      if (aura.danger && !aura.burn && Math.random() < 0.25 && !effectsLow()) {
        this.burst(keep.x, keep.y + w * 0.4, { count: 1, texture: 'smoke', color: 0x3a3532, speed: 0.6, angle: -Math.PI / 2 + 0.2, spread: 0.4, gravity: -0.015, size: 30, life: 2200, alpha: 0.4 * aura.danger, area: { w: w * 0.6, h: 4 } });
      }
    }
  }

  /**
   * One beat of a burning castle: fires that stay put on the Keep and its
   * towers (one more per turn of Burn left), each a stack of licking flames
   * with a white-hot heart, a flickering glow on the stones, embers spiralling
   * up and a column of smoke, lit from below, that the wind carries away.
   */
  private burnTick(player: PlayerId, burn: number): void {
    const castle = this.castles[player];
    const keep = this.anchor(player, 'keep');
    const w = castle.keepWidth;
    const low = effectsLow();
    const spots: { x: number; y: number; width: number }[] = [{ x: keep.x, y: keep.y + w * 0.55, width: w }];
    for (const t of this.towerTops(player).slice(1)) spots.push({ x: t.x, y: t.y + t.width * 0.75, width: t.width });
    if (castle.wall > 2) {
      const wall = this.anchor(player, 'wall');
      spots.push({ x: wall.x, y: wall.y + 4, width: w * 0.9 });
    }
    const fires = Math.min(spots.length, 1 + Math.min(burn, 4));
    const heat = Math.min(burn, 4) / 4;
    for (let i = 0; i < fires; i++) {
      const s = spots[i]!;
      // The Keep burns hardest; the others take turns so the field stays light.
      if (i > 0 && Math.random() < (low ? 0.6 : 0.35)) continue;
      const size = Math.min(70, s.width * (0.42 + heat * 0.18)) * (i === 0 ? 1 : 0.8);
      // Outer flames: deep orange going to red and soot.
      this.burst(s.x, s.y, { count: i === 0 && !low ? 3 : 1, texture: 'flame', ramp: [0xffb347, 0xff7a1a, 0xc8300a, 0x2a0500], speed: 1.1, angle: -Math.PI / 2, spread: 0.35, gravity: -0.045, size, life: 760, alpha: 0.85, area: { w: s.width * 0.75, h: 4 } });
      // The hot heart: smaller, yellow-white, short-lived.
      if (Math.random() < 0.7) this.burst(s.x, s.y + 3, { count: 1, texture: 'flame', ramp: [0xfff2c4, 0xffd060, 0xff8a20, 0x401000], speed: 0.6, angle: -Math.PI / 2, spread: 0.2, gravity: -0.03, size: size * 0.6, life: 440, alpha: 0.8, area: { w: s.width * 0.45, h: 2 } });
      if (Math.random() < 0.35) this.burst(s.x, s.y - size * 0.25, { count: 1, texture: 'glow', color: 0xff7a24, speed: 0, gravity: 0, size: s.width * (2.4 + heat), life: 260, alpha: 0.22, grow: 1 });
      if (Math.random() < (low ? 0.15 : 0.3)) {
        this.burst(s.x, s.y - size * 0.4, { count: 1, texture: 'ember', ramp: [0xfff0b0, 0xffa030, 0xd83a08, 0x400800], speed: 2.4, angle: -Math.PI / 2, spread: 0.9, gravity: -0.025, size: 5 + Math.random() * 3, life: 1900, area: { w: s.width * 0.6, h: 6 }, wobble: 0.7, wind: 0.5, drag: 0.975 });
      }
      if (!low && Math.random() < 0.4) {
        this.burst(s.x, s.y - size * 0.7, { count: 1, texture: 'smoke', ramp: [0x7a5034, 0x3a302a, 0x4a4642], speed: 1.1, angle: -Math.PI / 2, spread: 0.35, gravity: -0.02, size: s.width * 0.8, life: 2800, alpha: 0.5, wind: 0.7, area: { w: s.width * 0.4, h: 4 } });
      }
    }
  }

  /**
   * One beat of a frozen castle: glints of light running over the ice, cold
   * vapour sliding off the battlements and pooling in a mist at its foot,
   * and a few frost crystals drifting down.
   */
  private frostTick(player: PlayerId): void {
    const castle = this.castles[player];
    const keep = this.anchor(player, 'keep');
    const base = this.anchor(player, 'base');
    const w = castle.keepWidth;
    const low = effectsLow();
    const tall = Math.max(10, base.y - keep.y);
    if (Math.random() < 0.3) {
      const x = keep.x + (Math.random() - 0.5) * w * 2.2;
      const y = keep.y + Math.random() * tall * 0.9;
      this.burst(x, y, { count: 1, texture: 'glint', color: [0xffffff, 0xd8f6ff], speed: 0, gravity: 0, size: 14 + Math.random() * 14, life: 650, alpha: 0.95, spin: 0.03 });
    }
    if (!low && Math.random() < 0.22) {
      this.burst(base.x, base.y - 6, { count: 1, texture: 'smoke', color: 0xe4f6ff, speed: 0.45, angle: Math.random() < 0.5 ? 0 : Math.PI, spread: 0.5, gravity: 0.002, size: w * 1.2, life: 3600, alpha: 0.24, fadeIn: 0.35, grow: 1.008, area: { w: w * 2.6, h: 8 } });
    }
    if (!low && Math.random() < 0.18) {
      const tops = this.towerTops(player);
      const t = tops[(Math.random() * tops.length) | 0];
      if (t) this.burst(t.x, t.y + t.width * 0.6, { count: 1, texture: 'smoke', color: 0xf0faff, speed: 0.2, angle: Math.PI / 2, spread: 0.6, gravity: 0.008, size: t.width * 0.6, life: 2200, alpha: 0.2, fadeIn: 0.3, area: { w: t.width * 0.8, h: 4 } });
    }
    if (Math.random() < 0.25) {
      // Fine frost motes drifting down and twinkling.
      this.burst(keep.x, keep.y + tall * 0.4, { count: 1, texture: 'ember', color: [0xffffff, 0xdff6ff], speed: 0.25, angle: Math.PI / 2, spread: 1, gravity: 0.005, size: 4 + Math.random() * 3, life: 2800, alpha: 0.9, area: { w: w * 2.4, h: tall * 0.9 }, wobble: 0.35, flicker: 0.3 });
    }
  }

  private updateWeather(dt: number): void {
    const kind = this.mood.weather;
    // Consoles skip the event weather (Terremoto dust, Ocaso embers...): their
    // browser has little to spare, and the tab froze when it arrived.
    if (kind === 'none' || settings.get().reducedMotion || consoleBrowser()) return;
    if (kind === 'rain') {
      // Now and then, lightning over the hills and a roll of thunder.
      this.lightningTimer -= dt;
      if (this.lightningTimer <= 0) {
        this.lightningTimer = 5000 + Math.random() * 9000;
        const x = this.width * (0.15 + Math.random() * 0.7);
        this.lightning({ x: x + (Math.random() - 0.5) * 80, y: -10 }, { x, y: this.groundY - this.height * (0.1 + Math.random() * 0.15) }, 0xcfe0ff, 300);
        this.flash(0xdfe8ff, 0.22, 260);
        setTimeout(() => this.onAmbient?.('thunder'), 250 + Math.random() * 600);
      }
    }
    // Half as much weather on low effects. After a long stall (a slow frame,
    // a tab in the background) it does not try to catch up all at once.
    this.weatherTimer = Math.min(this.weatherTimer + dt * (effectsLow() ? 0.5 : 1), 1000);
    const every = kind === 'rain' ? 14 : kind === 'snow' ? 60 : 120;
    while (this.weatherTimer > every) {
      this.weatherTimer -= every;
      const x = Math.random() * this.width;
      switch (kind) {
        case 'rain':
          this.burst(x, -10, { count: 1, texture: 'spark', color: 0x9fb4d8, speed: 14, angle: Math.PI / 2 + 0.15, spread: 0.05, gravity: 0.3, size: 16, life: 1400, blend: 'normal', alpha: 0.6, grow: 1 });
          break;
        case 'snow':
          this.burst(x, -10, { count: 1, texture: 'crystal', color: 0xffffff, speed: 1.2, angle: Math.PI / 2, spread: 0.6, gravity: 0.005, size: 9, life: 9000, blend: 'normal', alpha: 0.85 });
          break;
        case 'embers':
          this.burst(x, this.groundY, { count: 1, color: 0xc77dff, speed: 1, angle: -Math.PI / 2, spread: 0.6, gravity: -0.004, size: 9, life: 4000 });
          break;
        case 'leaves':
          this.burst(x, -10, { count: 1, color: [0xe0a040, 0xc06a2a, 0xd8c060], speed: 1.4, angle: Math.PI / 2 + 0.4, spread: 0.6, gravity: 0.006, size: 8, life: 8000, blend: 'normal' });
          break;
        case 'dust':
          if (effectsLow()) break;
          this.burst(x, this.groundY - Math.random() * 30, { count: 1, texture: 'smoke', color: 0xc8a070, speed: 0.8, angle: 0, spread: 0.6, gravity: -0.002, size: 50, life: 3000, alpha: 0.6, grow: 1.004 });
          break;
      }
    }
  }
}
