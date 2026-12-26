import * as THREE from 'three';
import { RARITY_NAMES, SCHOOL_NAMES, getCard, getHero, type HeroId, type Rarity, type School } from '@cardcraft-castles/engine';
import { L } from '../app/i18n';
import { emblemFile, type EmblemName, SCHOOL_EMBLEM } from '../ui/assets';
import { heroCss } from '../ui/theme';
import { loadImage, textureOf } from './art';

/**
 * Everything flat in the VR scene: cards, signs and buttons. A headset cannot
 * show the page's HTML, so they are drawn on canvases with the game's fonts
 * and colours and used as textures.
 */

export const TITLE = "'Cinzel', Georgia, serif";
export const BODY = "'EB Garamond', Georgia, serif";
export const GOLD = '#f0c860';
export const PAPER = '#ece6d6';

export const CARD_RATIO = 7 / 5;
const CARD_W = 512;
const CARD_H = Math.round(CARD_W * CARD_RATIO);

export function loadFonts(): Promise<unknown> {
  return Promise.all([`700 40px ${TITLE}`, `500 40px ${BODY}`, `700 40px ${BODY}`].map((f) => document.fonts.load(f).catch(() => [])));
}

const emblems = new Map<EmblemName, HTMLImageElement>();
export async function loadEmblems(): Promise<void> {
  const names: EmblemName[] = ['piedra', 'acero', 'mana', 'hero'];
  await Promise.all(
    names.map(async (name) => {
      emblems.set(name, await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(emblemFile(name, 192))}`));
    }),
  );
}
export function drawEmblem(g: CanvasRenderingContext2D, name: EmblemName, x: number, y: number, size: number): void {
  const img = emblems.get(name);
  if (img) g.drawImage(img, x, y, size, size);
}

export function wrapText(g: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && g.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** The largest size (from `max` down to `min`) at which `text` fits the box, and its lines. */
function fitText(g: CanvasRenderingContext2D, text: string, font: (size: number) => string, box: { w: number; h: number }, max: number, min: number): { lines: string[]; size: number } {
  for (let size = max; ; size -= 2) {
    g.font = font(size);
    const lines = wrapText(g, text, box.w);
    const widest = Math.max(...lines.map((l) => g.measureText(l).width));
    if (size <= min || (lines.length * size * 1.12 <= box.h && widest <= box.w)) return { lines, size };
  }
}

function centred(g: CanvasRenderingContext2D, lines: string[], size: number, x: number, middle: number): void {
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const step = size * 1.12;
  lines.forEach((l, i) => g.fillText(l, x, middle + (i - (lines.length - 1) / 2) * step));
}

const SCHOOL_LOOK: Record<School, { top: string; bottom: string; accent: string }> = {
  construccion: { top: '#6b4a1f', bottom: '#2e1f0e', accent: '#e0a94a' },
  asalto: { top: '#5c2222', bottom: '#221012', accent: '#e36b5a' },
  arcano: { top: '#352a73', bottom: '#141032', accent: '#7fd6f2' },
};
const RARITY_LOOK: Record<Rarity, [string, string]> = {
  comun: ['#a59b88', '#4d473d'],
  rara: ['#c4def2', '#4f7da3'],
  epica: ['#d2aeff', '#6a35b0'],
  legendaria: ['#fff2a6', '#ff8a1f'],
  divina: ['#ffffff', '#f2cf6a'],
};

function cover(g: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number, top = 0.5): void {
  const k = Math.max(w / img.width, h / img.height);
  const sw = w / k;
  const sh = h / k;
  g.drawImage(img, (img.width - sw) / 2, (img.height - sh) * top, sw, sh, x, y, w, h);
}

function frame(g: CanvasRenderingContext2D, trim: [string, string], body: [string, string]): void {
  const metal = g.createLinearGradient(0, 0, CARD_W, CARD_H);
  metal.addColorStop(0, trim[0]);
  metal.addColorStop(0.45, trim[1]);
  metal.addColorStop(0.7, trim[0]);
  metal.addColorStop(1, trim[1]);
  g.fillStyle = metal;
  g.beginPath();
  g.roundRect(0, 0, CARD_W, CARD_H, 28);
  g.fill();
  const inside = g.createLinearGradient(0, 0, 0, CARD_H);
  inside.addColorStop(0, body[0]);
  inside.addColorStop(1, body[1]);
  g.fillStyle = inside;
  g.beginPath();
  g.roundRect(12, 12, CARD_W - 24, CARD_H - 24, 20);
  g.fill();
}

export interface CardLook {
  cost: number;
  /** Cannot be played now: shown dimmed. */
  dimmed?: boolean;
  /** Its stronger effect is on (Combo or its condition). */
  boosted?: boolean;
}

export async function cardCanvas(cardId: string, look: CardLook): Promise<HTMLCanvasElement> {
  const card = getCard(cardId);
  const art = await loadImage(card.art).catch(() => null);
  const c = document.createElement('canvas');
  c.width = CARD_W;
  c.height = CARD_H;
  const g = c.getContext('2d')!;
  const school = SCHOOL_LOOK[card.school];
  const trim = RARITY_LOOK[card.rarity];
  frame(g, look.boosted ? ['#ffffff', '#58d5ff'] : trim, [school.top, school.bottom]);

  g.save();
  g.beginPath();
  g.roundRect(26, 92, CARD_W - 52, 286, 14);
  g.fillStyle = '#0c0a10';
  g.fill();
  g.clip();
  if (art) cover(g, art, 26, 92, CARD_W - 52, 286, 0.35);
  g.restore();
  g.strokeStyle = trim[0];
  g.lineWidth = 4;
  g.beginPath();
  g.roundRect(26, 92, CARD_W - 52, 286, 14);
  g.stroke();

  g.fillStyle = '#fff6dd';
  g.shadowColor = '#000';
  g.shadowBlur = 6;
  const name = fitText(g, L(card.name), (s) => `700 ${s}px ${TITLE}`, { w: CARD_W - 150, h: 70 }, 40, 22);
  centred(g, name.lines, name.size, 112 + (CARD_W - 138) / 2, 53);
  g.shadowBlur = 0;

  g.fillStyle = school.accent;
  g.font = `700 25px ${BODY}`;
  centred(g, [`${L(SCHOOL_NAMES[card.school])} · ${L(RARITY_NAMES[card.rarity])}`], 25, CARD_W / 2, 399);

  g.fillStyle = '#eadfc4';
  g.beginPath();
  g.roundRect(26, 418, CARD_W - 52, CARD_H - 418 - 26, 14);
  g.fill();
  g.fillStyle = '#2a1d10';
  const text = fitText(g, L(card.text), (s) => `700 ${s}px ${BODY}`, { w: CARD_W - 84, h: CARD_H - 418 - 48 }, 50, 28);
  centred(g, text.lines, text.size, CARD_W / 2, 418 + (CARD_H - 418 - 26) / 2);

  // Cost: a round shield over the corner.
  g.fillStyle = '#17120c';
  g.strokeStyle = trim[0];
  g.lineWidth = 6;
  g.beginPath();
  g.arc(64, 64, 50, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  drawEmblem(g, SCHOOL_EMBLEM[card.school], 32, 14, 64);
  g.font = `800 54px ${TITLE}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 9;
  g.strokeStyle = '#17120c';
  g.lineJoin = 'round';
  g.strokeText(String(look.cost), 64, 82);
  g.fillStyle = look.cost < card.cost ? '#9dff9a' : look.cost > card.cost ? '#ff9a8a' : '#ffffff';
  g.fillText(String(look.cost), 64, 82);

  if (look.dimmed) {
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = 'rgba(8,8,14,0.55)';
    g.fillRect(0, 0, CARD_W, CARD_H);
  }
  return c;
}

export async function heroCanvas(hero: HeroId, picked: boolean): Promise<HTMLCanvasElement> {
  const def = getHero(hero);
  const art = await loadImage(def.art).catch(() => null);
  const c = document.createElement('canvas');
  c.width = CARD_W;
  c.height = CARD_H;
  const g = c.getContext('2d')!;
  frame(g, picked ? ['#fff6b8', '#ffc933'] : ['#8d8474', '#4d473d'], ['#1d3a4d', '#0d1a24']);
  g.save();
  g.beginPath();
  g.roundRect(22, 22, CARD_W - 44, CARD_H - 44, 16);
  g.clip();
  if (art) cover(g, art, 22, 22, CARD_W - 44, CARD_H - 230, 0.2);
  g.fillStyle = '#101a24';
  g.fillRect(22, CARD_H - 210, CARD_W - 44, 190);
  g.fillStyle = heroCss(hero);
  g.fillRect(22, CARD_H - 212, CARD_W - 44, 8);
  if (!picked) {
    g.fillStyle = 'rgba(8,10,18,0.35)';
    g.fillRect(0, 0, CARD_W, CARD_H);
  }
  g.restore();
  g.fillStyle = picked ? GOLD : PAPER;
  const name = fitText(g, L(def.name), (s) => `700 ${s}px ${TITLE}`, { w: CARD_W - 70, h: 60 }, 46, 26);
  centred(g, name.lines, name.size, CARD_W / 2, CARD_H - 172);
  g.fillStyle = PAPER;
  const text = fitText(g, L(def.text), (s) => `500 ${s}px ${BODY}`, { w: CARD_W - 68, h: 106 }, 32, 17);
  centred(g, text.lines, text.size, CARD_W / 2, CARD_H - 84);
  return c;
}

export function cardBackCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = CARD_W;
  c.height = CARD_H;
  const g = c.getContext('2d')!;
  frame(g, ['#e3b656', '#6b4a1f'], ['#2a1c3c', '#100c1e']);
  g.strokeStyle = 'rgba(227,182,86,0.6)';
  g.lineWidth = 5;
  g.beginPath();
  g.roundRect(44, 44, CARD_W - 88, CARD_H - 88, 18);
  g.stroke();
  drawEmblem(g, 'hero', CARD_W / 2 - 100, CARD_H / 2 - 100, 200);
  return c;
}

/** A sign in the world: a canvas on a plane, redrawn when its content changes. */
export class Panel {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  protected readonly canvas = document.createElement('canvas');
  private readonly texture: THREE.Texture;
  private key: string | null = null;

  /** Canvas size in pixels and width in metres. */
  constructor(
    readonly w: number,
    readonly h: number,
    readonly metres: number,
  ) {
    this.canvas.width = w;
    this.canvas.height = h;
    this.texture = textureOf(this.canvas);
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(metres, (metres * h) / w),
      new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide }),
    );
    this.mesh.renderOrder = 5;
  }

  /** `key` stands for the content: with the same one nothing is drawn or uploaded again. */
  draw(key: string, paint: (g: CanvasRenderingContext2D) => void): void {
    if (key === this.key) return;
    this.key = key;
    const g = this.canvas.getContext('2d')!;
    g.reset();
    paint(g);
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.texture.dispose();
  }
}

