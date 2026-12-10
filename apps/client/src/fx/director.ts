import type { BattleEventId, GameEvent, HeroId, PlayerId, Resource, School } from '@cardcraft-castles/engine';
import { getCard } from '@cardcraft-castles/engine';
import { animScale, settings } from '../app/settings';
import { effectsLow } from '../app/quality';
import type { Battlefield, ProjectileStyle } from '../scene/battlefield';
import { TREBUCHET_SLING } from '../scene/battlefield';
import { heroColor, skyFor } from '../ui/theme';
import { audio, FOOTSTEPS, type Cue } from './audio';

/**
 * VFX and sound director: what the battlefield and the speakers do for each
 * game event. The board's animator calls these in event order and waits for
 * the returned promise, so making an effect longer or richer only means
 * editing this file. Interface changes (numbers, cards, panels) stay in the
 * board; this file only touches the Pixi scene and audio.
 */

export interface FxContext {
  field: Battlefield;
  /** Castle index on screen for a seat: 0 left (the player), 1 right, 2 middle (free-for-all). */
  side(seat: PlayerId): number;
  /** Floating text over the scene, in CSS px. */
  float(text: string, x: number, y: number, kind: 'damage' | 'build' | 'blocked' | 'info'): void;
  /**
   * Queues a castle's motion (scaffold, rising, falling) behind that castle's
   * earlier motion and lets the game move on without waiting for it. Without
   * it the motion is awaited.
   */
  settle?(side: number, run: () => Promise<void>): void;
}

/** Runs a castle's motion: queued behind the game when the board allows it, awaited otherwise. */
function settle(ctx: FxContext, side: number, run: () => Promise<void>): Promise<void> {
  if (!ctx.settle) return run();
  ctx.settle(side, run);
  return Promise.resolve();
}

const ms = (base: number): number => base * animScale();
const wait = (base: number): Promise<void> => new Promise((r) => setTimeout(r, ms(base)));

const DAMAGE_COLOR = { normal: 0xffa040, piercing: 0xc77dff, wallOnly: 0xffd27a } as const;
export const SCHOOL_COLOR: Record<School, number> = { construccion: 0xf0b850, asalto: 0xff6a50, arcano: 0x7fd6f2 };
const RARITY_COLOR = { comun: 0xfff0d0, rara: 0x7fc4ff, epica: 0xb06cff, legendaria: 0xffb52e, divina: 0x9ff3ff } as const;

/** Colours of the big entrance of a legendary (gold and fire) and of a Divine card (white light and sky blue). */
interface EntrancePalette {
  rays: number;
  flare: number;
  flash: number;
  ring: number;
  ring2: number;
  sparks: number[];
  flameFrom: number;
  flameTo: number;
  fountain: number[];
  glow: number[];
  twinkle: number[];
}
const LEGENDARY_PALETTE: EntrancePalette = {
  rays: RARITY_COLOR.legendaria,
  flare: 0xffe080,
  flash: 0xffc060,
  ring: 0xffd27a,
  ring2: 0xfff1c0,
  sparks: [0xffe066, 0xff9a1f, 0xffffff],
  flameFrom: 0xffe080,
  flameTo: 0xff4a00,
  fountain: [0xffe066, 0xffd27a, 0xfff4d0],
  glow: [0xffd27a, 0xffb43c, 0xfff1c0],
  twinkle: [0xffffff, 0xffe066],
};
const DIVINE_PALETTE: EntrancePalette = {
  rays: RARITY_COLOR.divina,
  flare: 0xf4feff,
  flash: 0xd8fbff,
  ring: 0xbff8ff,
  ring2: 0xffffff,
  sparks: [0xffffff, 0x9ff3ff, 0xffe9a8],
  flameFrom: 0xffffff,
  flameTo: 0x6fd8ff,
  fountain: [0xffffff, 0xbff8ff, 0xfff4d0],
  glow: [0xbff8ff, 0x7fe0ff, 0xffffff],
  twinkle: [0xffffff, 0xbff8ff],
};
const SCHOOL_CUE: Record<School, Cue> = { construccion: 'playConstruccion', asalto: 'playAsalto', arcano: 'playArcano' };

/** Cards whose attack looks like something specific. */
const CARD_STYLE: Record<string, ProjectileStyle | 'lightning'> = {
  escaramuza: 'arrows',
  'doble-salva': 'arrows',
  'saetas-negras': 'arrows',
  hostigamiento: 'arrows',
  emboscada: 'arrows',
  'balista-de-asedio': 'bolt',
  'carga-de-lanceros': 'charge',
  'carga-de-caballeria': 'charge',
  'hueste-imparable': 'charge',
  'ariete-de-hierro': 'charge',
  zapadores: 'charge',
  catapulta: 'boulder',
  'trabuquete-colosal': 'boulder',
  'torre-de-asedio': 'boulder',
  sabotaje: 'fire',
  'chispa-arcana': 'bolt',
  'rayo-bifurcado': 'lightning',
  'tormenta-de-ceniza': 'fire',
  'cometa-del-ocaso': 'comet',
};

const HERO_CUE: Record<string, Cue> = {
  arquitecta: 'ultArquitecta',
  mariscal: 'ultMariscal',
  hechicera: 'ultHechicera',
  alquimista: 'ultAlquimista',
  saboteadora: 'ultSaboteadora',
  guardian: 'ultGuardian',
};

const EVENT_CUE: Record<string, Cue> = {
  tormenta: 'eventTormenta',
  terremoto: 'eventTerremoto',
  eclipse: 'eventEclipse',
  mercado: 'eventMercado',
  cosecha: 'eventCosecha',
  tregua: 'eventTregua',
};

type Damage = Extract<GameEvent, { type: 'damage' }>;
type ResourcesChanged = Extract<GameEvent, { type: 'resourcesChanged' }>;

const RESOURCES: Resource[] = ['piedra', 'acero', 'mana'];

/** Pieces to show for a gain: one per 1-2 points, at most 4 of each. */
function gainedPieces(delta: Partial<Record<Resource, number>>): Resource[] {
  const out: Resource[] = [];
  for (const res of RESOURCES) {
    const got = delta[res] ?? 0;
    for (let i = 0; i < Math.min(4, Math.ceil(got / 1.5)); i++) out.push(res);
  }
  return out;
}

/** Cards whose resources arrive with a look of their own, and from where. */
const GAIN_LOOK: Record<string, { from: 'ground' | 'sky'; transmute?: boolean }> = {
  'cantera-abierta': { from: 'ground' },
  transmutacion: { from: 'sky', transmute: true },
  'manantial-de-mana': { from: 'sky' },
  disipar: { from: 'sky' },
};

/** Tunic colour of each trade's worker (Motín). */
const TUNIC: Record<Resource, string> = { piedra: '#c98a3a', acero: '#7d8a9a', mana: '#3f7fc0' };
/** The worker of each resource's trade (Motín). */
const WORKER = { piedra: 'cantero', acero: 'herrero', mana: 'arcanista' } as const;

