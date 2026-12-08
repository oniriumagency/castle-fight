import { Texture } from 'pixi.js';

/**
 * Procedural textures for the battlefield, painted once on 2D canvases:
 * stone courses for keeps and walls, sky gradients, soft cloud puffs and
 * radial glows. Nothing here comes from another game.
 */

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

/** Deterministic pseudo-random so textures look the same on every load. */
function rand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface StoneStyle {
  base: [number, number, number];
  variance: number;
  mortar: string;
  seed: number;
  brickW: number;
  brickH: number;
}

export const KEEP_STONE: StoneStyle = { base: [214, 196, 160], variance: 26, mortar: '#6d5f4a', seed: 7, brickW: 34, brickH: 15 };
export const WALL_STONE: StoneStyle = { base: [150, 140, 128], variance: 22, mortar: '#4a433b', seed: 11, brickW: 40, brickH: 17 };

/** Tileable brickwork. Width and height are whole multiples of a brick so it repeats cleanly. */
export function stoneTexture(style: StoneStyle): Texture {
  const cols = 4;
  const rows = 6;
  const w = style.brickW * cols;
  const h = style.brickH * rows;
  const [c, g] = canvas(w, h);
  const r = rand(style.seed);
  g.fillStyle = style.mortar;
  g.fillRect(0, 0, w, h);
  for (let row = 0; row < rows; row++) {
    const offset = row % 2 ? style.brickW / 2 : 0;
    for (let col = -1; col <= cols; col++) {
      const x = col * style.brickW + offset;
      const y = row * style.brickH;
      const v = (r() - 0.5) * style.variance;
      const [cr, cg, cb] = style.base.map((ch) => Math.max(0, Math.min(255, ch + v + (r() - 0.5) * 6)));
      g.fillStyle = `rgb(${cr},${cg},${cb})`;
      g.fillRect(x + 1, y + 1, style.brickW - 2, style.brickH - 2);
      // Light from the upper left: bright top edge, dark bottom edge.
      g.fillStyle = 'rgba(255,255,240,0.18)';
      g.fillRect(x + 1, y + 1, style.brickW - 2, 2);
      g.fillStyle = 'rgba(0,0,0,0.22)';
      g.fillRect(x + 1, y + style.brickH - 3, style.brickW - 2, 2);
      // Weathering speckles.
      for (let i = 0; i < 10; i++) {
        g.fillStyle = r() > 0.5 ? 'rgba(0,0,0,0.10)' : 'rgba(255,255,255,0.08)';
        g.fillRect(x + 2 + r() * (style.brickW - 5), y + 2 + r() * (style.brickH - 5), 1 + r() * 2, 1 + r() * 2);
      }
    }
  }
  const texture = Texture.from(c);
  texture.source.addressMode = 'repeat';
  return texture;
}

/** Vertical shading for a tower: dark edges, lit left side. Stretched over the stone. */
export function towerShadeTexture(): Texture {
  const [c, g] = canvas(64, 4);
  const grad = g.createLinearGradient(0, 0, 64, 0);
  grad.addColorStop(0, 'rgba(255,240,210,0.10)');
  grad.addColorStop(0.18, 'rgba(255,240,210,0.0)');
  grad.addColorStop(0.6, 'rgba(10,8,20,0.10)');
  grad.addColorStop(1, 'rgba(10,8,20,0.55)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 4);
  return Texture.from(c);
}

/**
 * Sky gradients and glows are asked for again on every battle event; each one
 * is painted once and reused, so a long game does not pile up GPU textures.
 */
const painted = new Map<string, Texture>();

function once(key: string, paint: () => Texture): Texture {
  let texture = painted.get(key);
  if (!texture) {
    texture = paint();
    painted.set(key, texture);
  }
  return texture;
}

/** Top to bottom gradient used for skies. */
export function gradientTexture(stops: [number, string][], height = 256): Texture {
  return once(`gradient|${height}|${JSON.stringify(stops)}`, () => paintGradient(stops, height));
}

function paintGradient(stops: [number, string][], height: number): Texture {
  const [c, g] = canvas(4, height);
  const grad = g.createLinearGradient(0, 0, 0, height);
  for (const [at, color] of stops) grad.addColorStop(at, color);
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, height);
  return Texture.from(c);
}