export function plate(g: CanvasRenderingContext2D, w: number, h: number, border = '#a07a38', fill = 'rgba(14,14,26,0.88)'): void {
  g.beginPath();
  g.roundRect(5, 5, w - 10, h - 10, 26);
  g.fillStyle = fill;
  g.fill();
  g.strokeStyle = border;
  g.lineWidth = 6;
  g.stroke();
}

export class Button extends Panel {
  private label = '';
  hovered = false;
  enabled = true;
  /** `main`: gold. `plain`: dark. `danger`: red. */
  constructor(
    metres: number,
    private style: 'main' | 'plain' | 'danger' = 'plain',
    w = 512,
    h = 128,
  ) {
    super(w, h, metres);
  }

  set(label: string, style = this.style): this {
    this.label = label;
    this.style = style;
    this.paint();
    return this;
  }

  hover(on: boolean): void {
    if (this.hovered === on) return;
    this.hovered = on;
    this.mesh.scale.setScalar(on ? 1.06 : 1);
    this.paint();
  }

  private paint(): void {
    this.draw(`${this.label}|${this.style}|${this.hovered}`, (g) => {
      const fill = { main: this.hovered ? '#ffd976' : '#dba83f', plain: this.hovered ? '#3b4468' : '#20243c', danger: this.hovered ? '#b04038' : '#7c2a26' }[this.style];
      plate(g, this.w, this.h, this.style === 'main' ? '#fff0b8' : '#a07a38', fill);
      g.fillStyle = this.style === 'main' ? '#2a1a06' : PAPER;
      const text = fitText(g, this.label, (s) => `700 ${s}px ${TITLE}`, { w: this.w - 60, h: this.h - 26 }, 52, 24);
      centred(g, text.lines, text.size, this.w / 2, this.h / 2 + 2);
    });
  }
}

/** A line or two of text on a plate (or bare, with an outline). */
export function signText(panel: Panel, text: string, opts: { color?: string; size?: number; bare?: boolean } = {}): void {
  panel.draw(`${text}|${opts.color ?? ''}`, (g) => {
    if (!text) return;
    if (!opts.bare) plate(g, panel.w, panel.h);
    const fit = fitText(g, text, (s) => `700 ${s}px ${TITLE}`, { w: panel.w - 60, h: panel.h - 30 }, opts.size ?? 60, 22);
    if (opts.bare) {
      g.strokeStyle = 'rgba(10,6,4,0.9)';
      g.lineWidth = fit.size * 0.2;
      g.lineJoin = 'round';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      fit.lines.forEach((l, i) => g.strokeText(l, panel.w / 2, panel.h / 2 + (i - (fit.lines.length - 1) / 2) * fit.size * 1.12));
    }
    g.fillStyle = opts.color ?? PAPER;
    centred(g, fit.lines, fit.size, panel.w / 2, panel.h / 2);
  });
}
