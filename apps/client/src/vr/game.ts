import * as THREE from 'three';
import {
  HEROES,
  RESOURCES,
  RESOURCE_NAMES,
  TERMS,
  costResource,
  effectiveCost,
  enchantmentLife,
  getBattleEvent,
  getCard,
  isBoostActive,
  isHeroId,
  legalActions,
  playBlocker,
  type GameEvent,
  type HeroId,
  type PlayerId,
  type PlayerView,
  type School,
} from '@cardcraft-castles/engine';
import type { PlayerAction } from '@cardcraft-castles/protocol';
import { L, t } from '../app/i18n';
import { settings } from '../app/settings';
import { audio, type Cue } from '../fx/audio';
import type { Difficulty } from '../game/ai';
import { describeEvent } from '../game/describe';
import { LocalSession, hasSavedGame } from '../game/localSession';
import type { SessionEvent } from '../game/session';
import { RESOURCE_COLOR } from '../ui/assets';
import { heroCss } from '../ui/theme';
import { BRAND_ORANGE, logoSvg } from '../ui/logo';
import { loadImage, textureOf } from './art';
import { Castle3D } from './castle3d';
import { easeInOut, easeOut, type Effects, type Shot } from './effects';
import { BODY, Button, CARD_RATIO, GOLD, PAPER, Panel, TITLE, cardBackCanvas, cardCanvas, drawEmblem, heroCanvas, plate, signText } from './panels';
import type { Pointer, Pointers, Target } from './pointers';
import { vt } from './text';

/**
 * A duel against the AI around the player: their castle ahead to the left,
 * the rival's to the right, the hand of cards at chest height. The rules, the
 * AI and the saved game are the flat version's (`LocalSession`); this only
 * shows them in space.
 */

const SAVE_KEY = 'cardcraft-castles:vr-game';
/** Set once the player has played a card by hand: the first steps are not explained again. */
const GUIDE_KEY = 'cardcraft-castles:vr-guide';
/** How far under the ground the castles wait before the opening. */
const SUNK = 5.6;
const PREFS_KEY = 'cardcraft-castles:vr-prefs';

const ME: PlayerId = 0;
const CARD_W = 0.172;
const CARD_H = CARD_W * CARD_RATIO;
/** Distance from the eyes to the hand, and between neighbouring cards along the arc. */
const HAND_R = 0.78;
const HAND_STEP = 0.195;
/** Where the discard pile and the way out are, to each side of the hand. */
const EDGE = 53;
const HAND_Y = -0.46;

/** The castles stand this far to each side and ahead, in metres. */
export const CASTLE_X = 3.05;
export const CASTLE_Z = -5.7;

const SCHOOL_CUE: Record<School, Cue> = { construccion: 'playConstruccion', asalto: 'playAsalto', arcano: 'playArcano' };
const SCHOOL_COLOR: Record<School, string> = { construccion: '#ffc45a', asalto: '#ff6a4a', arcano: '#7fd6ff' };
const EVENT_CUE: Record<string, Cue> = {
  tormenta: 'eventTormenta',
  terremoto: 'eventTerremoto',
  eclipse: 'eventEclipse',
  mercado: 'eventMercado',
  cosecha: 'eventCosecha',
  tregua: 'eventTregua',
};
/** Assault cards that fire arrows or send troops, rather than throw stones. */
const ARROWS = /saeta|salva|hostiga|escaramuza|emboscada|lancero|caballeria|balista|hueste/;

/** The official logo as a picture. */
function logoImage(): Promise<HTMLImageElement> {
  const svg = logoSvg().replace('<svg ', `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" `).replace('currentColor', BRAND_ORANGE);
  return loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
}

/** Where a sign goes: `angle` in degrees to the right, `y` from the eyes, `r` metres away. */
function at(angle: number, y: number, r: number): THREE.Vector3 {
  const a = (angle * Math.PI) / 180;
  return new THREE.Vector3(Math.sin(a) * r, y, -Math.cos(a) * r);
}

/**
 * Drawing a card takes a few milliseconds. One at a time, with a frame between
 * them, a new hand does not make the headset stutter.
 */
let painting: Promise<unknown> = Promise.resolve();
function queued<T>(paint: () => Promise<T>): Promise<T> {
  const next = painting.then(paint);
  painting = next.catch(() => undefined).then(() => new Promise((resolve) => setTimeout(resolve, 12)));
  return next;
}

class CardMesh {
  readonly group = new THREE.Group();
  private readonly face: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  readonly goal = { pos: new THREE.Vector3(), scale: 1 };
  private look = '';

  constructor(
    geometry: THREE.PlaneGeometry,
    back: THREE.Material,
    private readonly cardId: string,
  ) {
    this.face = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ alphaTest: 0.5, fog: false }));
    this.face.visible = false;
    const rear = new THREE.Mesh(geometry, back);
    rear.rotation.y = Math.PI;
    rear.position.z = -0.001;
    this.group.add(this.face, rear);
  }

  async paint(cost: number, dimmed: boolean, boosted: boolean): Promise<void> {
    // Dimming is a tint: when resources change, no card has to be drawn again.
    this.face.material.color.setScalar(dimmed ? 0.42 : 1);
    const look = `${cost}|${boosted}`;
    if (look === this.look) return;
    this.look = look;
    const canvas = await queued(() => cardCanvas(this.cardId, { cost, boosted }));
    if (look !== this.look) return;
    this.face.material.map?.dispose();
    this.face.material.map = textureOf(canvas);
    this.face.material.needsUpdate = true;
    this.face.visible = true;
  }

  dispose(): void {
    this.look = 'gone';
    this.group.removeFromParent();
    this.face.material.map?.dispose();
    this.face.material.dispose();
  }
}

interface HandCard extends CardMesh {
  uid: number;
  id: string;
  /** Fixed spot in the arc that the ray meets, so a card that grows does not cover its neighbours. */
  spot: THREE.Mesh;
  target: Target;
  hovered: boolean;
}

interface Held {
  card: HandCard;
  pointer: Pointer;
  since: number;
  from: THREE.Vector3;
}

export interface GameDeps {
  /** The field: castles and effects live here, on the ground. */
  field: THREE.Group;
  /** Follows the player's head height; everything within reach lives here. */
  table: THREE.Group;
  pointers: Pointers;
  effects: Effects;
  /** The player asked to leave VR. */
  onExit(): void;
}

