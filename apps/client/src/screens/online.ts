import type { HeroId } from '@cardcraft-castles/engine';
import type { RoomInfo } from '@cardcraft-castles/protocol';
import { turnNotificationOffer } from '../app/attention';
import { copyText, INVITE_PAGE } from '../app/platform';
import { h, html, toast } from '../app/dom';
import { t } from '../app/i18n';
import { setScreenName } from '../app/reportContext';
import { modal, show, type Screen } from '../app/router';
import { battlefield } from '../app/stage';
import { audio } from '../fx/audio';
import { deckCards, lastChoice } from '../game/deckStore';
import { ownedDivine } from '../game/divineStore';
import { OnlineSession, online } from '../net/online';
import { iconSvg } from '../ui/assets';
import { muteButton } from '../ui/muteButton';
import { openHowToPlay } from './howToPlay';
import { openSettings } from './settingsModal';
import { flow, nickname, setRoomInUrl } from './flow';

/**
 * Takes a seat in an online room and waits for the opponent. The board
 * opens with the first game state; if this browser already had a seat there
 * (reload, dropped connection) the SDK resumes it and the board opens at once.
 */
export function joinOnline(roomId: string, hero: HeroId | 'random', ticket?: string): void {
  setRoomInUrl(roomId);
  // A ranked seat is claimed with the queue's ticket; kept so a reload can claim it again.
  const key = `${TICKET_PREFIX}${roomId}`;
  try {
    if (ticket) localStorage.setItem(key, ticket);
    else ticket = localStorage.getItem(key) ?? undefined;
  } catch {
    // Storage blocked: the seat token still resumes within this tab.
  }
  const ranked = !!ticket;
  const back = (): void => flow.lobby(ranked ? 'ranked' : undefined);
  // Ranked plays the common deck: built decks and Divine cards only join casual games.
  const connection = online.joinRoom(roomId, {
    nickname: nickname(),
    hero,
    ...(ticket ? { ticket } : { divine: ownedDivine(), deck: deckCards(lastChoice('online')) ?? undefined }),
  });
  const session = new OnlineSession(connection);
  let opened = false;

  const offState = connection.on('state', () => {
    if (opened) return;
    opened = true;
    cleanup();
    // Someone in the room brought no deck (an older version of the game): the server gave everyone the common one.
    if (!ranked && session.room?.seats.some((s) => s && !s.ownDeck)) toast(t('deckAllCommon'), 'info', 6000);
    // Duels and free-for-all rooms share the board; it sizes itself to the seats.
    flow.board(session);
  });
  const offClosed = connection.on('closed', ({ reason, message }) => {
    if (opened) return;
    cleanup();
    // Someone took the last seat first: watch the game instead.
    if (reason === 'roomFull') {
      toast(t('watchingFullRoom'), 'info', 4000);
      watchOnline(roomId);
      return;
    }
    toast(ranked && reason === 'roomClosed' ? t('rankedNoShow') : message || t('connectionLost'), 'warn', 4000);
    audio.play('error');
    back();
  });
  const cleanup = (): void => {
    offState();
    offClosed();
  };

  setScreenName(ranked ? 'rankedWaiting' : 'onlineWaiting');
  show(waitingScreen(session, () => {
    cleanup();
    session.leave();
    back();
  }, false, ranked));
}

const TICKET_PREFIX = 'cardcraft-castles:ranked-ticket:';

/** Forget the stored ticket of a ranked room once it is over. */
export function forgetTicket(roomId: string): void {
  try {
    localStorage.removeItem(`${TICKET_PREFIX}${roomId}`);
  } catch {
    // Nothing stored either.
  }
}

/**
 * Watches a full room's game without a seat. The server sends a spectator's
 * view (no hand, ever), and the board opens in observer mode with it.
 */