/** Pieces to show for a loss: one per 1-2 points, at least one of each resource lost, at most 5 each. */
function piecesFor(delta: Partial<Record<Resource, number>>): Resource[] {
  const out: Resource[] = [];
  for (const res of RESOURCES) {
    const lost = -(delta[res] ?? 0);
    for (let i = 0; i < Math.min(5, Math.ceil(lost / 1.5)); i++) out.push(res);
  }
  // Mixed, so the funnel carries a bit of everything at once.
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
type Point = { x: number; y: number };

/** The card being resolved, so its attacks can look like it. */
let currentCard: string | null = null;
/** Seat of the last ultimate, for its projectile colour. */
let ultimateHero: HeroId | null = null;

/** Stereo position of each castle on screen: left, right, middle. */
const SIDE_PAN = [-0.55, 0.55, 0.1];
const pan = (ctx: FxContext, seat: PlayerId): number => SIDE_PAN[ctx.side(seat)] ?? 0;

function attackStyle(e: Damage): ProjectileStyle | 'lightning' | 'flames' {
  if (e.cause === 'burn') return 'flames';
  if (e.cause === 'ultimate') return 'orb';
  if (currentCard) {
    const special = CARD_STYLE[currentCard];
    if (special) return special;
    try {
      const school = getCard(currentCard).school;
      if (school === 'arcano') return e.kind === 'piercing' ? 'bolt' : 'fire';
    } catch {
      // Unknown card: default below.
    }
  }
  return e.kind === 'piercing' ? 'bolt' : 'boulder';
}

/** Dust, debris, sparks and a shockwave where a hit lands. */
function impact(field: Battlefield, at: Point, lost: number, color: number, style: string, stones?: number[]): void {
  const big = lost >= 12;
  const fiery = style === 'fire' || style === 'comet' || style === 'orb';
  // A white-hot instant at the point of contact, then the coloured bloom.
  field.flare(at.x, at.y, 0xffffff, 70 + lost * 3, 160, 0.9);
  field.flare(at.x, at.y, color, 140 + lost * 8, 380, 0.8);
  field.ring(at.x, at.y, color, 50 + lost * 5, 520, 0.8);
  field.burst(at.x, at.y, { count: 6 + lost, texture: 'rubble', color: stones, speed: 4 + lost * 0.15, spread: Math.PI * 1.3, gravity: 0.35, size: 11, life: 2200 });
  field.burst(at.x, at.y, { count: 10 + lost, texture: 'spark', color: [0xffe7b0, color], speed: 5 + lost * 0.1, gravity: 0.12, size: 20, life: 520 });
  // Stone dust: lit where it bursts, greying as it spreads and drifts off.
  field.burst(at.x, at.y, { count: 3 + Math.round(lost / 4), texture: 'smoke', ramp: [0xd2bc98, 0x9c8a72, 0x7a7064], speed: 1.6, gravity: -0.01, size: 44 + lost * 1.5, life: 1700, alpha: 0.5, wind: 0.3 });
  if (style === 'bolt' || style === 'lightning') {
    field.burst(at.x, at.y, { count: 12, texture: 'crystal', color: [0xd9a8ff, 0xffffff, color], speed: 4, gravity: 0.05, size: 14, life: 800 });
    field.burst(at.x, at.y, { count: 6, texture: 'glint', color: [0xe8d4ff, 0xffffff], speed: 2.5, gravity: 0, size: 26, life: 500 });
  }
  if (fiery) fireball(field, at, 1 + lost / 20);
  if (style === 'frost') iceShatter(field, at, 1 + lost / 20);
  if (big) field.burst(at.x, at.y + 40, { count: 8, texture: 'smoke', ramp: [0x8a7660, 0x5c5246, 0x4a4440], speed: 2.2, gravity: -0.015, size: 90, life: 2400, alpha: 0.55, wind: 0.4 });
}

/**
 * What a struck stone wall does after the blow, since it does not move: grit
 * and small stones keep trickling down its face from the hole for a moment,
 * and a curtain of stone dust slides down and settles at its foot.
 */
function aftermath(field: Battlefield, at: Point, groundY: number, lost: number, stones?: number[]): void {
  if (lost <= 0) return;
  const drops = Math.min(7, 2 + Math.round(lost / 3));
  for (let i = 0; i < drops; i++) {
    setTimeout(
      () => field.burst(at.x + (Math.random() - 0.5) * 18, at.y + 6 + Math.random() * 10, { count: 2 + Math.round(Math.random() * 2), texture: 'rubble', color: stones, speed: 0.4, angle: Math.PI / 2, spread: 0.5, gravity: 0.28, size: 4 + Math.random() * 3, life: 1300 }),
      140 + i * (110 + Math.random() * 90),
    );
  }
  // Dust pouring out of the hole, heavier than air: it sinks along the wall.
  field.burst(at.x, at.y + 8, { count: 2 + Math.round(lost / 6), texture: 'smoke', ramp: [0xc8b498, 0x9c8a72], speed: 0.5, angle: Math.PI / 2, spread: 0.6, gravity: 0.012, size: 30 + lost, life: 1600, alpha: 0.35, fadeIn: 0.2, wind: 0.15 });
  if (lost >= 6 && !effectsLow()) {
    const fall = Math.max(0, groundY - at.y);
    setTimeout(() => field.burst(at.x, groundY - 4, { count: 3, texture: 'smoke', color: 0xa89878, speed: 0.9, angle: -Math.PI / 2, spread: 2.6, gravity: -0.004, size: 50 + lost * 1.5, life: 1500, alpha: 0.35, area: { w: 40, h: 6 } }), Math.min(700, 250 + fall * 1.2));
  }
}

const FIRE_RAMP = [0xfff2c4, 0xffb446, 0xff5a12, 0x2a0500];
const EMBER_RAMP = [0xfff0b0, 0xffa030, 0xc8340a, 0x300600];
const SOOT_RAMP = [0x6e4a30, 0x332b26, 0x4a4642];

/**
 * A fireball bursting: a ball of flame swelling out and rolling upward,
 * embers flung in arcs and falling, and a cloud of soot climbing away on
 * the wind. `power` scales it (1 for a normal hit).
 */
function fireball(field: Battlefield, at: Point, power = 1): void {
  const k = Math.min(2, power);
  field.flare(at.x, at.y, 0xff8a2a, 200 * k, 560, 0.85);
  field.ring(at.x, at.y, 0xffa040, 90 * k, 420, 0.5);
  field.burst(at.x, at.y, { count: Math.round(16 * k), texture: 'flame', ramp: FIRE_RAMP, speed: 3.4 * k, gravity: -0.07, drag: 0.9, size: 36 * Math.sqrt(k), life: 760, alpha: 0.9 });
  field.burst(at.x, at.y, { count: Math.round(8 * k), texture: 'flame', ramp: [0xffffff, 0xffe39a, 0xff9a2a, 0x401000], speed: 1.4, gravity: -0.05, drag: 0.9, size: 30 * Math.sqrt(k), life: 460 });
  field.burst(at.x, at.y, { count: Math.round(18 * k), texture: 'ember', ramp: EMBER_RAMP, speed: 6.5, angle: -Math.PI / 2, spread: Math.PI * 1.6, gravity: 0.13, drag: 0.975, size: 6, life: 1500, flicker: 0.5 });
  if (!effectsLow()) field.burst(at.x, at.y - 20, { count: Math.round(4 * k), texture: 'smoke', ramp: SOOT_RAMP, speed: 2, angle: -Math.PI / 2, spread: 1.8, gravity: -0.03, size: 56 * Math.sqrt(k), life: 2400, alpha: 0.38, fadeIn: 0.25, wind: 0.8, area: { w: 60, h: 20 } });
}

/**
 * Ice bursting: a cold white flash, faceted shards flung out that tumble
 * and fall to the grass, glints in the air and a puff of frosty mist that
 * sinks as it spreads.
 */
function iceShatter(field: Battlefield, at: Point, power = 1): void {
  const k = Math.min(2, power);
  field.flare(at.x, at.y, 0xe6f8ff, 120 * k, 360, 0.75);
  field.ring(at.x, at.y, 0xbff3ff, 70 * k, 480, 0.5);
  field.burst(at.x, at.y, { count: Math.round(18 * k), texture: 'shard', color: 0xffffff, speed: 5.5, angle: -Math.PI / 2, spread: Math.PI * 1.7, gravity: 0.26, drag: 0.98, size: 24, life: 1800, blend: 'normal' });
  field.burst(at.x, at.y, { count: Math.round(12 * k), texture: 'ember', color: [0xffffff, 0xcff2ff], speed: 3.5, gravity: 0.03, size: 5, life: 900, flicker: 0.3 });
  field.burst(at.x, at.y, { count: Math.round(7 * k), texture: 'glint', color: [0xffffff, 0xcff6ff], speed: 2, gravity: 0, size: 30, life: 600, area: { w: 70, h: 50 } });
  if (!effectsLow()) field.burst(at.x, at.y, { count: Math.round(6 * k), texture: 'smoke', color: 0xe8f8ff, speed: 1.4, gravity: 0.006, size: 60, life: 2000, alpha: 0.3, fadeIn: 0.2, grow: 1.008 });
}

/**
 * A fire catching on a castle: a rush of flame up its face with a hot glow,
 * a fountain of embers that the wind takes, and the first black smoke.
 */
function ignite(field: Battlefield, at: Point): void {
  field.flare(at.x, at.y, 0xff7a20, 220, 600, 0.6);
  field.ring(at.x, at.y, 0xff8a30, 100, 560, 0.35);
  field.burst(at.x, at.y + 10, { count: 26, texture: 'flame', ramp: FIRE_RAMP, speed: 2.6, angle: -Math.PI / 2, spread: 0.9, gravity: -0.07, size: 36, life: 950, alpha: 0.9, area: { w: 70, h: 30 } });
  field.burst(at.x, at.y + 10, { count: 24, texture: 'ember', ramp: EMBER_RAMP, speed: 4, angle: -Math.PI / 2, spread: 1.5, gravity: -0.01, drag: 0.97, size: 6, life: 1900, wobble: 0.6, wind: 0.5 });
  if (!effectsLow()) field.burst(at.x, at.y - 30, { count: 6, texture: 'smoke', ramp: SOOT_RAMP, speed: 1.4, angle: -Math.PI / 2, spread: 0.7, gravity: -0.03, size: 70, life: 2800, alpha: 0.5, fadeIn: 0.2, wind: 0.6, area: { w: 50, h: 10 } });
}

/** Recorded sounds cut from the troops' own videos (`public/sfx/`). */
const SOLDIER_STEPS = [1, 2, 3, 4].map((i) => `paso-soldado-${i}`);

/** Doble Salva's archer, kept between its two shots. */
let archer: { card: string | null; shots: Promise<Point>[]; next: number } | null = null;

/**
 * Attack cards with troops or engines of their own (cut from generated
 * videos): they walk, ride or shoot at the rival, and the promise resolves
 * when the blow lands. Null when the card has none, or its sprites are
 * still loading: then the card throws its usual projectile.
 */
function troopAttack(e: Damage, ctx: FxContext, at: Point): Promise<void> | null {
  if (e.cause !== 'card' || !currentCard || settings.get().reducedMotion) return null;
  const field = ctx.field;
  const from = ctx.side(e.source);
  const to = ctx.side(e.target);
  if (from === to) return null;
  const src = pan(ctx, e.source);
  const dst = pan(ctx, e.target);
  const mid = (src + dst) / 2;
  let step = 0;
  const footstep = (gain: number): (() => void) => () =>
    audio.sample(SOLDIER_STEPS[step++ % SOLDIER_STEPS.length]!, { pan: mid, gain, rate: 0.94 + Math.random() * 0.12 });
  switch (currentCard) {
    case 'escaramuza': {
      const run = field.troops(from, to, 'escaramuza-carrera', { count: 3, height: 64, fps: 24, ms: ms(1100), steps: [5, 17], onStep: footstep(0.5) });
      if (run) audio.sample('escaramuza-carrera', { pan: mid, gain: 0.5 });
      return run;
    }
    case 'carga-de-lanceros': {
      const run = field.troops(from, to, 'lancero-carrera', { count: 4, height: 70, fps: 24, ms: ms(1150), steps: [7, 22], onStep: footstep(0.55) });
      if (run) audio.sample('lanceros-carga', { pan: mid, gain: 0.6 });
      return run;
    }
    case 'carga-de-caballeria': {
      const run = field.troops(from, to, 'caballero-galope', { count: 3, height: 92, fps: 26, ms: ms(950) });
      if (run) audio.sample('galope', { pan: mid, gain: 0.75 });
      return run;
    }
    case 'ariete-de-hierro':
      return field.ram(from, to, {
        height: 96,
        ms: ms(1300),
        onRoll: () => audio.sample('ariete-rueda', { pan: mid, gain: 0.9 }),
        onHit: (i) => {
          audio.sample(`ariete-golpe-${i + 1}`, { pan: dst, gain: 0.7 });
        },
      });
    case 'zapadores':
      return field.sapper(from, to, { height: 70, fps: 30, onHit: (i) => audio.sample(`pico-${i + 1}`, { pan: dst, gain: 0.7 }) });
    case 'hostigamiento': {
      let landed: () => void = () => {};
      const hit = new Promise<void>((r) => (landed = r));
      const ride = field.rider(from, to, {
        height: 88,
        ms: ms(1100),
        onThrow: (p) => {
          audio.sample('jabalina', { pan: mid, gain: 0.6 });
          void field.missile(p, at, 'javelin', ms(420), Math.min(90, Math.abs(at.x - p.x) * 0.18)).then(landed);
        },
      });
      if (!ride) return null;
      audio.sample('galope', { pan: src, gain: 0.5 });
      return hit;
    }
    case 'doble-salva': {
      if (!archer || archer.card !== currentCard || archer.next >= archer.shots.length) {
        const play = field.shooter(from, to, 'arquero-salva', { height: 76, fps: 24, releases: [15, 57], tip: { x: 0.78, y: 0.2 } });
        if (!play) return null;
        archer = { card: currentCard, shots: play.shots, next: 0 };
      }
      const shot = archer.shots[archer.next]!;
      const n = archer.next++;
      return shot.then((p) => {
        audio.sample(`arco-${n + 1}`, { pan: src, gain: 0.6 });
        return field.missile(p, at, 'arrow', ms(700), Math.min(260, Math.abs(at.x - p.x) * 0.38));
      });
    }
    case 'saetas-negras': {
      const play = field.shooter(from, to, 'ballestero-disparo', { height: 72, fps: 24, releases: [18], tip: { x: 0.97, y: 0.28 } });
      if (!play) return null;
      return play.shots[0]!.then((p) => {
        audio.sample('ballesta', { pan: src, gain: 0.65 });
        return field.missile(p, at, 'bolt', ms(340), Math.min(40, Math.abs(at.x - p.x) * 0.05));
      });
    }
    case 'catapulta': {
      const play = field.catapult(from, to, { height: 104 });
      if (!play) return null;
      audio.sample('catapulta', { pan: src, gain: 0.7, delay: ms(380) });
      return play.launch.then((p) => field.missile(p, at, 'stone', ms(760), Math.min(320, Math.abs(at.x - p.x) * 0.45)));
    }
    case 'trabuquete-colosal': {
      const play = field.shooter(from, to, 'trabuquete-disparo', { height: 230, fps: 24, releases: [29], tip: { x: 0.57, y: 0.03 }, carry: { ...TREBUCHET_SLING, size: 0.2, sling: 0.32 } });
      if (!play) return null;
      audio.sample('trabuquete', { pan: src, gain: 0.9, delay: ms(150) });
      return play.shots[0]!.then((p) => {
        // The stone leaves the sling along its swing, then falls on the castle.
        const speed = Math.hypot(p.vx ?? 0, p.vy ?? -1) || 1;
        const reach = Math.hypot(at.x - p.x, at.y - p.y) * 0.5;
        const ctrl = { x: p.x + ((p.vx ?? 0) / speed) * reach, y: p.y + ((p.vy ?? -1) / speed) * reach };
        // It flies on at the speed the sling gave it (a quadratic curve starts at 2·reach/time).
        const flight = Math.max(700, Math.min(1400, (2 * reach) / Math.max(0.2, speed)));
        return field.missile(p, at, 'stone', ms(flight), 0, (0.2 * 230 * (248 / 220)) / 30, ctrl);
      });
    }
    case 'emboscada': {
      const fight = field.sapper(from, to, {
        name: 'emboscada-tajo',
        height: 118,
        fps: 30,
        hits: [12, 36],
        ambush: true,
        onHit: (i) => audio.sample(`emboscada-tajo-${i + 1}`, { pan: dst, gain: 0.8 }),
      });
      if (fight) audio.sample('emboscada-grito', { pan: dst, gain: 0.7 });
      return fight;
    }
    case 'balista-de-asedio': {
      const play = field.shooter(from, to, 'balista-disparo', { height: 124, fps: 24, releases: [24], tip: { x: 0.96, y: 0.18 } });
      if (!play) return null;
      return play.shots[0]!.then((p) => {
        audio.sample('balista', { pan: src, gain: 0.8 });
        return field.missile(p, at, 'spear', ms(300), Math.min(30, Math.abs(at.x - p.x) * 0.04));
      });
    }
    case 'cometa-del-ocaso': {
      audio.sample('cometa', { pan: dst, gain: 1.2 });
      return field.comet(from, to, at, ms(820));
    }
    default:
      return null;
  }
}

/** The card being resolved is a legendary. */
function legendaryNow(): boolean {
  if (currentCard === null) return false;
  const rarity = getCard(currentCard).rarity;
  return rarity === 'legendaria' || rarity === 'divina';
}

/** Castles already wrapped in holy fire by the current card (once per castle). */
const blessed = new Set<string>();

/**
 * A legendary card that strengthens a castle wraps it in sacred fire: gold
 * and orange flames that rise without burning, a warm column of light and
 * embers floating up for a moment.
 */
function holyFire(seat: PlayerId, ctx: FxContext): void {
  const key = `${currentCard}:${seat}`;
  if (blessed.has(key)) return;
  blessed.add(key);
  const field = ctx.field;
  const side = ctx.side(seat);
  const base = field.anchor(side, 'base');
  const keep = field.anchor(side, 'keep');
  const height = Math.max(80, base.y - keep.y);
  audio.play('ultimateReady', 0.6, { pan: pan(ctx, seat), gain: 0.8 });
  field.rays(keep.x, keep.y + height * 0.3, 0xffb43c, 520, 2000, 0.4);
  field.flare(keep.x, keep.y + height * 0.4, 0xffa23a, 300, 1200, 0.3);
  field.ring(base.x, base.y - 10, 0xffc65a, 200, 1000, 0.6);
  const wave = (i: number): void => {
    field.burst(base.x, base.y - 8, { count: 14, texture: 'flame', color: [0xffc24a, 0xffa030], colorTo: 0xff4a10, speed: 2.4, angle: -Math.PI / 2, spread: 0.3, gravity: -0.07, size: 26, life: 1000, alpha: 0.7, area: { w: 180, h: 12 } });
    field.burst(base.x, base.y - height * 0.4, { count: 8, texture: 'glow', color: [0xffc65a, 0xffe07a], speed: 1.2, angle: -Math.PI / 2, spread: 1, gravity: -0.05, size: 14, life: 1400, alpha: 0.8, area: { w: 170, h: height * 0.8 } });
    if (i === 1) field.burst(keep.x, keep.y, { count: 16, texture: 'spark', color: [0xffe066, 0xffb43c], speed: 5, gravity: 0.05, drag: 0.95, size: 16, life: 700 });
  };
  for (let i = 0; i < 5; i++) setTimeout(() => wave(i), ms(i * 220));
}

/** Waves of the hero's light around a castle whose ultimate was just fired (~2.4 s, does not block). */
function castleGlow(side: PlayerId, color: number, light: number, ctx: FxContext): void {
  const field = ctx.field;
  const base = field.anchor(side, 'base');
  const keep = field.anchor(side, 'keep');
  const height = Math.max(80, base.y - keep.y);
  field.flare(keep.x, keep.y + height * 0.45, light, 340, 2400, 0.25);
  field.ring(base.x, base.y - 10, light, 230, 1100, 0.7);
  const wave = (i: number): void => {
    field.flare(keep.x, keep.y + height * 0.4, i % 2 ? 0xffd27a : light, 260, 700, 0.25);
    field.burst(base.x, base.y - 8, { count: 12, texture: 'flame', color: [light, 0xffd27a], colorTo: color, speed: 2.6, angle: -Math.PI / 2, spread: 0.3, gravity: -0.07, size: 26, life: 1000, alpha: 0.65, area: { w: 180, h: 12 } });
    field.burst(base.x, base.y - height * 0.45, { count: 10, texture: 'glow', color: [light, 0xffffff, 0xffe07a], speed: 1.3, angle: -Math.PI / 2, spread: 1, gravity: -0.05, size: 14, life: 1400, alpha: 0.85, area: { w: 170, h: height * 0.9 } });
  };
  for (let i = 0; i < 7; i++) setTimeout(() => wave(i), ms(i * 300));
}

export const fx = {
  /** A new turn: forget the last card. */
  turnStarted(mine: boolean, local: boolean): void {
    currentCard = null;
    audio.play(mine || local ? 'yourTurn' : 'theirTurn');
  },

  /** The card leaves the hand. */
  cardLaunched(): void {
    audio.play('cardPlay');
  },

  /** The card lands big in the middle of the table (`at` in CSS px). */
  cardLanded(cardId: string, at: Point, combo: boolean, ctx: FxContext): Promise<void> {
    currentCard = cardId;
    blessed.clear();
    archer = null;
    const card = getCard(cardId);
    const color = SCHOOL_COLOR[card.school];
    const field = ctx.field;
    audio.play(SCHOOL_CUE[card.school]);
    field.flare(at.x, at.y, color, 380, 520, 0.4);
    field.ring(at.x, at.y, color, 150, 600, 0.6);
    field.burst(at.x, at.y, { count: 16, texture: card.school === 'arcano' ? 'crystal' : 'spark', color: [color, 0xffffff], speed: 5, gravity: 0.02, drag: 0.95, size: 16, life: 700, area: { w: 140, h: 200 } });
    if (combo) {
      audio.play('combo', 0.5, { delay: 120 });
      field.ring(at.x, at.y, 0x7ff0ff, 200, 700, 0.8);
    }
    switch (card.rarity) {
      case 'rara':
        audio.play('rarityRara', 0.5, { delay: 60 });
        field.burst(at.x, at.y, { count: 14, texture: 'crystal', color: RARITY_COLOR.rara, speed: 2, gravity: -0.02, size: 12, life: 1100, area: { w: 180, h: 240 } });
        return wait(0);
      case 'epica':
        audio.play('rarityEpica');
        field.ring(at.x, at.y, RARITY_COLOR.epica, 220, 800, 0.8);
        field.burst(at.x, at.y, { count: 30, color: [RARITY_COLOR.epica, 0xe0c0ff], speed: 3, gravity: -0.03, size: 14, life: 1300, area: { w: 200, h: 260 } });
        return wait(150);
      case 'legendaria':
      case 'divina': {
        // Divine cards: the legendary show in heavenly white and sky blue, a little bigger.
        const divine = card.rarity === 'divina';
        const P = divine ? DIVINE_PALETTE : LEGENDARY_PALETTE;
        if (divine) audio.play('conquestBig', 0.6, { delay: 120 });
        audio.play('rarityLegendaria');
        audio.duck(0.35, divine ? 2400 : 1800);
        field.rays(at.x, at.y, P.rays, 720, 1900, 0.5);
        field.flare(at.x, at.y, P.flare, 560, 900, 0.55);
        field.flash(P.flash, 0.28, 600);
        field.ring(at.x, at.y, P.ring, 260, 900, 0.9);
        field.shake(divine ? 9 : 6);
        field.burst(at.x, at.y, { count: 50, texture: 'spark', color: P.sparks, speed: 8, gravity: 0.06, drag: 0.95, size: 26, life: 1300 });
        field.burst(at.x, at.y, { count: 30, texture: 'flame', color: P.flameFrom, colorTo: P.flameTo, speed: 1.5, gravity: -0.05, size: 26, life: 1200, area: { w: 220, h: 300 } });
        // A second wave: a fountain of gold and embers drifting up for a while.
        field.ring(at.x, at.y, P.ring2, 420, 1200, 0.6);
        field.burst(at.x, at.y, { count: 40, color: P.fountain, speed: 5, angle: -Math.PI / 2, spread: 1.2, gravity: 0.08, drag: 0.97, size: 14, life: 1700, area: { w: 120, h: 40 } });
        for (let i = 1; i <= 3; i++) {
          setTimeout(() => {
            field.burst(at.x, at.y + 60, { count: 14, texture: 'glow', color: P.glow, speed: 1.4, angle: -Math.PI / 2, spread: 1.6, gravity: -0.05, size: 18, life: 1500, area: { w: 320, h: 200 } });
            field.burst(at.x, at.y, { count: 10, texture: 'spark', color: P.twinkle, speed: 6, gravity: 0.05, drag: 0.95, size: 18, life: 800 });
          }, ms(i * 260));
        }
        return wait(450);
      }
      default:
        return wait(0);
    }
  },

  /** `shieldLeft`: Shield charges after this hit (a blocked hit lowers the dome once it lands). */
  async damage(e: Damage, ctx: FxContext, heights: { keep: number; wall: number }, shieldLeft?: number): Promise<void> {
    const field = ctx.field;
    const target = ctx.side(e.target);
    const from = ctx.side(e.source);
    const aimAt = e.kind === 'piercing' || e.wallLoss === 0 ? 'keep' : 'wall';
    let at = (e.blocked && field.domePoint(target, from)) || field.anchor(target, aimAt);
    // Saetas Negras shoot almost flat: the bolt goes through the Keep low down, not at its top.
    if (!e.blocked && e.cause === 'card' && (currentCard === 'saetas-negras' || currentCard === 'balista-de-asedio')) {
      const base = field.anchor(target, 'base');
      at = { x: at.x, y: base.y - (base.y - at.y) * 0.45 };
    }
    const style = attackStyle(e);
    const color = e.cause === 'ultimate' && ultimateHero ? heroColor(ultimateHero) | 0x303030 : DAMAGE_COLOR[e.kind];
    const p = pan(ctx, e.target);
    if (style === 'flames') {
      audio.play('burn', 0.5, { pan: p });
      field.flare(at.x, at.y, 0xff7a20, 160, 420, 0.6);
      field.burst(at.x, at.y, { count: 16, texture: 'flame', ramp: FIRE_RAMP, speed: 2.2, angle: -Math.PI / 2, spread: 0.8, gravity: -0.06, size: 30, life: 850, alpha: 0.9, area: { w: 40, h: 10 } });
      field.burst(at.x, at.y, { count: 10, texture: 'ember', ramp: EMBER_RAMP, speed: 3, angle: -Math.PI / 2, spread: 1.2, gravity: -0.01, size: 5, life: 1500, wind: 0.5 });
    } else if (style === 'lightning') {
      audio.play('launchArcane', 0.5, { pan: p });
      await wait(140);
      field.lightning({ x: at.x + (Math.random() - 0.5) * 120, y: -20 }, at, 0xd9b8ff, 420);
      field.flash(0xe8dcff, 0.35, 260);
      audio.play('thunder', 0.5, { pan: p, gain: 0.8 });
    } else {
      const troop = troopAttack(e, ctx, at);
      if (troop) await troop;
      else await projectileAttack(style);
    }
    async function projectileAttack(style: ProjectileStyle): Promise<void> {
      const physical = style === 'boulder' || style === 'arrows' || style === 'charge';
      audio.play(physical ? 'launch' : 'launchArcane', 0.5, { pan: pan(ctx, e.source) });
      const flight = style === 'charge' ? 620 : style === 'bolt' ? 380 : style === 'comet' ? 560 : 500;
      await field.projectile(field.anchor(from, style === 'charge' ? 'base' : 'keep'), at, color, ms(flight), style);
    }
    if (e.blocked) {
      audio.play('blocked', 0.5, { pan: p });
      field.shieldHit(target);
      field.ring(at.x, at.y, 0xaee8ff, 120, 600, 1);
      field.ring(at.x, at.y, 0xc9a8ff, 70, 450, 0.8);
      field.flare(at.x, at.y, 0xc9e8ff, 110, 380, 0.5);
      field.burst(at.x, at.y, { count: 26, texture: 'crystal', color: [0xaee8ff, 0xd8c8ff, 0xffffff], speed: 5, gravity: 0, size: 12, life: 650 });
      field.burst(at.x, at.y, { count: 12, texture: 'spark', color: [0xffffff, 0xaee8ff], speed: 6, gravity: 0.05, size: 18, life: 400 });
      if (shieldLeft !== undefined) {
        if (shieldLeft === 0) field.shatterShield(target);
        field.setShield(target, shieldLeft);
      }
      ctx.float('✦', at.x, at.y - 20, 'blocked');
      await wait(380);
      return;
    }
    const lost = e.wallLoss + e.keepLoss;
    const big = lost >= 12;
    const fell = e.keepLoss > 0 && heights.keep <= 0;
    if (style !== 'flames') {
      audio.play(big ? 'hitBig' : e.kind === 'piercing' ? 'pierce' : 'hit', Math.min(1, lost / 14), { pan: p });
      if (e.kind === 'piercing' && big) audio.play('pierce', 0.5, { pan: p, gain: 0.7 });
      impact(field, at, lost, color, style, field.stoneColors(target));
      if (!fell) {
        if (e.wallLoss > 0) field.crumble(target, 'wall', e.wallLoss);
        if (e.keepLoss > 0) field.crumble(target, 'keep', e.keepLoss);
        const kind = style === 'fire' || style === 'comet' || style === 'orb' ? 'scorch' : e.kind === 'piercing' || big ? 'holes' : 'cracks';
        if (e.keepLoss > 0) field.scar(target, 'keep', kind);
        if (e.wallLoss > 0) field.scar(target, 'wall', kind);
      }
      aftermath(field, at, field.anchor(target, 'base').y, lost, field.stoneColors(target));
      // The camera feels heavy blows (the whole view moves together); the castle itself never budges.
      if (lost >= 8) field.shake(Math.min(12, lost * 0.5));
      field.hitCastle(target, e.kind === 'piercing' ? 0xd0a0ff : 0xff9a7a, Math.min(1.5, lost / 10));
      if (big) {
        field.flash(0xffe0b0, 0.22, 240);
        audio.duck(0.55, 900);
      }
    } else if (lost > 0) {
      field.burst(at.x, at.y, { count: 6 + lost, texture: 'rubble', color: field.stoneColors(target), speed: 3, gravity: 0.35, size: 8, life: 1600 });
      field.hitCastle(target, 0xff7a30, 0.3);
      field.scar(target, e.keepLoss > 0 ? 'keep' : 'wall', 'scorch');
    }
    if (lost > 0) ctx.float(`−${lost}`, at.x, at.y - 10, 'damage');
    if (fell) {
      audio.play('keepFall', 0.5, { pan: p, delay: 200 });
      field.collapse(target);
      field.shake(12);
    }
    await settle(ctx, target, () => field.animateCastle(target, heights.keep, heights.wall, ms(fell ? 900 : 420)));
  },

  /**
   * Resources torn from a castle by a card, with a look of their own: Drenaje
   * is a whirlwind that sucks up stone, swords and crystals; a steal carries
   * them through the air into the thief's keep. `apply` updates the numbers
   * when the pieces leave. Returns null when the loss has no special look.
   */
  resourcesTaken(e: ResourcesChanged, ctx: FxContext, apply: () => void): Promise<void> | null {
    if (settings.get().reducedMotion) return null;
    const look = GAIN_LOOK[e.reason.id];
    if (look && e.from === undefined && (e.reason.kind === 'card' || e.reason.kind === 'enchantment')) {
      const gained = gainedPieces(e.delta);
      if (gained.length) {
        audio.play(look.transmute ? 'enchant' : 'resource', 0.5, { pan: pan(ctx, e.player) });
        return ctx.field.gather(ctx.side(e.player), gained, look.from, apply, look.transmute, ms(760));
      }
    }
    const pieces = piecesFor(e.delta);
    if (!pieces.length) return null;
    const side = ctx.side(e.player);
    const p = pan(ctx, e.player);
    const card = e.reason.kind === 'card' ? e.reason.id : null;
    if (card === 'drenaje' || (card === 'espejismo' && currentCard === 'drenaje')) {
      audio.play('tornado', 0.5, { pan: p });
      ctx.field.shake(4);
      ctx.field.hitCastle(side, 0x9a7ad0, 0.4);
      return ctx.field.vortex(side, pieces, apply, ms(2600));
    }
    if (e.to !== undefined) {
      audio.play('steal', 0.5, { pan: p });
      return ctx.field.carry(side, ctx.side(e.to), pieces, apply, () => audio.play('resource', 0.5, { pan: pan(ctx, e.to!) }), ms(820));
    }
    return null;
  },

  /** The card being resolved (for the board's own card-specific touches). */
  cardInPlay(): string | null {
    return currentCard;
  },

  /** Motín: a worker of the trade that was lost storms out of the castle with a torch. */
  workerLost(seat: PlayerId, res: Resource, ctx: FxContext): Promise<void> | null {
    if (settings.get().reducedMotion || currentCard !== 'motin') return null;
    audio.play('mutiny', 0.5, { pan: pan(ctx, seat) });
    let step = 0;
    const where = pan(ctx, seat);
    const steps = FOOTSTEPS[WORKER[res]];
    return ctx.field.runaway(ctx.side(seat), res, TUNIC[res], ms(1500), () => {
      audio.sample(steps[step++ % steps.length]!, { pan: where, gain: 0.55, rate: 0.96 + Math.random() * 0.08 });
    });
  },

  /** Aliento de Escarcha, Prisión de Hielo: a breath of frost rolls from the caster to the target, once per card and target. */
  async frostBreath(from: PlayerId, to: PlayerId, ctx: FxContext): Promise<void> {
    if (settings.get().reducedMotion || from === to) return;
    const key = `frost:${currentCard}:${to}`;
    if (blessed.has(key)) return;
    blessed.add(key);
    audio.play('frostBreath', 0.5, { pan: pan(ctx, to) });
    await ctx.field.frostBreath(ctx.side(from), ctx.side(to), currentCard === 'prision-de-hielo' ? 1.6 : 1, ms(950));
  },

  /** A card of the rival's torn from their hand by a card: slashed (spy) or burnt (scrolls). Returns the look, if any. */
  discardLook(): 'slash' | 'burn' | null {
    if (currentCard === 'espia-en-la-corte') return 'slash';
    if (currentCard === 'quema-de-pergaminos') return 'burn';
    return null;
  },

  slashAt(x: number, y: number, size: number, ctx: FxContext): void {
    audio.play('slash');
    ctx.field.slash(x, y, size);
  },

  /** One beat of flames over a burning card (CSS px). */
  burnAt(x: number, y: number, w: number, h: number, ctx: FxContext, first = false): void {
    if (first) audio.play('burn', 0.5, { gain: 0.8 });
    ctx.field.burst(x, y + h * 0.3, { count: 5, texture: 'flame', color: 0xffe080, colorTo: 0xff2a00, speed: 1.6, angle: -Math.PI / 2, spread: 0.6, gravity: -0.06, size: 26, life: 600, area: { w: w * 0.9, h: h * 0.4 } });
    ctx.field.burst(x, y, { count: 2, color: [0xffa040, 0xffe080], speed: 1.4, angle: -Math.PI / 2, spread: 1.2, gravity: -0.02, size: 6, life: 900, area: { w, h } });
    ctx.field.burst(x, y - h * 0.3, { count: 1, texture: 'smoke', color: 0x3a3028, speed: 0.8, angle: -Math.PI / 2, spread: 0.5, gravity: -0.02, size: 40, life: 1000, alpha: 0.4, area: { w: w * 0.6, h: 10 } });
  },

  async structureLost(seat: PlayerId, target: 'keep' | 'wall', amount: number, ctx: FxContext, heights: { keep: number; wall: number }): Promise<void> {
    const side = ctx.side(seat);
    const at = ctx.field.anchor(side, target);
    audio.play('crumble', 0.5, { pan: pan(ctx, seat) });
    ctx.field.crumble(side, target, amount);
    ctx.field.scar(side, target, 'cracks');
    ctx.field.hitCastle(side, 0xd0b090, 0.6);
    ctx.float(`−${amount}`, at.x, at.y - 10, 'damage');
    await settle(ctx, side, () => ctx.field.animateCastle(side, heights.keep, heights.wall, ms(500)));
  },

  async built(seat: PlayerId, target: 'keep' | 'wall', amount: number, ctx: FxContext, heights: { keep: number; wall: number }): Promise<void> {
    const side = ctx.side(seat);
    if (legendaryNow()) holyFire(seat, ctx);
    await settle(ctx, side, () => fx.raise(seat, target, amount, ctx, heights));
  },

  /** The masons at work: scaffold up, the castle rises inside it, scaffold down. */
  async raise(seat: PlayerId, target: 'keep' | 'wall', amount: number, ctx: FxContext, heights: { keep: number; wall: number }): Promise<void> {
    const field = ctx.field;
    const side = ctx.side(seat);
    const p = pan(ctx, seat);
    // The scaffold goes up plank by plank to the new height first; then the castle rises inside it.
    await field.raiseScaffold(side, target, heights[target], animScale());
    if (amount >= 15) audio.play('buildBig', 0.5, { pan: p });
    else audio.play('build', Math.min(1, amount / 14), { pan: p });
    const base = field.anchor(side, 'base');
    const before = field.anchor(side, target);
    const grow = field.animateCastle(side, heights.keep, heights.wall, ms(620 + Math.min(400, amount * 15)));
    field.placeBlocks(side, target, 2 + amount / 3);
    field.mend(side, target);
    // Dust where the masons work, then motes of gold up the new courses.
    const x = target === 'keep' ? base.x : before.x;
    field.burst(x, base.y - 6, { count: 4 + Math.round(amount / 4), texture: 'smoke', color: 0xb8a080, speed: 1.6, spread: Math.PI * 0.8, gravity: -0.01, size: 44, life: 1200, alpha: 0.55, area: { w: 60, h: 8 } });
    await wait(200);
    const at = field.anchor(side, target);
    const span = Math.max(20, before.y - at.y);
    field.burst(at.x, at.y + span / 2, { count: 10 + amount, color: [0xffe7a0, 0xfff4d0], speed: 1, angle: -Math.PI / 2, spread: 0.8, gravity: -0.03, size: 10, life: 1100, area: { w: 50, h: span } });
    field.ring(at.x, at.y, 0xffe7a0, 60 + amount * 2, 600, 0.6);
    field.burst(at.x, at.y, { count: 10, texture: 'spark', color: [0xffe7a0, 0xffffff], speed: 3, gravity: 0.05, size: 16, life: 500 });
    ctx.float(`+${amount}`, at.x, at.y - 18, 'build');
    await grow;
    // Then it comes down, plank by plank from the top.
    field.lowerScaffold(side, target);
  },

  /** `walls` and `keeps`: every seat's heights after the swap (only the seats in `seats` changed). */
  async wallsSwapped(walls: number[], keeps: number[], ctx: FxContext, seats: PlayerId[] = walls.map((_, i) => i)): Promise<void> {
    audio.play('wallSwap');
    for (const seat of seats) {
      const at = ctx.field.anchor(ctx.side(seat), 'wall');
      ctx.field.burst(at.x, at.y, { count: 26, texture: 'crystal', color: [0xc77dff, 0x7fdcf5], speed: 3, gravity: 0, size: 14, life: 1000 });
      ctx.field.ring(at.x, at.y, 0xc77dff, 140, 800, 0.8);
    }
    await Promise.all(seats.map((seat) => settle(ctx, ctx.side(seat), () => ctx.field.animateCastle(ctx.side(seat), keeps[seat], walls[seat], ms(800)))));
  },

  async status(kind: 'burn' | 'frost' | 'rust' | 'shield' | 'cleanse', seat: PlayerId, ctx: FxContext, shield = 0): Promise<void> {
    const field = ctx.field;
    const side = ctx.side(seat);
    const at = field.anchor(side, 'keep');
    const p = pan(ctx, seat);
    if (kind === 'burn') {
      const rain = currentCard === 'lluvia-de-ascuas' && !settings.get().reducedMotion ? field.emberRain(side, ms(1600)) : null;
      if (rain) {
        audio.sample('lluvia-ascuas', { pan: p, gain: 1.4 });
        await wait(ms(900));
      }
      audio.play('burn', 0.5, { pan: p });
      // The castle catches fire where it stands.
      ignite(field, { x: at.x, y: at.y + 30 });
      field.hitCastle(side, 0xffa060, 0.3);
    } else if (kind === 'frost') {
      audio.play('frost', 0.5, { pan: p });
      // A lance of ice falls on the Keep and bursts into frost.
      const hit = { x: at.x, y: at.y + 30 };
      void field.projectile({ x: hit.x + (side === 0 ? 1 : -1) * 150, y: -40 }, hit, 0xbff3ff, ms(340), 'frost').then(() => {
        iceShatter(field, hit, 1.2);
        field.hitCastle(side, 0xa0e8ff, 0.35);
      });
      await wait(240);
    } else if (kind === 'rust') {
      audio.play('enchant', 0.5, { pan: p });
      field.ring(at.x, at.y + 30, 0xc0652a, 150, 700, 0.8);
      field.burst(at.x, at.y + 30, { count: 26, color: [0xb85c28, 0x8a4a22, 0xe0915a], speed: 1.8, gravity: 0.08, size: 9, life: 1100, area: { w: 50, h: 30 } });
      field.hitCastle(side, 0xb85c28, 0.2);
    } else if (kind === 'shield') {
      if (currentCard === 'egida-lunar' && !settings.get().reducedMotion) {
        audio.play('moonfall', 0.5, { pan: p });
        await field.moonfall(side, ms(900));
      }
      audio.play('shield', 0.5, { pan: p });
      if (legendaryNow()) holyFire(seat, ctx);
      field.setShield(side, shield);
      const base = field.anchor(side, 'base');
      field.ring(at.x, base.y - (base.y - at.y) * 0.5, 0xaee8ff, 220, 800, 0.8);
      field.flare(at.x, at.y, 0xaee8ff, 240, 600, 0.6);
      field.burst(at.x, at.y, { count: 24, texture: 'crystal', color: [0xaee8ff, 0xffffff], speed: 3.5, gravity: 0, size: 11, life: 800 });
    } else {
      audio.play('cleanse', 0.5, { pan: p });
      field.ring(at.x, at.y + 20, 0xfff4c0, 160, 700, 0.8);
      field.burst(at.x, at.y + 60, { count: 30, color: [0xfff4c0, 0xffffff], speed: 1.6, angle: -Math.PI / 2, spread: 0.8, gravity: -0.04, size: 12, life: 1300, area: { w: 60, h: 80 } });
    }
    await wait(420);
  },

  /** Keeps the castles' flames, ice and danger smoke in step with the game. */
  auras(ctx: FxContext, seats: { burn: number; frozen: boolean; keep: number; keepStart: number }[]): void {
    seats.forEach((s, seat) => {
      const danger = s.keep > 0 ? Math.max(0, Math.min(1, 1 - s.keep / Math.max(1, s.keepStart * 0.4))) : 0;
      ctx.field.setAura(ctx.side(seat as PlayerId), { burn: s.burn, frost: s.frozen ? 1 : 0, danger });
    });
  },

  enchantment(seat: PlayerId, ctx: FxContext, triggered = false): void {
    const at = ctx.field.anchor(ctx.side(seat), 'keep');
    audio.play('enchant', 0.5, { pan: pan(ctx, seat), gain: triggered ? 0.55 : 1 });
    ctx.field.burst(at.x, at.y + 40, { count: triggered ? 10 : 24, texture: 'crystal', color: [0xc9a8ff, 0x7fdcf5, 0xffffff], speed: 1.2, angle: -Math.PI / 2, spread: 1.2, gravity: -0.03, size: 11, life: 1200, area: { w: 70, h: 80 } });
    if (!triggered) ctx.field.ring(at.x, at.y + 30, 0xc9a8ff, 120, 700, 0.6);
  },

  drawbridge(seat: PlayerId, ctx: FxContext): void {
    const at = ctx.field.anchor(ctx.side(seat), 'base');
    audio.play('drawbridge', 0.5, { pan: pan(ctx, seat) });
    setTimeout(() => ctx.field.burst(at.x, at.y - 4, { count: 6, texture: 'smoke', color: 0xa89070, speed: 1.4, spread: Math.PI * 0.8, gravity: -0.01, size: 40, life: 1000, alpha: 0.5 }), ms(500));
  },

  reveal(seat: PlayerId, ctx: FxContext): void {
    const at = ctx.field.anchor(ctx.side(seat), 'keep');
    audio.play('reveal');
    ctx.field.flare(at.x, at.y, 0xc9a8ff, 200, 700, 0.5);
  },

  extraTurn(seat: PlayerId, ctx: FxContext): void {
    const at = ctx.field.anchor(ctx.side(seat), 'keep');
    audio.play('extraTurn');
    if (!settings.get().reducedMotion) {
      audio.play('hourglass', 0.5, { pan: pan(ctx, seat) });
      void ctx.field.hourglass(ctx.side(seat), ms(2200));
    }
    ctx.field.ring(at.x, at.y, 0x7fdcf5, 180, 900, 0.8);
    ctx.field.burst(at.x, at.y, { count: 20, texture: 'crystal', color: [0x7fdcf5, 0xffffff], speed: 2.5, gravity: 0, size: 12, life: 1100 });
  },

  ultimateReady(seat: PlayerId, ctx: FxContext, mine: boolean): void {
    const at = ctx.field.anchor(ctx.side(seat), 'keep');
    if (mine) audio.play('ultimateReady');
    ctx.field.ring(at.x, at.y, 0xffd27a, 120, 800, 0.7);
    ctx.field.burst(at.x, at.y, { count: 16, color: [0xffe066, 0xffffff], speed: 1.4, angle: -Math.PI / 2, spread: 1.4, gravity: -0.03, size: 10, life: 1200 });
  },

  /** The "Ultimate ready!" call at the start of your turn, centered at (x, y) in CSS px. */
  ultimateReadyBanner(seat: PlayerId, ctx: FxContext, x: number, y: number): void {
    const field = ctx.field;
    audio.play('ultimateReady', 0.8, { gain: 1.3 });
    audio.play('extraTurn', 0.5, { delay: 120, gain: 0.6 });
    field.rays(x, y, 0xffd27a, 520, 1800, 0.55);
    field.flare(x, y, 0xffe0a0, 300, 700, 0.55);
    field.ring(x, y, 0xffd27a, 260, 900, 0.8);
    field.burst(x, y, { count: 34, color: [0xffe066, 0xffd27a, 0xffffff], speed: 6, gravity: 0.04, drag: 0.95, size: 14, life: 1300, area: { w: 260, h: 60 } });
    field.burst(x, y, { count: 18, texture: 'glow', color: [0xffe9a8], speed: 1.2, gravity: -0.04, size: 22, life: 1600, area: { w: 380, h: 80 } });
    const at = field.anchor(ctx.side(seat), 'keep');
    field.ring(at.x, at.y, 0xffd27a, 120, 800, 0.7);
  },

  /**
   * One beat of the golden aura while your ultimate is ready: sparks rising
   * from the bottom and the sides of the screen, now and then a crackle of
   * lightning along an edge. `strong`: you can fire it now.
   */
  ultimateAura(ctx: FxContext, strong: boolean): void {
    if (settings.get().reducedMotion) return;
    const field = ctx.field;
    const w = window.innerWidth;
    const hgt = window.innerHeight;
    const k = strong ? 1 : 0.5;
    field.burst(Math.random() * w, hgt + 6, { count: Math.round(7 * k), color: [0xffd27a, 0xffe9a8, 0xffb43c], speed: 3.2, angle: -Math.PI / 2, spread: 0.5, gravity: -0.05, drag: 0.985, size: 9, life: 1300, area: { w: w * 0.5, h: 10 } });
    const left = Math.random() < 0.5;
    field.burst(left ? 4 : w - 4, hgt * (0.35 + Math.random() * 0.6), { count: Math.round(4 * k), texture: 'glow', color: [0xffd27a, 0xfff1c0], speed: 1.6, angle: left ? -Math.PI / 2.6 : -Math.PI + Math.PI / 2.6, spread: 0.6, gravity: -0.04, size: 14, life: 1100, area: { w: 10, h: hgt * 0.3 } });
    if (strong && Math.random() < 0.22) {
      const top = Math.random() < 0.5;
      const x = left ? 10 + Math.random() * 30 : w - 10 - Math.random() * 30;
      const y0 = top ? hgt * 0.15 : hgt * (0.45 + Math.random() * 0.2);
      field.lightning({ x, y: y0 }, { x: x + (left ? 1 : -1) * (20 + Math.random() * 40), y: y0 + 120 + Math.random() * 120 }, 0xffcf5a, 260);
    }
  },

  async ultimate(seat: PlayerId, heroId: HeroId, ctx: FxContext): Promise<void> {
    ultimateHero = heroId;
    // What follows comes from the ultimate, not from the last card played.
    currentCard = null;
    const field = ctx.field;
    const side = ctx.side(seat);
    const at = field.anchor(side, 'keep');
    const base = field.anchor(side, 'base');
    const color = heroColor(heroId);
    const light = color | 0x404040;
    audio.play('ultimate', 0.5, { pan: pan(ctx, seat) * 0.5 });
    const flavour = HERO_CUE[heroId];
    if (flavour) audio.play(flavour, 0.5, { pan: pan(ctx, seat) * 0.5 });
    audio.duck(0.3, 2600);
    // The castle itself shines, and keeps glowing while the effect plays out.
    field.radiateCastle(side, light, ms(3000));
    castleGlow(side, color, light, ctx);
    // A pillar of light out of the keep.
    for (let i = 0; i < 5; i++) field.flare(at.x, at.y - i * 80, light, 220 - i * 20, 1000 + i * 120, 0.45);
    field.rays(at.x, at.y, light, 700, 2000, 0.45);
    field.rays(at.x, at.y, 0xffd27a, 520, 2400, 0.3);
    field.flash(light, 0.4, 700);
    field.burst(at.x, base.y, { count: 40, texture: 'spark', color: [light, 0xffffff, 0xffe066], speed: 7, angle: -Math.PI / 2, spread: 0.7, gravity: 0.02, size: 26, life: 1100, area: { w: 60, h: 10 } });
    field.burst(at.x, at.y, { count: 30, texture: 'spark', color: [0xffffff, light, 0xffe066], speed: 11, gravity: 0.08, drag: 0.96, size: 20, life: 900 });
    await wait(500);
    field.ring(at.x, at.y, light, 300, 900, 1);
    field.ring(base.x, base.y - 10, 0xffffff, 200, 700, 0.6);
    field.ring(at.x, at.y, 0xffe7a0, 460, 1200, 0.6);
    field.shake(12);
    switch (heroId) {
      case 'arquitecta':
        field.burst(base.x, base.y - 6, { count: 12, texture: 'smoke', color: 0xc0a880, speed: 2, spread: Math.PI * 0.8, gravity: -0.01, size: 60, life: 1600, alpha: 0.6 });
        field.burst(at.x, at.y + 60, { count: 40, color: [0xffe7a0, 0xfff4d0], speed: 1.4, angle: -Math.PI / 2, spread: 0.6, gravity: -0.04, size: 12, life: 1500, area: { w: 80, h: 160 } });
        break;
      case 'mariscal':
        field.burst(at.x, at.y, { count: 40, texture: 'spark', color: [0xff6a50, 0xffd080], speed: 9, gravity: 0.1, size: 26, life: 900 });
        break;
      case 'hechicera':
        field.burst(at.x, at.y, { count: 46, texture: 'crystal', color: [0x9f8cff, 0x7fdcf5, 0xffffff], speed: 4, gravity: -0.01, size: 16, life: 1500 });
        break;
      case 'alquimista':
        field.burst(at.x, at.y + 40, { count: 40, color: [0x6fe0a0, 0xc0ffd0], speed: 1.2, angle: -Math.PI / 2, spread: 1.2, gravity: -0.05, size: 16, life: 1600, area: { w: 80, h: 60 } });
        break;
      case 'saboteadora':
        field.burst(at.x, at.y, { count: 14, texture: 'smoke', color: 0x4a2f5e, speed: 2.4, gravity: -0.01, size: 80, life: 1800, alpha: 0.7 });
        break;
      case 'guardian':
        field.ring(at.x, base.y - 80, 0xaee8ff, 340, 1100, 0.9);
        field.burst(at.x, at.y, { count: 30, texture: 'crystal', color: [0xaee8ff, 0xffffff], speed: 3, gravity: 0, size: 14, life: 1300 });
        break;
    }
    await wait(400);
  },

  async battleEvent(eventId: BattleEventId, ctx: FxContext): Promise<void> {
    const field = ctx.field;
    audio.play(EVENT_CUE[eventId] ?? 'event');
    audio.duck(0.45, 2000);
    void field.setMood(skyFor(eventId), ms(1600));
    const { width, height } = field.size;
    const sides = Array.from({ length: field.castleCount }, (_, i) => i);
    switch (eventId) {
      case 'terremoto':
        // Kept light: on a console (Edge on Xbox) the old dust clouds, big
        // and growing, overloaded the GPU and blanked the screen.
        // The ground itself rumbles, softly: a few pixels, swelling and dying away.
        field.tremor(ms(1900), 2.5);
        for (const side of sides) {
          const base = field.anchor(side, 'base');
          if (!effectsLow()) field.burst(base.x, base.y - 6, { count: 8, texture: 'smoke', color: 0xa08460, speed: 2, spread: Math.PI * 0.9, gravity: -0.01, size: 70, life: 1800, alpha: 0.55, grow: 1.006, area: { w: 160, h: 10 } });
          const top = field.anchor(side, 'keep');
          field.burst(top.x, top.y + 30, { count: 16, texture: 'rubble', speed: 2, gravity: 0.3, size: 8, life: 1600, area: { w: 60, h: 60 } });
        }
        break;
      case 'tormenta':
        field.flash(0xdfe8ff, 0.5, 300);
        for (const side of sides) {
          const at = field.anchor(side, 'wall');
          setTimeout(() => field.lightning({ x: at.x + (Math.random() - 0.5) * 100, y: -20 }, at, 0xcfe0ff, 420), 200 + side * 350);
        }
        break;
      case 'eclipse':
        field.flash(0x1a0830, 0.55, 1400);
        field.rays(width / 2, height * 0.3, 0xb48cff, 800, 2200, 0.5);
        break;
      case 'mercado':
        field.burst(width / 2, height * 0.35, { count: 50, texture: 'spark', color: [0xffd27a, 0xfff0b0], speed: 5, gravity: 0.08, size: 18, life: 1500, area: { w: width * 0.5, h: 40 } });
        break;
      case 'cosecha':
        field.flare(width / 2, height * 0.4, 0xffcf7a, 600, 1400, 0.5);
        field.burst(width / 2, height * 0.2, { count: 30, texture: 'rubble', color: [0xe0a040, 0xc06a2a, 0xd8c060], speed: 2, angle: Math.PI / 2, spread: 1.4, gravity: 0.03, size: 10, life: 3000, area: { w: width * 0.8, h: 20 } });
        break;
      case 'tregua':
        field.flash(0xf0f6ff, 0.35, 900);
        field.burst(width / 2, height * 0.1, { count: 40, texture: 'crystal', color: 0xffffff, speed: 1, angle: Math.PI / 2, spread: 1, gravity: 0.01, size: 10, life: 4000, area: { w: width, h: 20 } });
        break;
    }
  },

  async battleEventEnded(ctx: FxContext, twilight = 0): Promise<void> {
    await ctx.field.setMood(skyFor(null, twilight), ms(1400));
  },

  /** The Twilight Fury begins or rises: the sky bleeds and the ground shakes. */
  async twilightRose(level: number, ctx: FxContext): Promise<void> {
    const field = ctx.field;
    audio.play('twilightFall', 0.5, { gain: level > 1 ? 0.8 : 1 });
    audio.duck(0.4, 2200);
    void field.setMood(skyFor(null, level), ms(1800));
    field.shake(6 + level * 2);
    await wait(900);
  },

  timeUp(): void {
    audio.play('timeUp');
  },

  /** Ticks in the last seconds of my turn. */
  clockTick(secondsLeft: number): void {
    audio.play(secondsLeft <= 3 ? 'tickUrgent' : 'tick');
  },

  gameOver(winnerIsMe: boolean | null, winnerSide: number | null, ctx: FxContext): void {
    audio.play(winnerIsMe === false ? 'defeat' : 'victory');
    audio.music(winnerIsMe === false ? 'defeat' : 'victory');
    audio.setTension(0);
    const field = ctx.field;
    if (winnerSide === null) return;
    const top = field.anchor(winnerSide, 'keep');
    const colors = [[0xffd27a, 0xffffff], [0xff6a50, 0xffe0a0], [0x7fd6f2, 0xffffff], [0xb06cff, 0xffd0ff]];
    for (let i = 0; i < 6; i++) {
      setTimeout(() => field.firework(top.x + (Math.random() - 0.5) * 260, top.y - 80 - Math.random() * 120, colors[i % colors.length]), 300 + i * 420);
    }
    field.rays(top.x, top.y, 0xffe7a0, 600, 2600, 0.35);
    for (let loser = 0; loser < field.castleCount; loser++) {
      if (loser === winnerSide) continue;
      const base = field.anchor(loser, 'base');
      field.burst(base.x, base.y - 30, { count: 8, texture: 'smoke', color: 0x4a4440, speed: 1.4, angle: -Math.PI / 2, spread: 0.6, gravity: -0.02, size: 60, life: 3200, alpha: 0.4, area: { w: 70, h: 40 } });
    }
  },
};