export class VrGame {
  private readonly castles: (Castle3D | null)[] = [null, null];
  private readonly spots = [new THREE.Group(), new THREE.Group()];
  /** One sign over each castle with everything about its player. */
  private readonly labels = [new Panel(800, 440, 2.35), new Panel(800, 440, 2.35)];
  private readonly banner = new Panel(1024, 190, 1.5);
  private readonly status = new Panel(1024, 100, 0.95);
  private readonly pile = new Panel(420, 560, 0.2);
  private readonly back: THREE.MeshBasicMaterial;
  private readonly cardGeometry = new THREE.PlaneGeometry(CARD_W, CARD_H);

  private session: LocalSession | null = null;
  private view: PlayerView | null = null;
  private readonly heights = [
    { keep: 50, wall: 15 },
    { keep: 50, wall: 15 },
  ];
  private queue: Extract<SessionEvent, { type: 'state' }>[] = [];
  private playing = false;
  /** Bumped when a game is left, so its unfinished animations stop touching the scene. */
  private run = 0;
  private hand: HandCard[] = [];
  private held: Held | null = null;
  private heldAim: 'play' | 'discard' | 'back' | null = null;
  private selected: HandCard | null = null;
  private lastSchool: School = 'construccion';
  private lastCard = '';
  private bannerUntil = 0;
  private time = 0;
  /** Everything of the current menu, choice or result, and how to take it away. */
  private overlay: { group: THREE.Group; dispose: (() => void)[] } | null = null;
  private readonly play: Button;
  private readonly discard: Button;
  private readonly ready: Button;
  private readonly ultimate: Button;
  private readonly leave: Button;
  private readonly scratch = new THREE.Vector3();
  private readonly head = new THREE.Vector3();
  private prefs = this.loadPrefs();

  constructor(private readonly deps: GameDeps) {
    const { field } = deps;
    this.spots[0]!.position.set(-CASTLE_X, 0, CASTLE_Z);
    this.spots[1]!.position.set(CASTLE_X, 0, CASTLE_Z);
    this.spots[0]!.rotation.y = 0.42;
    this.spots[1]!.rotation.y = -0.42;
    field.add(...this.spots);
    this.spots.forEach((spot, i) => {
      const label = this.labels[i]!.mesh;
      label.visible = false;
      field.add(label);
      label.position.copy(spot.position);
    });

    this.back = new THREE.MeshBasicMaterial({ map: textureOf(cardBackCanvas()), alphaTest: 0.5, fog: false });
    this.place(this.banner.mesh, at(0, 0.95, 2.6));
    this.place(this.status.mesh, at(0, -0.2, 1.35));
    this.place(this.pile.mesh, at(EDGE, HAND_Y, HAND_R));

    this.play = this.button(0.24, 'main', at(-12, -0.36, 0.62), () => this.selected && this.playCard(this.selected));
    this.discard = this.button(0.24, 'plain', at(12, -0.36, 0.62), () => this.selected && this.discardCard(this.selected));
    this.ready = this.button(0.3, 'main', at(0, -0.29, 0.95), () => this.act({ type: 'endTurn', player: ME }));
    this.ultimate = this.button(0.3, 'main', at(-30, -0.27, 0.92), () => this.act({ type: 'ultimate', player: ME }));
    this.leave = this.button(0.17, 'plain', at(-EDGE, HAND_Y, HAND_R), () => this.confirmLeave());
    this.showTable(false);
  }

  // --- Building blocks -------------------------------------------------------

