import { h, html } from './dom';
import { t } from './i18n';
import { isInstalled } from './install';
import { EMBEDDED } from './platform';
import { modal } from './router';
import { audio } from '../fx/audio';

/**
 * Phones play full screen and in landscape. As soon as the game is up, a
 * dialog offers full screen: where the browser allows it (Android), its
 * button goes full screen and locks the orientation. iPhones cannot put a
 * page full screen, so the dialog explains how to add the game to the home
 * screen instead. Everywhere a "turn your phone" screen covers the game
 * while the phone is upright.
 */

/** A phone: a touch screen whose short side is phone-sized. Tablets and computers are left alone. */
export function isPhone(): boolean {
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  return coarse && Math.min(window.screen.width, window.screen.height) <= 540;
}

async function lockLandscape(): Promise<void> {
  try {
    const root = document.documentElement;
    // The installed app already runs full screen.
    if (!document.fullscreenElement && !isInstalled() && root.requestFullscreen) await root.requestFullscreen({ navigationUI: 'hide' });
    const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    await orientation.lock?.('landscape');
  } catch {
    // iOS and some browsers refuse: the rotate screen does the job.
  }
}

const ROTATE_ICON = `<svg viewBox="0 0 64 64" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
  <rect x="20" y="6" width="24" height="40" rx="4"/>
  <path d="M29 40h6"/>
  <path d="M10 44a22 22 0 0 0 30 14" class="arrow"/>
  <path d="M34 53l6 5-7 3" class="arrow"/>
</svg>`;

export function initLandscapeOnly(): void {
  if (!isPhone()) return;
  document.documentElement.classList.add('phone');
  const overlay = h(
    'div.rotate-screen',
    { role: 'alertdialog', 'aria-live': 'polite' },
    h('div.rotate-icon', null, html(ROTATE_ICON)),
    h('p.rotate-title', null, t('rotateTitle')),
    h('p.rotate-hint', null, t('rotateHint')),
  );
  document.body.appendChild(overlay);
}

const FULLSCREEN_ICON = `<svg viewBox="0 0 64 64" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M8 22V8h14M42 8h14v14M56 42v14H42M22 56H8V42"/>
  <path d="M8 8l14 14M56 8L42 22M56 56L42 42M8 56l14-14"/>
</svg>`;

const IOS = /iPhone|iPod/.test(navigator.userAgent);
/** Turned down for this visit: not offered again until the game is reopened. */
let declined = false;
let closeAsk: (() => void) | null = null;

function canGoFullscreen(): boolean {
  return document.fullscreenEnabled && typeof document.documentElement.requestFullscreen === 'function';
}

function askDialog(title: string, body: string, actions: HTMLElement[]): void {
  closeAsk?.();
  // Above everything, the turn-your-phone screen included (see base.css).
  const root = document.documentElement;
  root.classList.add('asking-fullscreen');
  const closeModal = modal(
    () =>
      h(
        'div.modal.panel.fullscreen-ask',
        null,
        h('div.fullscreen-ask-icon', null, html(FULLSCREEN_ICON)),
        h('h2', null, title),
        h('p', null, body),
        h('div.actions', null, ...actions.map((a) => (a.addEventListener('click', () => closeAsk?.()), a))),
      ),
    { dismissable: false },
  );
  closeAsk = (): void => {
    root.classList.remove('asking-fullscreen');
    closeAsk = null;
    closeModal();
  };
}

/**
 * On a phone in the browser, the first thing the player sees once the game
 * is up: a dialog to play full screen (or, on iPhone, how to get it). Shown
 * again if they leave full screen, unless they turned it down.
 * Inside another site's frame (itch.io), on any device, the same dialog
 * recommends full screen once per visit, if the frame allows it.
 */
export function offerFullscreen(): void {
  if (document.fullscreenElement) return;
  if (EMBEDDED && !isPhone()) {
    if (!canGoFullscreen()) return;
    askDialog(t('fullscreenTitle'), t('fullscreenEmbeddedBody'), [
      // The recommended choice first: on a wide screen the long label puts the buttons one above the other.
      h('button.btn.primary', { type: 'button', onclick: () => (audio.play('uiClick'), void lockLandscape()) }, t('fullscreenStart')),
      h('button.btn.ghost', { type: 'button', onclick: () => audio.play('uiBack') }, t('fullscreenLater')),
    ]);
    return;
  }
  if (!isPhone() || isInstalled()) return;
  if (canGoFullscreen()) {
    const ask = (): void => {
      if (declined || document.fullscreenElement) return;
      askDialog(t('fullscreenTitle'), t(EMBEDDED ? 'fullscreenEmbeddedBody' : 'fullscreenBody'), [
        h('button.btn.ghost', { type: 'button', onclick: () => (audio.play('uiBack'), (declined = true)) }, t(EMBEDDED ? 'fullscreenLater' : 'fullscreenNo')),
        // Browsers only allow full screen and orientation lock from a tap.
        h('button.btn.primary', { type: 'button', onclick: () => (audio.play('uiClick'), void lockLandscape()) }, t(EMBEDDED ? 'fullscreenStart' : 'fullscreenYes')),
      ]);
    };
    ask();
    document.addEventListener('fullscreenchange', () => {
      if (document.fullscreenElement) closeAsk?.();
      else setTimeout(ask, 300);
    });
    return;
  }
  // iPhone Safari: only the home screen app runs without the browser bars.
  // Inside itch.io's frame that is no help, so nothing is shown there.
  if (IOS && !EMBEDDED) {
    askDialog(t('fullscreenTitle'), t('fullscreenIosBody'), [
      h('button.btn.primary', { type: 'button', onclick: () => audio.play('uiClick') }, t('fullscreenOk')),
    ]);
  }
}
