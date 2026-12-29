import { getHero, type CardId, type HeroId, type PlayerId, type PlayerView } from '@cardcraft-castles/engine';
import { callAttention } from '../../app/attention';
import { logEvent } from '../../app/eventLog';
import { h, html } from '../../app/dom';
import { L, t } from '../../app/i18n';
import { audio } from '../../fx/audio';
import { rewardReveal } from '../../ui/rewardReveal';
import type { MatchSession, Presence } from '../../game/session';
import { gamesOf, loadRecord, nemesisOf, recordAi, recordOnline, type Outcome } from '../../game/record';
import type { MatchStats } from '../../game/stats';
import { faceImg, iconSvg } from '../../ui/assets';
import { heroCss } from '../../ui/theme';
import { heroSelectScreen, type HeroSelectMode } from '../heroSelect';
import { DIVINE_CARDS, copiesOf, getTerritory, type BattleOutcome } from '@cardcraft-castles/campaign';
import type { LocalSession } from '../../game/localSession';
import { cardFace } from '../../ui/card';
import { attachCardZoom } from '../../ui/cardZoom';
import { withFireworks } from '../../ui/avatarFireworks';
import type { RoomInfo } from '@cardcraft-castles/protocol';
import { tierBadge } from '../ranked';

export interface ResultsOptions {
  host: HTMLElement;
  session: MatchSession;
  view: PlayerView;
  stats: MatchStats;
  /** Seats in screen order: the player first, then the rivals. */
  seatsBySide: PlayerId[];
  /** Free-for-all: the player's castle fell while the rivals play on (the game is not over). */
  fallen?: boolean;
  name: (seat: PlayerId) => string;
  onExit: () => void;
  /** Campaign: play the same territory again after a defeat. */
  onRetry?: () => void;
  getPresence: () => Presence | null;
}

/**
 * Adds the game to the player's win/loss record (online and against the AI)
 * and, online, returns the running score against this opponent.
 */
function keepRecord(o: ResultsOptions, opponent: PlayerId, outcome: 'victory' | 'defeat' | 'draw'): HTMLElement | null {
  const result: Outcome = outcome === 'victory' ? 'win' : outcome === 'defeat' ? 'loss' : 'draw';
  if (o.session.kind === 'ai') {
    recordAi(result);
    return null;
  }
  const id = o.session.kind === 'online' ? o.session.gameId?.() : null;
  if (!id) return null;
  const seat = o.session.seats[opponent];
  const rival = recordOnline({ id, outcome: result, rival: { pid: seat.pid ?? null, name: o.name(opponent) } });
  if (!rival) return null;
  const isNemesis = nemesisOf(loadRecord())?.key === rival.key;
  const games = gamesOf(rival);
  return h(
    'div.results-h2h',
    { class: isNemesis ? 'nemesis' : '' },
    isNemesis ? h('span.nemesis-badge', null, html(iconSvg('sword')), t('nemesisBadge')) : null,
    h('span.h2h-label', null, t('headToHead', { who: o.name(opponent) })),
    h(
      'span.h2h-score',
      null,
      h('span.win', null, String(rival.wins)),
      h('span.sep', null, '–'),
      h('span.loss', null, String(rival.losses)),
    ),
    h('small', null, games === 1 ? t('headToHeadFirst') : t('headToHeadGames', { n: games })),
  );
}

/** Cards dealt face down after a campaign battle: the rewards, then the Divine card for taking the Crown. */
const claimable = (outcome: BattleOutcome): CardId[] => [...outcome.rewards, ...(outcome.divine ? [outcome.divine] : [])];

const heroOfDivine = (cardId: CardId): HeroId => (Object.keys(DIVINE_CARDS) as HeroId[]).find((hero) => DIVINE_CARDS[hero] === cardId)!;

/**
 * Campaign: what the battle won or cost (cards, an ally, the ultimate waking up).
 * New cards come face down to be claimed one by one; `onClaimed` runs when all are turned.
 */
