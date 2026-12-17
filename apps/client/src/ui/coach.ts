import { h } from '../app/dom';
import { t } from '../app/i18n';
import { audio } from '../fx/audio';
import { faceImg } from './assets';

/**
 * The guide of the tutorial: lights up one element with a glowing ring, points
 * at it with a hand (a finger on touch screens, the mouse cursor on computers)
 * and shows a short line from Mary beside it. It never blocks the screen: the
 * whole game stays playable underneath.
 *
 * A step that asks for something (`until`, or `done`) moves on as soon as the
 * player does it. A step that only explains moves on by itself once there has
 * been time to read it, or sooner when the player taps anywhere. Every step
 * has "Skip tutorial".
 */
export interface CoachStep {
  /** What to light up; null lights nothing and centres the bubble. Looked up again every frame (screens rebuild). */
  target?: (() => Element | null) | null;
  text: string;
  /** The hand: a tap on the target, or a drag from it to `dragTo`. */
  gesture?: 'tap' | 'drag' | null;
  dragTo?: () => Element | null;
  /** Resolves when the player has done what the step asks. */
  until?: (done: () => void) => (() => void) | void;
  /** Checked every frame: true when what the step asks is already done (the player got there first). */
  done?: () => boolean;
  /** Checked every frame: false once the step no longer applies (its screen closed); it then ends. */
  alive?: () => boolean;
  /** Extra room around the target, in pixels. */
  pad?: number;
}

const finePointer = (): boolean => window.matchMedia('(hover: hover) and (pointer: fine)').matches;

/** Time to read a line that only explains: a little per letter, within bounds. */
const readTime = (text: string): number => Math.min(12000, Math.max(4500, 2200 + text.length * 55));
/** A tap this soon after a line appears does not move it on (it was meant for the line before). */
const TAP_GRACE = 900;
/** Something on top (a card opened large, a dialog, the deck editor): the guide waits under it unless its target is inside. */
const OVERLAYS = '.inspect, .modal-backdrop, .dialogue-layer, .deck-editor, .card-zoom-layer';

const HAND_SVG =
  '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M18 22V9a3 3 0 0 1 6 0v11l1-.2V7a3 3 0 0 1 6 0v13l1 .2V10a3 3 0 0 1 6 0v14l1 .3V16a3 3 0 0 1 6 0v14c0 8-5 15-14 15h-2c-5 0-8-2-11-6l-8-10a3 3 0 0 1 4.5-4L18 29z" fill="#fff6e0" stroke="#2a1606" stroke-width="2" stroke-linejoin="round"/></svg>';
const CURSOR_SVG =
  '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M6 3l20 13-9 2 5 10-4 2-5-10-7 6z" fill="#fff6e0" stroke="#2a1606" stroke-width="2" stroke-linejoin="round"/></svg>';

export interface Coach {
  /** Shows one step; resolves when it is done (or false when the player skipped the tutorial). */
  show(step: CoachStep): Promise<boolean>;
  close(): void;
  readonly skipped: boolean;
}