  private place(mesh: THREE.Object3D, pos: THREE.Vector3, parent: THREE.Object3D = this.deps.table): void {
    mesh.position.copy(pos);
    parent.add(mesh);
    // Facing the eyes, which are the table's origin.
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(), pos, new THREE.Vector3(0, 1, 0)));
  }

  private button(metres: number, style: 'main' | 'plain' | 'danger', pos: THREE.Vector3, onPress: () => void, parent?: THREE.Object3D): Button {
    const button = new Button(metres, style);
    this.place(button.mesh, pos, parent);
    this.deps.pointers.targets.add(this.buttonTarget(button, onPress));
    return button;
  }

  private buttonTarget(button: Button, onPress: () => void): Target {
    return {
      object: button.mesh,
      active: () => button.enabled && button.mesh.visible && !!button.mesh.parent?.visible && !this.held && (!this.overlay || this.overlay.group === button.mesh.parent),
      hover: (on) => button.hover(on),
      press: (pointer) => {
        pointer.pulse(0.5, 30);
        audio.play('uiClick');
        onPress();
      },
    };
  }

  /** A new menu, choice or result in front of the player; the one before goes away. */
  private openOverlay(): { group: THREE.Group; dispose: (() => void)[] } {
    this.closeOverlay();
    const group = new THREE.Group();
    this.deps.table.add(group);
    this.overlay = { group, dispose: [] };
    return this.overlay;
  }

  private closeOverlay(): void {
    const overlay = this.overlay;
    this.overlay = null;
    if (!overlay) return;
    for (const dispose of overlay.dispose) dispose();
    overlay.group.removeFromParent();
  }

  private overlayButton(label: string, style: 'main' | 'plain' | 'danger', pos: THREE.Vector3, onPress: () => void, metres = 0.36): Button {
    const overlay = this.overlay!;
    const button = new Button(metres, style).set(label);
    this.place(button.mesh, pos, overlay.group);
    const target = this.buttonTarget(button, onPress);
    this.deps.pointers.targets.add(target);
    overlay.dispose.push(() => {
      this.deps.pointers.targets.delete(target);
      button.dispose();
    });
    return button;
  }

  private overlaySign(text: string, pos: THREE.Vector3, metres = 1.1, color = GOLD, h = 130): Panel {
    const overlay = this.overlay!;
    const sign = new Panel(1024, h, metres);
    signText(sign, text, { color });
    this.place(sign.mesh, pos, overlay.group);
    overlay.dispose.push(() => sign.dispose());
    return sign;
  }

  /** A picture to choose (a hero or a card) in the overlay. */
  private overlayPicture(paint: (picked: boolean) => Promise<HTMLCanvasElement>, metres: number, pos: THREE.Vector3, onPress: () => void): { setPicked(on: boolean): void } {
    const overlay = this.overlay!;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(metres, metres * CARD_RATIO), new THREE.MeshBasicMaterial({ alphaTest: 0.5, fog: false }));
    this.place(mesh, pos, overlay.group);
    mesh.visible = false;
    let alive = true;
    let version = 0;
    const draw = async (picked: boolean): Promise<void> => {
      const mine = ++version;
      const canvas = await paint(picked);
      if (!alive || mine !== version) return;
      mesh.material.map?.dispose();
      mesh.material.map = textureOf(canvas);
      mesh.material.needsUpdate = true;
      mesh.visible = true;
    };
    void draw(false);
    const target: Target = {
      object: mesh,
      active: () => mesh.visible && this.overlay === overlay,
      hover: (on) => mesh.scale.setScalar(on ? 1.07 : 1),
      press: (pointer) => {
        pointer.pulse(0.5, 30);
        audio.play('cardSelect');
        onPress();
      },
    };
    this.deps.pointers.targets.add(target);
    overlay.dispose.push(() => {
      alive = false;
      this.deps.pointers.targets.delete(target);
      mesh.geometry.dispose();
      mesh.material.map?.dispose();
      mesh.material.dispose();
    });
    return { setPicked: (on) => void draw(on) };
  }

  private showTable(on: boolean): void {
    for (const p of [...this.labels, this.banner, this.status, this.pile]) p.mesh.visible = on;
    this.leave.mesh.visible = on;
    if (!on) for (const b of [this.play, this.discard, this.ready, this.ultimate]) b.mesh.visible = false;
  }

  // --- Menu ------------------------------------------------------------------

  private loadPrefs(): { hero: HeroId; difficulty: Difficulty } {
    const prefs = { hero: HEROES[0]!.id, difficulty: 'normal' as Difficulty };
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<typeof prefs>;
      if (saved.hero && isHeroId(saved.hero)) prefs.hero = saved.hero;
      if (saved.difficulty && ['easy', 'normal', 'hard'].includes(saved.difficulty)) prefs.difficulty = saved.difficulty;
    } catch {
      // Storage blocked: the defaults are fine.
    }
    return prefs;
  }

  private savePrefs(): void {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      // Not remembered, nothing else.
    }
  }

  /** Before the player comes in: their last hero's castle and a rival's, still under the ground. */
  async prepare(): Promise<void> {
    this.rival = this.rivalOf(this.prefs.hero);
    for (const seat of [0, 1]) this.setHeights(seat, 58, 28, true);
    await this.raiseCastles([this.prefs.hero, this.rival]);
    for (const spot of this.spots) spot.position.y = -SUNK;
  }

  private rival: HeroId = HEROES[0]!.id;
  private rivalOf(hero: HeroId): HeroId {
    const pool = HEROES.map((h) => h.id).filter((id) => id !== hero);
    return pool[Math.floor(Math.random() * pool.length)]!;
  }

  /** The opening: the empty valley, the castles rising out of the ground, the logo, and then the menu. */
  async open(): Promise<void> {
    const { effects, pointers } = this.deps;
    audio.music('menu');
    const logo = new Panel(512, 512, 1.5);
    this.place(logo.mesh, at(0, 1.3, 4));
    logo.mesh.material.opacity = 0;
    const image = await logoImage().catch(() => null);
    if (image) logo.draw('logo', (g) => g.drawImage(image, 0, 0, 512, 512));
    await effects.wait(700);
    audio.play('buildBig');
    for (const p of pointers.all) p.pulse(0.35, 900);
    const dust = ['#d9b98a', '#b89a70'];
    let puff = 0;
    await effects.tween(2600, (k) => {
      for (const spot of this.spots) spot.position.y = -SUNK * (1 - easeOut(k));
      logo.mesh.material.opacity = Math.min(1, k * 2);
      if (k * 9 > puff && k < 0.9) {
        puff++;
        this.spots.forEach((spot, i) => effects.rise(new THREE.Vector3(spot.position.x, 0, spot.position.z), dust[i]!, 0.8, 16, 1.9));
      }
    });
    audio.play('hit', 0.4);
    await effects.wait(500);
    this.openMenu();
    await effects.tween(2400, (k) => {
      logo.mesh.material.opacity = Math.min(1, (1 - k) * 2.6);
      // A player in a hurry is already in the game: its messages go in the same place.
      logo.mesh.visible = !this.session;
    });
    logo.dispose();
  }

  openMenu(): void {
    this.endSession();
    this.showTable(false);
    audio.music('menu');
    if (this.rival === this.prefs.hero) this.rival = this.rivalOf(this.prefs.hero);
    const showCastles = (): void => {
      void this.raiseCastles([this.prefs.hero, this.rival]);
      this.setHeights(0, 58, 28, true);
      this.setHeights(1, 58, 28, true);
    };
    showCastles();

    this.openOverlay();
    // The heroes lie where the hand will be, and the rest between the castles, so both stay in sight.
    this.overlaySign(t('chooseHero'), at(0, 0.125, 1.2), 0.62, GOLD, 170);
    const cards = HEROES.map((hero, i) => {
      const angle = (i - (HEROES.length - 1) / 2) * 14.6;
      return {
        id: hero.id,
        card: this.overlayPicture((picked) => heroCanvas(hero.id, picked), 0.205, at(angle, HAND_Y + 0.02, 0.87), () => {
          if (hero.id === this.prefs.hero) return;
          cards.find((c) => c.id === this.prefs.hero)?.card.setPicked(false);
          this.prefs.hero = hero.id;
          if (this.rival === hero.id) this.rival = this.rivalOf(hero.id);
          this.savePrefs();
          cards.find((c) => c.id === hero.id)?.card.setPicked(true);
          showCastles();
        }),
      };
    });
    cards.find((c) => c.id === this.prefs.hero)?.card.setPicked(true);

    const levels = (['easy', 'normal', 'hard'] as const).map((level, i) => {
      const button = this.overlayButton(t(level), 'plain', at((i - 1) * 11, -0.005, 1.15), () => {
        this.prefs.difficulty = level;
        this.savePrefs();
        paintLevels();
      }, 0.212);
      return { level, button };
    });
    const paintLevels = (): void => {
      for (const { level, button } of levels) button.set(t(level), level === this.prefs.difficulty ? 'main' : 'plain');
    };
    paintLevels();
    const saved = hasSavedGame(SAVE_KEY);
    this.overlayButton(t('startGame'), 'main', at(0, -0.11, 1.1), () => this.start(this.prefs.hero, this.rival), 0.4);
    if (saved) this.overlayButton(t('continueGame'), 'plain', at(-7.2, -0.215, 1.06), () => this.resume(), 0.255);
    this.overlayButton(vt('exitVr'), 'plain', at(saved ? 7.2 : 0, -0.215, 1.06), () => this.deps.onExit(), 0.255);
  }

  private start(hero: HeroId, rival: HeroId): void {
    const { difficulty } = this.prefs;
    this.begin(
      new LocalSession({
        kind: 'ai',
        difficulty,
        saveKey: SAVE_KEY,
        seats: [
          { nickname: settings.get().nickname.trim() || t('you'), hero },
          { nickname: t('aiName', { level: t(difficulty) }), hero: rival, isAi: true },
        ],
      }),
    );
    if (this.guide) this.hint(vt('goal', { n: this.view?.rules.keepWin ?? 100 }), 6);
  }

  private resume(): void {
    const session = LocalSession.resume(SAVE_KEY);
    if (session) this.begin(session);
    else this.openMenu();
  }

  private begin(session: LocalSession): void {
    this.endSession();
    this.closeOverlay();
    this.session = session;
    this.showTable(true);
    signText(this.banner, '');
    this.leave.set(vt('leave'));
    audio.music('battle');
    void this.raiseCastles(session.seats.map((s) => s.hero));
    session.subscribe((e) => this.onSession(e));
  }

  private endSession(): void {
    this.run++;
    this.session?.leave();
    this.session = null;
    this.view = null;
    this.queue = [];
    this.playing = false;
    this.release();
    this.selected = null;
    for (const card of this.hand) this.dropCard(card);
    this.hand = [];
  }

  private confirmLeave(): void {
    if (this.view?.phase === 'finished') return this.openMenu();
    this.openOverlay();
    this.overlaySign(vt('leaveConfirm'), at(0, 0.08, 1.05), 0.8, PAPER, 200);
    this.overlayButton(vt('stay'), 'main', at(-11, -0.13, 1), () => {
      this.closeOverlay();
      // A choice that was open comes back.
      this.refresh();
    }, 0.32);
    this.overlayButton(vt('leave'), 'danger', at(11, -0.13, 1), () => this.openMenu(), 0.32);
  }

  // --- Castles ---------------------------------------------------------------

  private readonly heroes: (HeroId | null)[] = [null, null];

  private async raiseCastles(heroes: HeroId[]): Promise<void> {
    await Promise.all(
      heroes.slice(0, 2).map(async (hero, i) => {
        if (this.heroes[i] === hero) {
          this.castles[i]?.setFallen(false);
          return;
        }
        this.heroes[i] = hero;
        try {
          const castle = await Castle3D.load(hero);
          // Another hero was picked while this one was loading.
          if (this.heroes[i] !== hero) return castle.dispose();
          this.castles[i]?.dispose();
          this.castles[i] = castle;
          const { keep, wall } = this.heights[i]!;
          castle.set(keep, wall, true);
          this.spots[i]!.add(castle.group);
        } catch {
          this.heroes[i] = null;
          this.say(vt('noCastle'), 3);
        }
      }),
    );
  }

  private setHeights(seat: PlayerId, keep: number, wall: number, now = false): void {
    this.heights[seat] = { keep: Math.max(0, keep), wall: Math.max(0, wall) };
    this.castles[seat]?.set(this.heights[seat]!.keep, this.heights[seat]!.wall, now);
    this.drawLabel(seat);
  }

  /** A point of a castle in the field: the ground, the middle of the Wall or the top of the Keep. */
  private point(seat: PlayerId, part: 'ground' | 'wall' | 'keep' | 'top'): THREE.Vector3 {
    const spot = this.spots[seat]!;
    const castle = this.castles[seat];
    const local = new THREE.Vector3();
    if (part === 'wall') local.set(seat ? -1.1 : 1.1, (castle?.wallTop ?? 0.6) * 0.6, 1.1);
    else if (part === 'keep') local.set(0, (castle?.keepTop ?? 2) * 0.62, 0.55);
    else if (part === 'top') local.set(0, castle?.keepTop ?? 2, 0.2);
    return local.applyAxisAngle(new THREE.Vector3(0, 1, 0), spot.rotation.y).add(spot.position);
  }

  private drawLabel(seat: PlayerId): void {
    const { keep, wall } = this.heights[seat]!;
    const who = this.session?.seats[seat];
    const p = this.view?.players[seat];
    if (!who || !p) return;
    const notes: string[] = [];
    if (p.shield > 0) notes.push(`${vt('shield')} ${p.shield}`);
    if (p.burn > 0) notes.push(`${vt('burn')} ${p.burn}`);
    for (const r of RESOURCES) if (p.frost[r] > 0) notes.push(`${vt('frost')} ${L(RESOURCE_NAMES[r])} ${p.frost[r]}`);
    if (p.rust > 0) notes.push(`${vt('rust')} ${p.rust}`);
    for (const e of p.enchantments) notes.push(`${L(getCard(e.cardId).name)} ${enchantmentLife(e)}`);
    const active = this.view?.active === seat && this.view.phase !== 'finished';
    const charge = Math.min(1, p.ultimateCharge / Math.max(1, p.ultimateThreshold));
    const goal = this.view?.rules.keepWin ?? 100;
    this.labels[seat]!.draw(JSON.stringify([keep, wall, who.nickname, who.hero, p.resources, p.workers, charge, notes, active]), (g) => {
      plate(g, 800, 440, active ? '#ffe08a' : heroCss(who.hero));
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const half = (x: number, name: string, value: string, color: string): void => {
        g.fillStyle = PAPER;
        g.font = `700 40px ${BODY}`;
        g.fillText(name, x, 40);
        g.fillStyle = color;
        g.font = `700 112px ${TITLE}`;
        g.fillText(value, x, 118);
      };
      half(215, L(TERMS.keep), String(keep), keep <= 15 ? '#ff7a62' : GOLD);
      half(585, L(TERMS.wall), String(wall), '#cfd8e2');
      const bar = (y: number, h: number, share: number, color: string): void => {
        g.fillStyle = 'rgba(255,255,255,0.16)';
        g.fillRect(40, y, 720, h);
        g.fillStyle = color;
        g.fillRect(40, y, 720 * Math.min(1, share), h);
      };
      // How far the Keep is from winning.
      bar(182, 11, keep / goal, GOLD);
      g.textAlign = 'left';
      RESOURCES.forEach((r, i) => {
        const x = 40 + i * 248;
        drawEmblem(g, r, x, 210, 78);
        g.fillStyle = RESOURCE_COLOR[r];
        g.font = `700 66px ${TITLE}`;
        const n = String(p.resources[r]);
        g.fillText(n, x + 84, 252);
        const wide = g.measureText(n).width;
        g.fillStyle = PAPER;
        g.font = `700 36px ${BODY}`;
        g.fillText(`+${p.workers[r]}`, x + 94 + wide, 260);
      });
      g.font = `700 38px ${BODY}`;
      g.fillStyle = charge >= 1 ? '#ffe08a' : '#d9b98a';
      g.fillText(t('ultimate'), 40, 326);
      const from = 56 + g.measureText(t('ultimate')).width;
      g.fillStyle = 'rgba(255,255,255,0.16)';
      g.fillRect(from, 320, 760 - from, 13);
      g.fillStyle = charge >= 1 ? '#ffe08a' : '#c98a3a';
      g.fillRect(from, 320, (760 - from) * charge, 13);
      g.fillStyle = '#d9c8ff';
      g.font = `700 48px ${BODY}`;
      g.fillText(notes.join(' · ') || who.nickname, 40, 390, 720);
    });
  }

  // --- The game --------------------------------------------------------------

  private onSession(e: SessionEvent): void {
    if (e.type === 'state') {
      this.queue.push(e);
      if (!this.playing) void this.drain();
    } else if (e.type === 'error') {
      audio.play('error');
      this.say(e.message, 2.5);
      this.refresh();
    }
  }

  /** Shows what happened, one state after another, then lets the session go on. */
  private async drain(): Promise<void> {
    const run = this.run;
    this.playing = true;
    this.refresh();
    while (this.queue.length) {
      const { view, events } = this.queue.shift()!;
      const first = !this.view || events.some((e) => e.type === 'gameStarted');
      if (first) {
        this.view = view;
        this.castles.forEach((c) => c?.setFallen(false));
        for (const seat of [0, 1]) this.setHeights(seat, view.players[seat]!.keep, view.players[seat]!.wall, true);
      }
      for (const event of events) {
        await this.show(event, view);
        if (run !== this.run) return;
      }
      this.view = view;
      for (const seat of [0, 1]) this.setHeights(seat, view.players[seat]!.keep, view.players[seat]!.wall);
      this.syncHand();
    }
    this.playing = false;
    this.refresh();
    const view = this.view!;
    if (view.phase === 'finished') return this.showResult(view);
    const legal = legalActions(view);
    if (legal.length === 1 && legal[0]!.type === 'endTurn') {
      // Nothing left to do this turn: no need to press "End turn".
      await this.deps.effects.wait(350);
      if (run === this.run && !this.playing) this.act({ type: 'endTurn', player: ME });
      return;
    }
    this.session?.idle();
  }

  private act(action: PlayerAction): void {
    if (this.playing || !this.session) return;
    this.selected = null;
    this.session.act(action);
  }

  private get myMove(): boolean {
    const view = this.view;
    return !!view && !this.playing && view.phase === 'action' && view.active === ME && (view.actionsLeft ?? 1) > 0;
  }

  private statusHeld = 0;
  /** A played card is being read in the middle, where the line of help would cross it. */
  private staged = false;
  /** First game in VR: the sign explains what to do until a card has been played by hand. */
  private guide = ((): boolean => {
    try {
      return !localStorage.getItem(GUIDE_KEY);
    } catch {
      return true;
    }
  })();

  private hint(text: string, seconds: number): void {
    signText(this.status, text, { size: 46 });
    this.statusHeld = this.time + seconds;
  }

  private statusText(view: PlayerView): string {
    if (this.playing || view.phase === 'finished') return '';
    if (view.active !== ME) return vt('thinking');
    if (!this.myMove) return '';
    if (!this.guide) return vt('yourMove');
    return Math.floor(this.time / 5) % 2 ? vt('guideRead') : vt('guideGrab');
  }

  /** What letting go of the held card would do now. */
  private aimOf(held: Held): 'play' | 'discard' | 'back' {
    if (held.pointer.ray.intersectObject(this.pile.mesh).length > 0) return 'discard';
    const end = this.reach(held.pointer, this.scratch);
    return end.y > HAND_Y + 0.2 || end.length() > HAND_R + 0.35 ? 'play' : 'back';
  }

  /** Everything that depends on whose move it is. */
  private refresh(): void {
    const view = this.view;
    if (!view || !this.session) return;
    for (const seat of [0, 1]) this.drawLabel(seat);
    const legal = this.playing ? [] : legalActions(view);
    const main = !this.selected && !this.overlay;
    this.ready.mesh.visible = main && legal.some((a) => a.type === 'endTurn');
    this.ultimate.mesh.visible = main && legal.some((a) => a.type === 'ultimate');
    if (this.ready.mesh.visible) this.ready.set(vt('end'));
    if (this.ultimate.mesh.visible) this.ultimate.set(t('ultimate'));
    const showPick = !!this.selected && this.myMove;
    this.play.mesh.visible = this.discard.mesh.visible = showPick;
    if (showPick) {
      this.play.set(t('play'), playBlocker(view, ME, this.selected!.id) ? 'plain' : 'main');
      this.discard.set(t('discard'));
    }
    if (this.time >= this.statusHeld && !this.held) signText(this.status, this.selected || this.overlay ? '' : this.statusText(view), { size: 46 });
    signText(this.pile, vt('discardHere'), { size: 50, color: this.held ? '#ffb09a' : '#9c93a8' });
    for (const card of this.hand) {
      void card.paint(effectiveCost(view, ME, card.id), !!playBlocker(view, ME, card.id), isBoostActive(view, ME, card.id));
    }
    if (!this.playing && view.phase === 'choice' && view.pending?.player === ME && !this.overlay) this.openChoice(view);
  }

  private say(text: string, seconds = 2, color: string = GOLD): void {
    signText(this.banner, text, { color, size: 84, bare: true });
    this.bannerUntil = this.time + seconds;
  }

  // --- The hand --------------------------------------------------------------

  private newCard(uid: number, id: string): HandCard {
    const spot = new THREE.Mesh(this.cardGeometry);
    // The ray meets it, the eye does not.
    spot.visible = false;
    this.deps.table.add(spot);
    const card = Object.assign(new CardMesh(this.cardGeometry, this.back, id), { uid, id, spot, hovered: false }) as unknown as HandCard;
    card.target = {
      object: spot,
      active: () => !this.overlay && !this.held && this.hand.includes(card),
      hover: (on) => {
        card.hovered = on;
        if (on) audio.play('uiHover');
      },
      press: (pointer) => this.grab(card, pointer),
    };
    this.deps.pointers.targets.add(card.target);
    this.deps.table.add(card.group);
    card.group.position.copy(at(EDGE, HAND_Y, HAND_R));
    return card;
  }

  private dropCard(card: HandCard): void {
    this.deps.pointers.targets.delete(card.target);
    card.spot.removeFromParent();
    card.dispose();
  }

  private syncHand(): void {
    const cards = this.view?.players[ME]?.hand ?? [];
    const old = new Map(this.hand.map((c) => [c.uid, c]));
    this.hand = cards.flatMap(({ uid, cardId }) => {
      if (!cardId) return [];
      const kept = old.get(uid);
      old.delete(uid);
      return [kept ?? this.newCard(uid, cardId)];
    });
    for (const card of old.values()) {
      if (this.held?.card === card) this.release();
      if (this.selected === card) this.selected = null;
      this.dropCard(card);
    }
    this.layHand();
  }

  private layHand(): void {
    const step = (HAND_STEP / HAND_R) * (180 / Math.PI);
    this.hand.forEach((card, i) => {
      const angle = (i - (this.hand.length - 1) / 2) * Math.min(step, 100 / Math.max(1, this.hand.length));
      this.place(card.spot, at(angle, HAND_Y, HAND_R));
      card.goal.pos.copy(card.spot.position);
    });
  }

  private grab(card: HandCard, pointer: Pointer): void {
    if (!this.myMove) {
      // Cards can still be read while the rival plays.
      this.select(card);
      return;
    }
    pointer.busy = true;
    pointer.pulse(0.6, 35);
    audio.play('cardSelect');
    this.held = { card, pointer, since: this.time, from: card.spot.position.clone() };
    if (this.selected !== card) this.selected = null;
    this.refresh();
  }

  private select(card: HandCard): void {
    this.selected = this.selected === card ? null : card;
    audio.play('cardSelect');
    this.refresh();
  }

  private release(): Held | null {
    const held = this.held;
    this.held = null;
    if (held) held.pointer.busy = false;
    return held;
  }

  /** Where the ray ends at arm's length, in the table's space. */
  private reach(pointer: Pointer, out: THREE.Vector3): THREE.Vector3 {
    const { origin, direction } = pointer.ray.ray;
    return this.deps.table.worldToLocal(out.copy(origin).addScaledVector(direction, 0.72));
  }

  /** The trigger was let go: play, discard, or put the card back. */
  drop(pointer: Pointer): void {
    if (this.held?.pointer !== pointer) return;
    const { card, since, from } = this.release()!;
    const end = this.reach(pointer, new THREE.Vector3());
    const moved = end.distanceTo(from);
    const aim = this.aimOf({ card, pointer, since, from });
    if (aim === 'discard') this.discardCard(card);
    // A short press reads the card; dragged up or away from the hand, it is played.
    else if (this.time - since < 0.35 && moved < 0.35) this.select(card);
    else if (aim === 'play') this.playCard(card);
    else this.refresh();
  }

  private playCard(card: HandCard): void {
    const view = this.view;
    if (!view || !this.myMove) return this.refresh();
    const blocker = playBlocker(view, ME, card.id);
    if (blocker) {
      audio.play('error');
      const resource = L(RESOURCE_NAMES[costResource(card.id)]);
      const text =
        blocker.code === 'cannotAfford'
          ? t('blockedCannotAfford', { resource, cost: effectiveCost(view, ME, card.id) })
          : blocker.code === 'schoolBanned'
            ? t('blockedSchoolBanned')
            : t('blockedNothingToCopy');
      this.say(text, 2.4, '#ff9a8a');
      this.refresh();
      return;
    }
    if (this.guide) {
      this.guide = false;
      try {
        localStorage.setItem(GUIDE_KEY, '1');
      } catch {
        // It will be explained again next time.
      }
    }
    this.act({ type: 'play', player: ME, uid: card.uid });
  }

  private discardCard(card: HandCard): void {
    if (!this.myMove) return this.refresh();
    this.act({ type: 'discard', player: ME, uid: card.uid });
  }

  // --- What happened ---------------------------------------------------------

  private name = (seat: PlayerId): string => this.session?.seats[seat]?.nickname ?? '';
  private pan = (seat: PlayerId): { pan: number } => ({ pan: seat ? 0.5 : -0.5 });

  /** The played card flies to the middle, is read, and goes off to the castle it touches. */
  private async flyCard(seat: PlayerId, cardId: string, uid: number, cost: number): Promise<void> {
    const { effects, table, field } = this.deps;
    const own = this.hand.find((c) => c.uid === uid);
    let card: CardMesh;
    if (seat === ME && own) {
      this.hand = this.hand.filter((c) => c !== own);
      this.deps.pointers.targets.delete(own.target);
      own.spot.removeFromParent();
      card = own;
      this.layHand();
    } else {
      card = new CardMesh(this.cardGeometry, this.back, cardId);
      table.add(card.group);
      card.group.position.copy(table.worldToLocal(field.localToWorld(this.point(seat, 'top'))));
      card.group.scale.setScalar(0.4);
    }
    const run = this.run;
    try {
      await card.paint(cost, false, false);
      const from = card.group.position.clone();
      const scale = card.group.scale.x;
      const stage = at(0, 0.04, 1.25);
      audio.play('cardPlay');
      this.staged = true;
      const face = (): void => this.faceEyes(card.group);
      await effects.tween(420, (k) => {
        card.group.position.lerpVectors(from, stage, easeOut(k));
        card.group.scale.setScalar(scale + (2.5 - scale) * easeOut(k));
        face();
      });
      const def = getCard(cardId);
      this.lastSchool = def.school;
      this.lastCard = cardId;
      audio.play(SCHOOL_CUE[def.school]);
      await effects.wait(seat === ME ? 650 : 1700);
      if (run !== this.run) return;
      const gone = table.worldToLocal(field.localToWorld(this.point(seat, 'top')));
      await effects.tween(300, (k) => {
        card.group.position.lerpVectors(stage, gone, easeInOut(k));
        card.group.scale.setScalar(2.5 * (1 - k) + 0.05);
        face();
      });
    } finally {
      this.staged = false;
      card.dispose();
    }
  }

  private faceEyes(object: THREE.Object3D): void {
    this.scratch.copy(object.position);
    object.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(), this.scratch, new THREE.Vector3(0, 1, 0)));
  }

  /** A number that rises over a castle. */
  private float(seat: PlayerId, text: string, color: string, part: 'wall' | 'keep'): void {
    const panel = new Panel(420, 160, 1.25);
    signText(panel, text, { color, size: 120, bare: true });
    const from = this.point(seat, part).add(new THREE.Vector3(0, 0.3, 0.9));
    this.deps.field.add(panel.mesh);
    void this.deps.effects
      .tween(1500, (k) => {
        panel.mesh.position.copy(from).y += easeOut(k) * 1.1;
        panel.mesh.lookAt(this.head);
        panel.mesh.material.opacity = Math.min(1, (1 - k) * 2.5);
      })
      .then(() => panel.dispose());
  }

  private async hit(e: Extract<GameEvent, { type: 'damage' }>): Promise<void> {
    const { effects } = this.deps;
    const lost = e.wallLoss + e.keepLoss;
    const big = lost >= 12 || e.cause === 'ultimate';
    const onKeep = e.keepLoss > 0 && (e.wallLoss === 0 || e.kind === 'piercing');
    const to = this.point(e.target, onKeep ? 'keep' : 'wall');
    const side = this.pan(e.target);
    if (e.cause !== 'burn') {
      const kind: Shot = e.cause === 'ultimate' || this.lastSchool === 'arcano' ? 'magic' : ARROWS.test(this.lastCard) ? 'arrows' : 'stone';
      audio.play(kind === 'magic' ? 'launchArcane' : 'launch', 0.5, this.pan(e.source));
      await effects.shoot(kind, this.point(e.source, 'top'), to, e.cause === 'ultimate' ? '#ffd873' : SCHOOL_COLOR[this.lastSchool], big);
    }
    if (e.blocked) {
      audio.play('blocked', 0.5, side);
      effects.burst(to, '#9fd4ff', 50, 2);
      this.float(e.target, vt('blocked'), '#bfe2ff', 'wall');
      return effects.wait(450);
    }
    const now = this.heights[e.target]!;
    this.setHeights(e.target, now.keep - e.keepLoss, now.wall - e.wallLoss);
    if (e.cause === 'burn') audio.play('burn', 0.5, side);
    else audio.play(big ? 'hitBig' : e.kind === 'piercing' ? 'pierce' : 'hit', Math.min(1, lost / 14), side);
    // What the player feels when their own castle is hit. The view itself never shakes.
    if (e.target === ME) for (const p of this.deps.pointers.all) p.pulse(Math.min(1, 0.3 + lost / 20), 90 + lost * 6);
    effects.burst(to, e.cause === 'burn' ? '#ff8a3a' : '#ffc27a', 22 + lost, 2.4);
    if (lost > 0) {
      effects.crumble(to, '#8f8068', Math.min(22, 4 + lost));
      audio.play('crumble', Math.min(1, lost / 20), side);
    }
    if (e.wallLoss > 0) this.float(e.target, `−${e.wallLoss}`, '#dfe6ee', 'wall');
    if (e.keepLoss > 0) this.float(e.target, `−${e.keepLoss}`, '#ff8a70', 'keep');
    await effects.wait(520);
  }

  private async show(e: GameEvent, next: PlayerView): Promise<void> {
    const { effects } = this.deps;
    switch (e.type) {
      case 'turnStarted': {
        const mine = e.player === ME;
        // Resources and statuses of the new turn show at once.
        if (this.view) this.view = { ...this.view, active: e.player };
        audio.play(mine ? 'yourTurn' : 'theirTurn');
        this.say(mine ? t('yourTurn') : this.name(e.player), 1.6, mine ? GOLD : '#ff9a8a');
        return effects.wait(450);
      }
      case 'cardPlayed':
        await this.flyCard(e.player, e.cardId, e.uid, e.cost);
        if (e.combo) audio.play('combo');
        return;
      case 'cardDiscarded': {
        audio.play('cardDiscard');
        this.say(describeEvent(e, this.name) ?? '', 1.8, PAPER);
        const own = this.hand.find((c) => c.uid === e.uid);
        if (own) {
          this.hand = this.hand.filter((c) => c !== own);
          const from = own.group.position.clone();
          const to = at(EDGE, HAND_Y, HAND_R);
          await effects.tween(280, (k) => {
            own.group.position.lerpVectors(from, to, easeInOut(k));
            own.group.scale.setScalar(1 - k * 0.7);
          });
          this.dropCard(own);
          this.layHand();
          return;
        }
        return effects.wait(700);
      }
      case 'cardsDrawn':
        if (e.player === ME) audio.play('cardDraw');
        return;
      case 'built': {
        const h = this.heights[e.player]!;
        const keep = e.target === 'keep';
        this.setHeights(e.player, h.keep + (keep ? e.amount : 0), h.wall + (keep ? 0 : e.amount));
        audio.play(e.amount >= 15 ? 'buildBig' : 'build', Math.min(1, e.amount / 14), this.pan(e.player));
        effects.rise(this.point(e.player, 'ground'), keep ? '#ffd873' : '#dfe6ee', keep ? 3.4 : 1.4, 26 + e.amount * 2, keep ? 0.9 : 1.6);
        this.float(e.player, `+${e.amount}`, keep ? '#ffe08a' : '#eef3f8', e.target);
        return effects.wait(750);
      }
      case 'damage':
        return this.hit(e);
      case 'structureLost': {
        const h = this.heights[e.player]!;
        const keep = e.target === 'keep';
        this.setHeights(e.player, h.keep - (keep ? e.amount : 0), h.wall - (keep ? 0 : e.amount));
        audio.play('crumble', 0.5, this.pan(e.player));
        effects.crumble(this.point(e.player, e.target), '#8f8068', Math.min(18, 4 + e.amount));
        this.float(e.player, `−${e.amount}`, '#dfe6ee', e.target);
        return effects.wait(500);
      }
      case 'wallsSwapped':
        audio.play('wallSwap');
        for (const seat of [0, 1]) this.setHeights(seat, this.heights[seat]!.keep, e.walls[seat] ?? 0);
        this.say(describeEvent(e, this.name) ?? '', 1.8);
        return effects.wait(900);
      case 'burnApplied':
      case 'frostApplied':
      case 'rustApplied':
      case 'shieldGained':
      case 'statusesCleansed': {
        const [cue, color] = (
          { burnApplied: ['burn', '#ff8a3a'], frostApplied: ['frost', '#9fe4ff'], rustApplied: ['enchant', '#c98a4a'], shieldGained: ['shield', '#8fc8ff'], statusesCleansed: ['cleanse', '#fff2c0'] } as const
        )[e.type];
        audio.play(cue, 0.5, this.pan(e.player));
        effects.rise(this.point(e.player, 'ground'), color, 2.6, 60);
        this.say(describeEvent(e, this.name) ?? '', 2, color);
        return effects.wait(750);
      }
      case 'enchantmentAdded':
        audio.play('enchant', 0.5, this.pan(e.player));
        effects.rise(this.point(e.player, 'ground'), '#c79aff', 3, 60);
        return effects.wait(500);
      case 'resourcesChanged':
      case 'workersChanged': {
        const line = describeEvent(e, this.name);
        if (!line) return;
        const gain = Object.values(e.delta).some((d) => (d ?? 0) > 0);
        audio.play(e.type === 'workersChanged' ? (gain ? 'worker' : 'workerLoss') : gain ? 'resource' : 'resourceLoss', 0.5, this.pan(e.player));
        this.say(line, 1.9, gain ? '#d8f0b0' : '#ffb09a');
        return effects.wait(650);
      }
      case 'ultimateUsed':
        audio.play('ultimate');
        this.say(e.player === ME ? t('ultimateUsedSelf') : t('ultimateUsedCall', { who: this.name(e.player) }), 2.6, '#ffe08a');
        effects.rise(this.point(e.player, 'ground'), '#ffd34d', 4.5, 150);
        return effects.wait(1300);
      case 'ultimateCharged':
        if (e.ready && e.player === ME) {
          audio.play('ultimateReady');
          this.say(t('ultimateReady'), 2);
        }
        return;
      case 'battleEventStarted': {
        const event = getBattleEvent(e.eventId);
        audio.play(EVENT_CUE[e.eventId] ?? 'event');
        this.say(`${L(event.name)}: ${L(event.text)}`, 4.5, '#ffe0a6');
        return effects.wait(2300);
      }
      case 'twilightRose':
        audio.play('twilightFall');
        audio.music('twilight');
        this.say(describeEvent(e, this.name) ?? '', 3, '#ff8a48');
        return effects.wait(1500);
      case 'diceRolled':
      case 'cardCopied':
      case 'extraTurnGranted':
      case 'extraPlayGranted':
      case 'enchantmentRemoved':
      case 'handRevealed':
        this.say(describeEvent(e, this.name) ?? '', 2);
        return effects.wait(900);
      case 'gameOver': {
        const fallen = next.players.findIndex((p) => p.keep <= 0);
        if (fallen < 0) return;
        audio.play('keepFall', 0.5, this.pan(fallen));
        const middle = this.point(fallen, 'keep');
        for (let i = 0; i < 4; i++) {
          effects.crumble(middle, '#8f8068', 12);
          effects.burst(middle, '#ffb070', 60, 3.6);
          await effects.wait(170);
        }
        this.castles[fallen]?.setFallen(true);
        return effects.wait(900);
      }
      default:
        return;
    }
  }

  // --- Choices and the end ---------------------------------------------------

  private openChoice(view: PlayerView): void {
    const pending = view.pending!;
    const pick = (option: string) => (): void => {
      this.closeOverlay();
      this.act({ type: 'choose', player: ME, option });
    };
    this.openOverlay();
    const title = {
      frostResource: t('chooseFrost'),
      discardFromHand: t('chooseDiscard'),
      destroyEnchantment: t('chooseEnchantment'),
      discardOwn: t('chooseDiscardOwn', { n: pending.progress?.left ?? 1 }),
    }[pending.kind];
    this.overlaySign(title, at(0, 0.3, 1.2), 0.95, GOLD, 150);
    const known = [...(pending.revealed ?? []), ...view.players[ME]!.hand];
    const options = pending.options.filter((o) => o !== 'done');
    options.forEach((option, i) => {
      const angle = (i - (options.length - 1) / 2) * 15;
      if (pending.kind === 'frostResource') {
        this.overlayButton(L(RESOURCE_NAMES[option as (typeof RESOURCES)[number]]), 'plain', at(angle * 1.2, 0.05, 1.1), pick(option), 0.3);
        return;
      }
      const cardId = pending.kind === 'destroyEnchantment' ? option : known.find((c) => String(c.uid) === option)?.cardId;
      if (cardId) this.overlayPicture(() => cardCanvas(cardId, { cost: getCard(cardId).cost }), 0.26, at(angle, 0.03, 1.1), pick(option));
    });
    if (pending.options.includes('done')) this.overlayButton(vt('done'), 'plain', at(0, -0.24, 1.05), pick('done'), 0.36);
    this.refresh();
  }

  private showResult(view: PlayerView): void {
    const winner = view.result?.winner ?? null;
    const won = winner === ME;
    audio.play(won ? 'victory' : 'defeat');
    audio.music(won ? 'victory' : 'defeat');
    if (winner !== null) this.deps.effects.rise(this.point(winner, 'ground'), '#ffe08a', 5, 200, 1.8);
    this.openOverlay();
    this.overlaySign(winner === null ? t('draw') : won ? t('victory') : t('defeat'), at(0, 0.24, 1.7), 1.2, won ? GOLD : '#ff9a8a', 200);
    this.overlayButton(t('rematch'), 'main', at(-12, -0.1, 1.2), () => {
      this.closeOverlay();
      audio.music('battle');
      this.session?.rematch();
    });
    this.overlayButton(t('mainMenu'), 'plain', at(12, -0.1, 1.2), () => this.openMenu());
  }

  // --- Every frame -----------------------------------------------------------

  /** `head`: the eyes, in world space. */
  update(dt: number, time: number, head: THREE.Vector3): void {
    this.time = time;
    this.head.copy(head);
    this.castles.forEach((castle, seat) => {
      castle?.update(dt, time);
      const label = this.labels[seat]!.mesh;
      label.position.y = (castle && !castle.isFallen ? castle.keepTop : 1.4) + 0.8;
      label.lookAt(head);
      const p = this.view?.players[seat];
      if (!p || !castle) return;
      const spot = this.point(seat, 'ground');
      if (p.burn > 0 && Math.random() < dt * 22) this.deps.effects.drift(spot, '#ff7a2a', 1.1);
      if (RESOURCES.some((r) => p.frost[r] > 0) && Math.random() < dt * 14) this.deps.effects.drift(spot, '#c4ecff', -0.6);
      if (p.shield > 0 && Math.random() < dt * 10) this.deps.effects.drift(spot, '#6fb4ff', 0.4);
    });
    this.status.mesh.visible = !!this.view && !this.overlay && !this.selected && !this.staged;
    if (this.bannerUntil && time > this.bannerUntil) {
      this.bannerUntil = 0;
      signText(this.banner, '');
    }
    if (this.statusHeld && time > this.statusHeld) {
      this.statusHeld = 0;
      this.refresh();
    }
    if (this.held) {
      const aim = this.aimOf(this.held);
      if (aim !== this.heldAim) {
        if (this.heldAim) this.held.pointer.pulse(0.4, 25);
        this.heldAim = aim;
        const [text, color] = { play: [vt('letGoPlay'), GOLD], discard: [vt('letGoDiscard'), '#ffb09a'], back: [vt('holdOut'), PAPER] }[aim] as [string, string];
        signText(this.status, text, { size: 46, color });
      }
    } else if (this.heldAim) {
      this.heldAim = null;
      this.refresh();
    } else if (this.guide && this.view && !this.statusHeld && !this.selected && !this.overlay) {
      signText(this.status, this.statusText(this.view), { size: 46 });
    }

    const follow = 1 - Math.exp(-dt * 14);
    for (const card of this.hand) {
      const { pos } = card.goal;
      let scale = 1;
      if (this.held?.card === card) {
        this.reach(this.held.pointer, pos);
        scale = 1.15;
      } else if (this.selected === card) {
        pos.copy(at(0, -0.06, 0.62));
        scale = 1.75;
      } else {
        pos.copy(card.spot.position);
        if (card.hovered && !this.held) {
          // Towards the eyes and up, large enough to read.
          pos.multiplyScalar(0.86).y += 0.13;
          scale = 1.6;
        }
      }
      card.group.position.lerp(pos, follow);
      card.group.scale.setScalar(card.group.scale.x + (scale - card.group.scale.x) * follow);
      this.faceEyes(card.group);
    }
  }
}