export function watchOnline(roomId: string): void {
  setRoomInUrl(roomId);
  const connection = online.spectateRoom(roomId);
  const session = new OnlineSession(connection);
  let opened = false;

  const offState = connection.on('state', () => {
    if (opened) return;
    opened = true;
    cleanup();
    flow.board(session);
  });
  const offError = connection.on('error', ({ code }) => {
    if (code === 'tooManySpectators') toast(t('tooManySpectators'), 'warn', 4000);
  });
  const offClosed = connection.on('closed', ({ message }) => {
    if (opened) return;
    cleanup();
    toast(message || t('connectionLost'), 'warn', 4000);
    audio.play('error');
    flow.lobby();
  });
  const cleanup = (): void => {
    offState();
    offError();
    offClosed();
  };

  // A room still waiting (someone left before it filled): wait for its game.
  setScreenName('onlineWatching');
  show(waitingScreen(session, () => {
    cleanup();
    session.leave();
    flow.lobby();
  }, true));
}

function waitingScreen(session: OnlineSession, cancel: () => void, watching = false, ranked = false): Screen {
  const el = h('div.waiting-screen');
  const seatsBox = h('div.waiting-seats');
  const link = online.inviteUrl(session.connection.roomId, INVITE_PAGE);

  const renderSeats = (room: RoomInfo | null): void => {
    const seats = room?.seats ?? [null, null];
    seatsBox.replaceChildren(
      ...seats.map((seat) =>
        h(
          'div.waiting-seat',
          { class: seat ? 'taken' : 'free' },
          h('span.seat-dot'),
          seat ? seat.nickname : t('waitingTitle'),
        ),
      ),
    );
  };

  const leave = (): void => {
    audio.play('uiBack');
    cancel();
  };

  // The same menu and sound controls as on the board, so a long wait can still be set up.
  const openMenu = (): void => {
    audio.play('uiClick');
    modal((close) =>
      h(
        'div.modal.panel.game-menu',
        null,
        h('h2', null, t('menu')),
        h('button.btn.big', { type: 'button', onclick: () => close() }, t('keepWaiting')),
        h('button.btn', { type: 'button', onclick: () => (close(), openSettings()) }, html(iconSvg('gear')), t('settings')),
        h('button.btn', { type: 'button', onclick: () => (close(), openHowToPlay()) }, html(iconSvg('book')), t('howToPlay')),
        h('button.btn.danger', { type: 'button', onclick: () => (close(), leave()) }, t('leaveRoom')),
      ),
    );
  };

  el.append(
    h(
      'div.waiting-tools',
      null,
      h('button.btn.icon-only.menu-btn', { type: 'button', 'aria-label': t('menu'), onclick: openMenu }, html(iconSvg('menu'))),
      muteButton(),
    ),
    h(
      'div.waiting-box.panel',
      null,
      h('h1', null, watching ? t('watchingWaitTitle') : t('waitingTitle')),
      h('div.spinner.big'),
      seatsBox,
      ranked ? h('p', null, t('rankedFound')) : h('p', null, t('waitingHint')),
      ranked ? null : h(
        'div.invite',
        null,
        h('input', { type: 'text', readonly: true, value: link, 'aria-label': t('copyLink'), onfocus: (e: Event) => (e.target as HTMLInputElement).select() }),
        h(
          'button.btn.primary',
          {
            type: 'button',
            onclick: async () => {
              audio.play('uiClick');
              try {
                if (navigator.share && matchMedia('(hover: none)').matches) {
                  await navigator.share({ url: link, title: 'Cardcraft: Castles' });
                } else if (await copyText(link)) {
                  toast(t('copied'));
                } else {
                  // Copying is blocked (some embedded frames): show the link to copy by hand.
                  toast(link, 'info', 8000);
                }
              } catch {
                // The user closed the share sheet.
              }
            },
          },
          html(iconSvg('link')),
          t('copyLink'),
        ),
      ),
      turnNotificationOffer(),
      h('button.btn', { type: 'button', onclick: leave }, t('leaveRoom')),
    ),
  );

  let off = (): void => {};
  return {
    el,
    mount() {
      battlefield().layout();
      renderSeats(session.room);
      off = session.connection.on('room', (room) => renderSeats(room));
    },
    unmount() {
      off();
    },
  };
}