/** Soft round glow (sun, magic, light pools). */
export function glowTexture(color = '255,230,170', size = 128): Texture {
  return once(`glow|${size}|${color}`, () => paintGlow(color, size));
}

function paintGlow(color: string, size: number): Texture {
  const [c, g] = canvas(size, size);
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, `rgba(${color},1)`);
  grad.addColorStop(0.35, `rgba(${color},0.45)`);
  grad.addColorStop(1, `rgba(${color},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return Texture.from(c);
}

/** A painterly cloud made of overlapping soft puffs. */
export function cloudTexture(seed: number): Texture {
  const w = 512;
  const h = 160;
  const [c, g] = canvas(w, h);
  const r = rand(seed);
  for (let i = 0; i < 22; i++) {
    const x = 60 + r() * (w - 120);
    const y = 60 + r() * 50 - Math.abs(x - w / 2) * 0.08;
    const rad = 30 + r() * 46;
    const grad = g.createRadialGradient(x, y, 0, x, y, rad);
    grad.addColorStop(0, 'rgba(255,255,255,0.55)');
    grad.addColorStop(0.6, 'rgba(255,255,255,0.22)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, rad, 0, Math.PI * 2);
    g.fill();
  }
  return Texture.from(c);
}

/** Small square particle with soft edges, tinted at runtime. */
export function particleTexture(): Texture {
  return glowTexture('255,255,255', 32);
}

/** A chunk of rubble for debris. */
export function rubbleTexture(): Texture {
  const [c, g] = canvas(16, 16);
  g.fillStyle = '#b8a582';
  g.beginPath();
  g.moveTo(2, 5);
  g.lineTo(9, 1);
  g.lineTo(15, 6);
  g.lineTo(12, 14);
  g.lineTo(4, 13);
  g.closePath();
  g.fill();
  g.fillStyle = 'rgba(0,0,0,0.3)';
  g.fillRect(4, 9, 9, 4);
  return Texture.from(c);
}

/**
 * Chunks of masonry for falling debris: an irregular block lit from above,
 * with a bright top face, a shaded side, a chipped edge and a crack, in
 * neutral greys so a castle's stone colour tints it. A few shapes so a heap
 * never looks repeated.
 */
export function debrisTextures(): Texture[] {
  const out: Texture[] = [];
  const rnd = rand(913);
  for (let v = 0; v < 5; v++) {
    const size = 32;
    const [c, g] = canvas(size, size);
    const n = 5 + Math.floor(rnd() * 3);
    const pts: [number, number][] = [];
    const wide = v === 4 ? 1.35 : 1;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rnd() * 0.5;
      const r = size * (0.3 + rnd() * 0.14);
      pts.push([size / 2 + Math.cos(a) * r * wide, size / 2 + Math.sin(a) * r * 0.8]);
    }
    const path = (): void => {
      g.beginPath();
      pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.closePath();
    };
    path();
    const grad = g.createLinearGradient(0, 4, 0, size - 4);
    grad.addColorStop(0, '#f2f2f2');
    grad.addColorStop(0.45, '#c8c8c8');
    grad.addColorStop(1, '#9a9a9a');
    g.fillStyle = grad;
    g.fill();
    // The shaded side face.
    g.save();
    path();
    g.clip();
    g.fillStyle = 'rgba(20,16,24,0.3)';
    g.beginPath();
    g.moveTo(size * 0.55 + rnd() * 4, 0);
    g.lineTo(size, 0);
    g.lineTo(size, size);
    g.lineTo(size * 0.4 + rnd() * 4, size);
    g.closePath();
    g.fill();
    // A crack and a few pits.
    g.strokeStyle = 'rgba(20,16,24,0.55)';
    g.lineWidth = 1.2;
    g.beginPath();
    let x = size * (0.3 + rnd() * 0.2);
    let y = size * 0.3;
    g.moveTo(x, y);
    for (let i = 0; i < 3; i++) {
      x += (rnd() - 0.4) * 6;
      y += 4 + rnd() * 3;
      g.lineTo(x, y);
    }
    g.stroke();
    for (let i = 0; i < 4; i++) {
      g.fillStyle = `rgba(20,16,24,${0.15 + rnd() * 0.2})`;
      g.fillRect(size * (0.2 + rnd() * 0.6), size * (0.25 + rnd() * 0.5), 1.5 + rnd() * 2, 1.5 + rnd() * 2);
    }
    g.restore();
    path();
    g.strokeStyle = 'rgba(16,12,18,0.4)';
    g.lineWidth = 1.4;
    g.stroke();
    out.push(Texture.from(c));
  }
  return out;
}

export { rand as seededRandom };

/** A thin soft ring for shockwaves and shield ripples. */
export function ringTexture(size = 128): Texture {
  const [c, g] = canvas(size, size);
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0)');
  grad.addColorStop(0.82, 'rgba(255,255,255,0.85)');
  grad.addColorStop(0.9, 'rgba(255,255,255,1)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return Texture.from(c);
}

/** A fan of light rays from the centre (legendary cards, ultimates). */
export function raysTexture(size = 256, rays = 14): Texture {
  const [c, g] = canvas(size, size);
  const r = size / 2;
  const rnd = rand(77);
  g.translate(r, r);
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2 + rnd() * 0.2;
    const w = 0.05 + rnd() * 0.07;
    const grad = g.createRadialGradient(0, 0, 0, 0, 0, r);
    grad.addColorStop(0, 'rgba(255,255,255,0.9)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0.35)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(0, 0);
    g.arc(0, 0, r, a - w, a + w);
    g.closePath();
    g.fill();
  }
  return Texture.from(c);
}

/** A soft, uneven puff for smoke and dust (normal blend, tinted). */
export function smokeTexture(size = 64): Texture {
  return smokeTextures(size, 1)[0]!;
}

/**
 * Billowing smoke puffs: lumpy clusters of soft blobs, denser at the heart
 * and torn at the edges, so a column of them reads as rolling smoke rather
 * than round dots. Each variant has its own outline.
 */
export function smokeTextures(size = 96, variants = 4): Texture[] {
  const out: Texture[] = [];
  for (let v = 0; v < variants; v++) {
    const [c, g] = canvas(size, size);
    const rnd = rand(31 + v * 101);
    const blobs = v === 0 ? 9 : 16;
    for (let i = 0; i < blobs; i++) {
      const a = rnd() * Math.PI * 2;
      const d = Math.sqrt(rnd()) * size * 0.2;
      const x = size / 2 + Math.cos(a) * d;
      const y = size / 2 + Math.sin(a) * d * 0.85;
      const rad = size * (0.12 + rnd() * 0.17);
      const grad = g.createRadialGradient(x, y, 0, x, y, rad);
      const k = v === 0 ? 0.32 : 0.16 + rnd() * 0.14;
      grad.addColorStop(0, `rgba(255,255,255,${k})`);
      grad.addColorStop(0.55, `rgba(255,255,255,${k * 0.55})`);
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, size, size);
    }
    if (v > 0) {
      // Darker hollows inside the puff, so it has some body and light.
      g.globalCompositeOperation = 'destination-out';
      for (let i = 0; i < 5; i++) {
        const x = size * (0.3 + rnd() * 0.4);
        const y = size * (0.3 + rnd() * 0.4);
        const rad = size * (0.05 + rnd() * 0.08);
        const grad = g.createRadialGradient(x, y, 0, x, y, rad);
        grad.addColorStop(0, 'rgba(0,0,0,0.25)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, size, size);
      }
      g.globalCompositeOperation = 'source-over';
    }
    out.push(Texture.from(c));
  }
  return out;
}

/**
 * Flame tongues, white so they take any colour: a hot core low in the body,
 * a ragged outline that splits into two or three licking tips, and soft
 * edges built from stacked layers (no canvas blur, which Safari lacks).
 * Drawn standing up, the base at 80 % of the height.
 */
export function flameTextures(variants = 5): Texture[] {
  const out: Texture[] = [];
  const W = 64;
  const H = 112;
  for (let v = 0; v < variants; v++) {
    const [c, g] = canvas(W, H);
    const rnd = rand(503 + v * 37);
    const baseY = H * 0.8;
    const tongue = (cx: number, half: number, tall: number, lean: number, alpha: number): void => {
      // A teardrop: a round bottom, then a taper to a tip that bends with
      // `lean`; its edge ripples with a couple of smooth waves.
      const ph1 = rnd() * 6.28;
      const ph2 = rnd() * 6.28;
      const n = 40;
      const bottom = baseY + half * 0.6;
      const layers = 7;
      for (let k = 0; k < layers; k++) {
        const s = 1 - k * 0.12;
        g.beginPath();
        for (let i = 0; i <= n * 2; i++) {
          const side = i <= n ? -1 : 1;
          const u = i <= n ? i / n : (n * 2 - i) / n;
          const round = 0.22;
          const prof = u < round ? Math.sqrt(1 - ((round - u) / round) ** 2) : (1 - (u - round) / (1 - round)) ** 1.25;
          const ripple = 1 + 0.12 * Math.sin(u * 9 + ph1 + side) * u + 0.06 * Math.sin(u * 17 + ph2) * u;
          const width = half * s * prof * ripple;
          const y = bottom - (tall + half * 0.6) * u * (0.55 + s * 0.45);
          const x = cx + side * width + lean * tall * u * u;
          if (i === 0) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.closePath();
        const grad = g.createLinearGradient(0, bottom, 0, bottom - tall - half);
        grad.addColorStop(0, `rgba(255,255,255,${alpha})`);
        grad.addColorStop(0.5, `rgba(255,255,255,${alpha * 0.8})`);
        grad.addColorStop(1, `rgba(255,255,255,${alpha * 0.3})`);
        g.fillStyle = grad;
        g.globalAlpha = 0.2;
        g.fill();
      }
      g.globalAlpha = 1;
    };
    // A wide body and one to three thinner tongues licking up from it.
    tongue(W / 2, W * 0.34, H * 0.34, (rnd() - 0.5) * 0.35, 1);
    const tips = 1 + Math.floor(rnd() * 3);
    for (let i = 0; i < tips; i++) {
      const off = (rnd() - 0.5) * W * 0.36;
      tongue(W / 2 + off, W * (0.14 + rnd() * 0.08), H * (0.38 + rnd() * 0.22), (off / W) * 1.2 + (rnd() - 0.5) * 0.3, 0.85);
    }
    // The white-hot heart of the fire, low in the body.
    const core = g.createRadialGradient(W / 2, baseY - H * 0.06, 0, W / 2, baseY - H * 0.06, W * 0.26);
    core.addColorStop(0, 'rgba(255,255,255,0.7)');
    core.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = core;
    g.fillRect(0, 0, W, H);
    out.push(Texture.from(c));
  }
  return out;
}

/** A tiny hot ember: a pin-point core in a soft halo (additive, tinted). */
export function emberTexture(): Texture {
  const [c, g] = canvas(24, 24);
  const grad = g.createRadialGradient(12, 12, 0, 12, 12, 12);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.35)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 24, 24);
  return Texture.from(c);
}

/**
 * Shards of ice, in their own colours (not tinted): a long faceted splinter
 * with a lit face, a shadowed face, a bright ridge and a thin dark rim, a
 * little see-through like real ice.
 */
export function iceShardTextures(variants = 4): Texture[] {
  const out: Texture[] = [];
  for (let v = 0; v < variants; v++) {
    const W = 40;
    const H = 40;
    const [c, g] = canvas(W, H);
    const rnd = rand(907 + v * 13);
    g.translate(W / 2, H / 2);
    g.rotate((rnd() - 0.5) * 0.8);
    const len = 15 + rnd() * 4;
    const wid = 4 + rnd() * 4;
    const tipA = -len;
    const tipB = len * (0.45 + rnd() * 0.4);
    const kink = (rnd() - 0.5) * wid;
    const left = [0, tipA, -wid, -len * 0.25, -wid * 0.7 + kink * 0.3, len * 0.25, 0, tipB];
    const right = [0, tipA, wid * 0.9, -len * 0.1 + kink, wid * 0.6, len * 0.35, 0, tipB];
    const poly = (pts: number[], fill: string): void => {
      g.beginPath();
      g.moveTo(pts[0]!, pts[1]!);
      for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i]!, pts[i + 1]!);
      g.closePath();
      g.fillStyle = fill;
      g.fill();
    };
    poly(left, 'rgba(236,250,255,0.92)');
    poly(right, 'rgba(120,184,226,0.85)');
    // Bright ridge down the middle and a cold rim.
    g.beginPath();
    g.moveTo(0, tipA);
    g.lineTo(0, tipB);
    g.strokeStyle = 'rgba(255,255,255,0.95)';
    g.lineWidth = 1.2;
    g.stroke();
    g.beginPath();
    g.moveTo(left[0]!, left[1]!);
    for (let i = 2; i < left.length; i += 2) g.lineTo(left[i]!, left[i + 1]!);
    for (let i = right.length - 4; i >= 2; i -= 2) g.lineTo(right[i]!, right[i + 1]!);
    g.closePath();
    g.strokeStyle = 'rgba(40,96,140,0.55)';
    g.lineWidth = 1;
    g.stroke();
    out.push(Texture.from(c));
  }
  return out;
}

/** A four-pointed twinkle for glints on ice and magic (additive, tinted). */
export function glintTexture(size = 48): Texture {
  const [c, g] = canvas(size, size);
  const r = size / 2;
  const ray = (w: number, h: number): void => {
    const grad = g.createRadialGradient(r, r, 0, r, r, Math.max(w, h));
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.3, 'rgba(255,255,255,0.5)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.ellipse(r, r, w, h, 0, 0, Math.PI * 2);
    g.fill();
  };
  ray(r, r * 0.08);
  ray(r * 0.08, r);
  const core = g.createRadialGradient(r, r, 0, r, r, r * 0.3);
  core.addColorStop(0, 'rgba(255,255,255,1)');
  core.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = core;
  g.fillRect(0, 0, size, size);
  return Texture.from(c);
}

/** A bright streak for sparks; stretched along its velocity. */
export function sparkTexture(): Texture {
  const [c, g] = canvas(32, 8);
  const grad = g.createLinearGradient(0, 0, 32, 0);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.7, 'rgba(255,255,255,0.9)');
  grad.addColorStop(1, 'rgba(255,255,255,1)');
  g.fillStyle = grad;
  g.beginPath();
  g.ellipse(16, 4, 16, 3, 0, 0, Math.PI * 2);
  g.fill();
  return Texture.from(c);
}

/** A six-pointed ice crystal. */
export function crystalTexture(): Texture {
  const [c, g] = canvas(32, 32);
  g.translate(16, 16);
  g.strokeStyle = 'rgba(255,255,255,0.95)';
  g.lineWidth = 2;
  g.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    g.rotate(Math.PI / 3);
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(0, -13);
    g.moveTo(0, -7);
    g.lineTo(-4, -10);
    g.moveTo(0, -7);
    g.lineTo(4, -10);
    g.stroke();
  }
  return Texture.from(c);
}

/** A wide, soft bloom for flares: a small hot core and a long falloff. */
export function flareTexture(size = 128): Texture {
  const [c, g] = canvas(size, size);
  const r = size / 2;
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, 'rgba(255,255,255,0.9)');
  grad.addColorStop(0.12, 'rgba(255,255,255,0.5)');
  grad.addColorStop(0.4, 'rgba(255,255,255,0.12)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return Texture.from(c);
}

/**
 * A texture drawn from an SVG file. It starts empty and fills in as soon as
 * the browser has decoded the image (a few milliseconds, long before a card
 * needs it).
 */
export function svgTexture(svg: string, size = 96, height = size): Texture {
  return once(`svg:${size}x${height}:${svg}`, () => {
    const [c, g] = canvas(size, height);
    const texture = Texture.from(c);
    const img = new Image();
    img.onload = () => {
      g.clearRect(0, 0, size, height);
      g.drawImage(img, 0, 0, size, height);
      texture.source.update();
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    return texture;
  });
}