function campaignSummary(outcome: BattleOutcome, onClaimed: () => void): HTMLElement {
  const territory = getTerritory(outcome.territory);
  const name = L(territory.name);
  // "¡La Corona es tuya!", "¡Los Molinos de Cobre son tuyos!": the words agree with the place.
  const { feminine = false, plural = false } = territory.grammar ?? {};
  const agree = {
    name,
    es: plural ? 'son' : 'es',
    tuyo: `tuy${feminine ? 'a' : 'o'}${plural ? 's' : ''}`,
    queda: plural ? 'quedan' : 'queda',
    lo: `${feminine ? 'la' : 'lo'}${plural ? 's' : ''}`,
    is: plural ? 'are' : 'is',
    keeps: plural ? 'keep' : 'keeps',
    it: plural ? 'them' : 'it',
  };
  const cards = (ids: readonly string[], small = false): HTMLElement =>
    h(
      'div.campaign-cards',
      { class: small ? 'recovered-cards' : '' },
      ids.map((id) => {
        const face = cardFace(id);
        attachCardZoom(face, id);
        return face;
      }),
    );
  return h(
    'div.campaign-summary',
    null,
    outcome.won ? h('h2', null, t('campaignConqueredTitle', agree)) : null,
    outcome.ally ? h('p.campaign-ally', null, t('campaignRewardHero', { hero: L(getHero(outcome.ally).name) })) : null,
    outcome.awakened ? h('p.campaign-awake', null, t('campaignUltimateAwake')) : null,
    outcome.divine ? h('p.campaign-divine', null, t('campaignDivine', { hero: L(getHero(heroOfDivine(outcome.divine)).name) })) : null,
    claimable(outcome).length ? rewardReveal(claimable(outcome).map((id) => ({ id, copies: Math.max(1, copiesOf(id)) })), onClaimed).el : null,
    outcome.recovered.length ? [h('h3', null, t('campaignRecovered')), cards(outcome.recovered, true)] : null,
    outcome.lost ? [h('p.campaign-lost', null, t('campaignLost', agree)), cards([outcome.lost])] : null,
  );
}

/** How long the results ignore presses once they start to appear (the fade and the panel's entrance, 0.7 s). */
const ARMING_MS = 900;