export function createCoach(onSkip?: () => void): Coach {
  const ring = h('div.coach-ring');
  const hand = h('div.coach-hand');
  hand.innerHTML = finePointer() ? CURSOR_SVG : HAND_SVG;
  hand.classList.toggle('cursor', finePointer());
  const text = h('p.coach-text');
  const timer = h('div.coach-timer', null, h('i'));
  const skip = h('button.coach-skip', { type: 'button' }, t('tutorialSkip'));
  const bubble = h(
    'div.coach-bubble.panel',
    { role: 'status', 'aria-live': 'polite' },
    h('div.coach-face', null, faceImg('heroes/arquitecta.jpg')),
    h('div.coach-body', null, text, h('div.coach-actions', null, skip), timer),
  );
  const layer = h('div.coach-layer', null, ring, hand, bubble);
  let frame = 0;
  let last = 0;
  let current: {
    step: CoachStep;
    finish: (ok: boolean) => void;
    cleanup?: (() => void) | void;
    /** Reading time left for a step that only explains (paused while something covers the guide). */
    left: number;
    total: number;
    shownAt: number;
  } | null = null;
  let skipped = false;
  let covered = false;

  /** Whether something on top hides the target (or the whole guide, when it points at nothing). */
  const isCovered = (el: Element | null): boolean =>
    [...document.querySelectorAll(OVERLAYS)].some((o) => !(el && o.contains(el)) && !o.contains(layer));

  const place = (): void => {
    if (!current) return;
    const { step } = current;
    const el = step.target?.() ?? null;
    covered = isCovered(el);
    layer.classList.toggle('covered', covered);
    if (covered) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let r: { left: number; top: number; right: number; bottom: number } | null = null;
    if (el) {
      const b = el.getBoundingClientRect();
      const pad = step.pad ?? 8;
      if (b.width || b.height) r = { left: b.left - pad, top: b.top - pad, right: b.right + pad, bottom: b.bottom + pad };
    }
    if (r) Object.assign(ring.style, { display: 'block', left: `${r.left}px`, top: `${r.top}px`, width: `${r.right - r.left}px`, height: `${r.bottom - r.top}px` });
    else ring.style.display = 'none';

    // The hand: on the target, or travelling to where the card goes.
    if (r && step.gesture) {
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      hand.style.display = 'block';
      hand.style.setProperty('--x0', `${cx}px`);
      hand.style.setProperty('--y0', `${cy}px`);
      const to = step.gesture === 'drag' ? step.dragTo?.()?.getBoundingClientRect() : null;
      hand.style.setProperty('--x1', `${to ? to.left + to.width / 2 : cx}px`);
      hand.style.setProperty('--y1', `${to ? to.top + to.height / 2 : cy}px`);
      hand.dataset.gesture = to ? 'drag' : 'tap';
    } else hand.style.display = 'none';

    // The bubble: beside the target where there is room, else centred.
    const bw = bubble.offsetWidth;
    const bh = bubble.offsetHeight;
    let x = (vw - bw) / 2;
    let y = (vh - bh) / 2;
    if (r) {
      const below = vh - r.bottom;
      const above = r.top;
      if (below >= bh + 16) y = r.bottom + 12;
      else if (above >= bh + 16) y = r.top - bh - 12;
      else {
        // No room above or below: to the side.
        y = Math.min(Math.max(8, (r.top + r.bottom) / 2 - bh / 2), vh - bh - 8);
        x = r.right + 12 + bw <= vw - 8 ? r.right + 12 : Math.max(8, r.left - 12 - bw);
      }
      if (below >= bh + 16 || above >= bh + 16) x = Math.min(Math.max(8, (r.left + r.right) / 2 - bw / 2), vw - bw - 8);
    }
    bubble.style.left = `${Math.round(x)}px`;
    bubble.style.top = `${Math.round(y)}px`;
  };

  const loop = (now: number): void => {
    const dt = last ? Math.min(100, now - last) : 0;
    last = now;
    place();
    if (current?.step.alive && !current.step.alive()) end(true);
    const c = current;
    if (c && !covered) {
      if (c.step.done?.()) end(true);
      else if (!c.step.until && !c.step.done && !document.hidden) {
        c.left -= dt;
        (timer.firstChild as HTMLElement).style.transform = `scaleX(${Math.max(0, c.left / c.total)})`;
        if (c.left <= 0) end(true);
      }
    }
    frame = requestAnimationFrame(loop);
  };

  const end = (ok: boolean): void => {
    if (!current) return;
    const c = current;
    current = null;
    c.cleanup?.();
    c.finish(ok);
  };

  // A line that only explains moves on when the player gets on with the game: any tap, anywhere.
  const onTap = (): void => {
    const c = current;
    if (!c || covered || c.step.until || c.step.done || performance.now() - c.shownAt < TAP_GRACE) return;
    // After this tap's own handlers, so that the next step sees what it did.
    setTimeout(() => {
      if (current === c) end(true);
    });
  };

  skip.addEventListener('click', (e) => {
    e.stopPropagation();
    audio.play('uiBack');
    skipped = true;
    end(false);
    coach.close();
    onSkip?.();
  });

  const coach: Coach = {
    get skipped() {
      return skipped;
    },
    show(step) {
      if (skipped) return Promise.resolve(false);
      end(true);
      if (!layer.isConnected) {
        document.body.appendChild(layer);
        document.addEventListener('click', onTap, true);
        requestAnimationFrame(() => layer.classList.add('in'));
        last = 0;
        frame = requestAnimationFrame(loop);
      }
      text.textContent = step.text;
      audio.play('coachTip');
      const reads = !step.until && !step.done;
      timer.hidden = !reads;
      (timer.firstChild as HTMLElement).style.transform = 'scaleX(1)';
      bubble.classList.remove('pop');
      void bubble.offsetWidth;
      bubble.classList.add('pop');
      return new Promise<boolean>((resolve) => {
        const total = readTime(step.text);
        current = { step, finish: resolve, left: total, total, shownAt: performance.now() };
        if (step.until) current.cleanup = step.until(() => end(true));
        place();
      });
    },
    close() {
      end(!skipped);
      cancelAnimationFrame(frame);
      document.removeEventListener('click', onTap, true);
      layer.remove();
      layer.classList.remove('in');
    },
  };
  return coach;
}

/** Waits for a click (or tap) on whatever element `find` returns at that moment. */
export function clickOn(find: () => Element | null): (done: () => void) => () => void {
  return (done) => {
    const onClick = (e: Event): void => {
      const el = find();
      if (el && e.target instanceof Node && el.contains(e.target)) done();
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  };
}
