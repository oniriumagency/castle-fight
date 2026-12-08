import { Application, Assets, Container, Graphics, Rectangle, Sprite, Texture, TilingSprite } from 'pixi.js';
import { DEFAULT_RULES, type PlayerId } from '@cardcraft-castles/engine';
import { consoleBrowser, density, effectsLow, particleBudget, reportSlowFrames } from '../app/quality';
import { settings } from '../app/settings';
import { artUrl } from '../ui/assets';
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

  constructor(private readonly app: Application) {
    this.tweens = new Tweens(app.ticker);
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
    if (this.trauma > 0.001) {
      this.shakeTime += dt * 0.045;
      const amount = this.trauma * this.trauma * 26;
      const n = (a: number, b: number): number => Math.sin(this.shakeTime * a + b) * 0.6 + Math.sin(this.shakeTime * a * 2.3 + b * 1.7) * 0.4;
      this.world.position.set(n(1.9, 0.3) * amount, n(2.3, 4.1) * amount * 0.8);
      this.trauma = Math.max(0, this.trauma - dt * 0.0016);
    } else if (this.world.x || this.world.y) {
      this.world.position.set(0, 0);
      this.trauma = 0;
    }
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