/** End of game: victory or defeat banner, why it ended, match statistics and what next. */
export function showResults(o: ResultsOptions): void {
  const result = o.view.result ?? { winner: null, reason: 'keepDestroyed' as const };
  const winner = o.fallen ? null : result.winner;
  // A spectator sees who won, with no victory or defeat of their own.
  const watching = !!o.session.spectator || !!o.view.spectator;
  const shared = o.session.kind === 'local' || watching;
  const seats = o.seatsBySide;
  const multi = seats.length > 2;
  let outcome: 'victory' | 'defeat' | 'draw';
  if (o.fallen) outcome = 'defeat';
  else if (winner === null) outcome = 'draw';
  else if (watching) outcome = 'draw';
  else if (shared) outcome = 'victory';
  else outcome = o.session.isLocal(winner) ? 'victory' : 'defeat';

  const title = o.fallen ? t('defeat') : winner === null ? t('draw') : shared ? t('winsTitle', { who: o.name(winner) }) : t(outcome);
  const loser = winner === null || multi ? null : seats.find((s) => s !== winner)!;
  const reason = (() => {
    if (o.fallen) return t('reasonYouFell');
    if (multi && winner !== null && result.reason !== 'keepBuilt') return t('reasonLastStanding', { who: o.name(winner) });
    switch (result.reason) {
      case 'keepBuilt':
        return winner !== null ? t('reasonKeepBuilt', { who: o.name(winner) }) : '';
      case 'keepDestroyed':
        return loser !== null ? t('reasonKeepDestroyed', { who: o.name(loser) }) : '';
      case 'concede':
        return loser === null ? '' : loser === o.view.viewer && !o.session.isLocal(1 as PlayerId) ? t('reasonConcedeYou') : t('reasonConcede', { who: o.name(loser) });
      case 'turnLimit':
        return t('reasonTurnLimit');
    }
  })();

  // Campaign battles keep their own progress: they never count for the record.
  const campaign = (o.session as Partial<LocalSession>).campaign ?? null;
  const campaignOutcome = campaign ? ((o.session as LocalSession).campaignOutcome ?? null) : null;
  // The win/loss record and head-to-head count duels only.
  const headToHead = multi || watching || campaign ? null : keepRecord(o, seats[1], outcome);
  const row = (label: string, value: (seat: PlayerId) => number | string): HTMLElement =>
    multi
      ? h('tr', null, h('th', { scope: 'row' }, label), seats.map((seat) => h('td', null, String(value(seat)))))
      : h('tr', null, h('td', null, String(value(seats[0]))), h('th', { scope: 'row' }, label), h('td', null, String(value(seats[1]))));
  const stat = (seat: PlayerId) => o.stats.players[seat] ?? { damageDealt: 0, built: 0, biggestHit: 0, cardsPlayed: 0, ultimates: 0 };

  const rematchBtn = h('button.btn.primary.big', { type: 'button' }, t('rematch'));
  const rematchNote = h('p.rematch-note');
  // Rematch: the players on this device choose their heroes again first (the full hero screen, over the board).
  const mine = seats.filter((seat) => o.session.isLocal(seat)).sort((x, y) => x - y);
  const mode: HeroSelectMode = o.session.kind === 'online' ? 'online' : o.session.kind === 'local' ? 'local' : multi ? 'ffa' : 'ai';
  const askRematch = (heroes: HeroId[], decks: (CardId[] | null)[]): void => {
    const picks: Partial<Record<PlayerId, HeroId>> = {};
    const brought: Partial<Record<PlayerId, CardId[] | null>> = {};
    mine.forEach((seat, i) => {
      if (heroes[i]) picks[seat] = heroes[i];
      brought[seat] = decks[i] ?? null;
    });
    o.session.rematch(picks, brought);
    if (o.session.kind === 'online') {
      rematchBtn.disabled = true;
      rematchNote.textContent = multi ? t('waitingOthers') : t('waitingOpponent', { who: o.name(seats[1]) });
    }
  };
  rematchBtn.addEventListener('click', () => {
    audio.play('uiClick');
    const layer = h('div.rematch-pick');
    const close = (): void => {
      screen.unmount?.();
      layer.remove();
    };
    const screen = heroSelectScreen(mode, undefined, {
      initial: mine.map((seat) => o.view.players[seat].hero),
      onPick: (heroes, decks) => {
        close();
        askRematch(heroes, decks);
      },
      onBack: close,
    });
    screen.el.classList.add('screen', 'scroll');
    layer.append(screen.el);
    o.host.appendChild(layer);
    screen.mount?.();
    requestAnimationFrame(() => requestAnimationFrame(() => screen.el.classList.add('in')));
  });

  // Ranked: no rematch (every game comes from the queue), and the rating change once the server has it.
  const rankedRoom = (): RoomInfo['ranked'] | undefined => (o.session as { room?: RoomInfo | null }).room?.ranked;
  const ranked = !watching && !!rankedRoom();
  const rankedLine = ranked ? h('div.results-ranked') : null;
  const renderRanked = (): boolean => {
    const info = rankedRoom();
    if (!rankedLine || !info) return true;
    if (!info.rated) {
      rankedLine.replaceChildren(h('span', null, t('rankedUnratedHint')));
      return true;
    }
    const mine = info.result?.[o.view.viewer] ?? null;
    if (!mine) {
      rankedLine.replaceChildren(h('span.spinner'), h('span', null, t('rankedPending')));
      return false;
    }
    rankedLine.className = `results-ranked ${mine.delta >= 0 ? 'up' : 'down'}`;
    rankedLine.replaceChildren(
      tierBadge(mine.after),
      h('span', null, t('rankedResult', { before: mine.before, after: mine.after })),
      h('strong', null, mine.delta > 0 ? `+${mine.delta}` : mine.delta < 0 ? `−${-mine.delta}` : '±0'),
    );
    return true;
  };
  if (rankedLine && !renderRanked()) {
    const timer = setInterval(() => {
      if (renderRanked() || !wrap.isConnected) {
        clearInterval(timer);
        if (wrap.isConnected) fit();
      }
    }, 400);
  }

  const hideBtn = h('button.btn.ghost', { type: 'button' }, t('viewBoard'));
  const backBtn = h(
    'button.btn.big',
    {
      // Campaign rewards still face down: no way back to the map until they are claimed.
      class: `${campaign && !(campaignOutcome && !campaignOutcome.won && o.onRetry) ? 'primary' : ''}${campaignOutcome && claimable(campaignOutcome).length ? ' unclaimed' : ''}`,
      type: 'button',
      onclick: () => (audio.play('uiBack'), o.onExit()),
    },
    campaign ? t('campaignBackToMap') : o.session.kind === 'online' ? t('back') : t('mainMenu'),
  );
  const box = h(
    'div.results-box.panel',
    { class: `${outcome}${multi ? ' multi' : ''}${campaignOutcome ? ' campaign' : ''}` },
    h('div.results-crest', null, h('h1', null, title), h('p', null, reason)),
    h(
      'div.results-heroes',
      null,
      seats.map((seat) =>
        h(
          'div.results-hero',
          { class: seat === winner ? 'winner' : o.view.players[seat].eliminated ? 'fallen' : '', style: `--hero:${heroCss(o.view.players[seat].hero)}` },
          ((face) => (seat === winner ? withFireworks(face) : face))(
            faceImg(o.session.seats[seat]?.portrait ?? getHero(o.view.players[seat].hero).art, getHero(o.view.players[seat].hero).art),
          ),
          h('strong', null, o.name(seat)),
          h('small', null, o.session.seats[seat]?.title ? L(o.session.seats[seat]!.title!) : L(getHero(o.view.players[seat].hero).name)),
        ),
      ),
    ),
    rankedLine,
    headToHead,
    campaignOutcome
      ? campaignSummary(campaignOutcome, () => {
          logEvent('results: rewards claimed');
          backBtn.classList.remove('unclaimed');
          fit();
        })
      : null,
    h(
      'table.results-stats',
      null,
      h(
        'tbody',
        null,
        row(t('statTurns'), () => o.stats.turns || o.view.turn),
        row(t('statDamage'), (s) => stat(s).damageDealt),
        row(t('statBuilt'), (s) => stat(s).built),
        row(t('statBest'), (s) => stat(s).biggestHit),
        row(t('statCards'), (s) => stat(s).cardsPlayed),
        row(t('statUltimates'), (s) => stat(s).ultimates),
      ),
    ),
    rematchNote,
    h(
      'div.results-actions',
      null,
      watching || campaign || ranked ? null : rematchBtn,
      campaignOutcome && !campaignOutcome.won && o.onRetry
        ? h('button.btn.big.primary', { type: 'button', onclick: () => (audio.play('uiClick'), o.onRetry!()) }, t('campaignRetry'))
        : null,
      backBtn,
      hideBtn,
    ),
  );
  const wrap = h('div.results', { class: outcome }, box);
  // Never a scrollbar: when the panel is still taller than the window (short phones, a long reward list),
  // it shrinks as a whole until it fits.
  function fit(): void {
    box.style.removeProperty('zoom');
    if (wrap.classList.contains('peek')) return;
    const pad = getComputedStyle(wrap);
    const room = wrap.clientHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom);
    const need = box.offsetHeight;
    if (need > room + 0.5) box.style.zoom = String(Math.max(0.5, Math.floor((room / need) * 1000) / 1000));
  }
  hideBtn.addEventListener('click', () => {
    const peek = wrap.classList.toggle('peek');
    logEvent(peek ? 'results: board view' : 'results: back to results');
    // Seen from the board, the way back is a solid button that says where it goes:
    // a plain "Back" over the hand read like part of a card.
    hideBtn.textContent = peek ? t('viewResults') : t('viewBoard');
    hideBtn.classList.toggle('ghost', !peek);
    hideBtn.classList.toggle('primary', peek);
    fit();
  });
  // The panel takes a moment to fade in over the hand. A click meant for a card in that
  // moment used to land on "View board" and hide the results before they were ever seen.
  // Judged by when the press happened (not when the page got round to it), counted from the
  // first frame the panel shows, so a busy end of game cannot let a stale press through.
  let armedFrom = Infinity;
  wrap.addEventListener(
    'click',
    (e) => {
      if (e.timeStamp >= armedFrom) return;
      e.stopPropagation();
      e.preventDefault();
      logEvent('results: press ignored while appearing');
    },
    { capture: true },
  );
  logEvent(`results: ${outcome}${campaignOutcome ? ` (campaign ${campaignOutcome.territory}, ${campaignOutcome.rewards.length} rewards)` : ''}${o.fallen ? ' (fallen)' : ''}`);
  o.host.appendChild(wrap);
  const fitter = new ResizeObserver(() => (wrap.isConnected ? fit() : fitter.disconnect()));
  fitter.observe(wrap);
  void document.fonts?.ready.then(fit);
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      wrap.classList.add('in');
      armedFrom = performance.now() + ARMING_MS;
    }),
  );

  // Online: when the opponent asks for a rematch, say so loud and clear (even with the board in view or the tab in the background).
  if (o.session.kind === 'online' && !watching && !ranked) {
    let announced = false;
    const timer = setInterval(() => {
      if (!wrap.isConnected) return clearInterval(timer);
      const presence = o.getPresence();
      // Free-for-all: everyone else must stay; the first one asking is announced.
      const others = seats.slice(1).map((seat) => ({ seat, p: presence?.seats[seat] ?? null }));
      const asker = others.find((x) => x.p?.wantsRematch);
      const opp = { left: others.some((x) => x.p?.left), wantsRematch: !!asker };
      if (opp.left) {
        rematchBtn.disabled = true;
        rematchBtn.classList.remove('accept');
        rematchNote.classList.remove('request');
        rematchNote.textContent = t('connectionLost');
      } else if (opp.wantsRematch && !rematchBtn.disabled && !announced) {
        announced = true;
        const message = t('rematchRequested', { who: o.name(asker!.seat) });
        rematchNote.replaceChildren(html(iconSvg('sword')), h('span', null, message));
        rematchNote.classList.add('request');
        rematchBtn.textContent = t('acceptRematch');
        rematchBtn.classList.add('accept');
        audio.play('emote');
        callAttention(`⚔ ${message}`, t('acceptRematchHint'));
      } else if (!opp.wantsRematch && announced && !rematchBtn.disabled) {
        // The opponent took it back (left the results): back to the plain button.
        announced = false;
        rematchNote.replaceChildren();
        rematchNote.classList.remove('request');
        rematchBtn.textContent = t('rematch');
        rematchBtn.classList.remove('accept');
      }
    }, 500);
  }
}
