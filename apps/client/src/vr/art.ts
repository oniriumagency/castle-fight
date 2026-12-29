import * as THREE from 'three';
import { artUrl } from '../ui/assets';

/**
 * Loading the game's paintings for the VR scene. The castles need the pixels
 * as well as the texture (their volume comes from the painted outline), so
 * images are kept and only read back when asked for.
 */

const images = new Map<string, Promise<HTMLImageElement>>();
const progress = { done: 0, total: 0 };

/** How many of the images asked for so far have arrived. */
export function loadedImages(): Readonly<typeof progress> {
  return progress;
}

export function loadImage(path: string): Promise<HTMLImageElement> {
  let pending = images.get(path);
  if (!pending) {
    const img = new Image();
    img.decoding = 'async';
    img.src = path.startsWith('data:') || path.startsWith('blob:') ? path : artUrl(path);
    progress.total++;
    pending = img.decode().then(() => img);
    void pending.catch(() => undefined).then(() => progress.done++);
    // A dropped download may be asked for again later.
    pending.catch(() => images.delete(path));
    images.set(path, pending);
  }
  return pending;
}

export function textureOf(image: HTMLImageElement | HTMLCanvasElement): THREE.Texture {
  const tex = new THREE.Texture(image);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export async function loadTexture(path: string): Promise<THREE.Texture> {
  return textureOf(await loadImage(path));
}

/** The image's pixels at (at most) `maxWidth`, for reading its outline. */
export function pixelsOf(image: HTMLImageElement, maxWidth = 210): ImageData {
  const k = Math.min(1, maxWidth / image.width);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(image.width * k));
  c.height = Math.max(1, Math.round(image.height * k));
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(image, 0, 0, c.width, c.height);
  return g.getImageData(0, 0, c.width, c.height);
}

/** Repeatable random numbers, so the valley looks the same every time. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
