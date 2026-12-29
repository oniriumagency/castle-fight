import { HEROES, getHero, type CardId, type HeroId } from '@cardcraft-castles/engine';
import { h, html } from '../app/dom';
import { L, t } from '../app/i18n';
import type { Screen } from '../app/router';
import { settings } from '../app/settings';
import { battlefield } from '../app/stage';
import { audio } from '../fx/audio';
import { DIFFICULTIES, DIFFICULTY_DESCRIPTIONS, DIFFICULTY_NAMES, type Difficulty } from '../game/ai';
import { deckCards, lastChoice, rememberChoice, type DeckChoice } from '../game/deckStore';
import { artUrl, iconSvg } from '../ui/assets';
import { heroCard, heroParts, rulesHtml, setTableSize } from '../ui/card';
import { deckPicker } from '../ui/deckPicker';
import { heroCss } from '../ui/theme';
import { flow } from './flow';
import { requireNickname } from './lobby';

/** `ffa`: free-for-all, you against two AIs. */
export type HeroSelectMode = 'ai' | 'ffa' | 'local' | 'online' | 'ranked';

const LAST_HERO = 'cardcraft-castles:last-hero';
const LAST_LEVEL = 'cardcraft-castles:last-level';

function stored<T extends string>(key: string, valid: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && valid.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not important.
  }
}

/**
 * Hero choice before a game. Against the AI it also sets the difficulty and
 * the opponent; on a shared device both players pick in turn; online it
 * picks the hero you join the room with.
 */
export interface RematchPick {
  /** The heroes of the last game, for the seats played on this device. */
  initial: HeroId[];
  /** The chosen heroes and decks (null: the common one), in the same order. */
  onPick: (heroes: HeroId[], decks: (CardId[] | null)[]) => void;
  onBack: () => void;
}

/**
 * With `rematch`, the same screen is shown over the board after a game: the
 * players on this device choose again before the rematch, without the AI options.
 */
export function heroSelectScreen(mode: HeroSelectMode, roomId?: string, rematch?: RematchPick): Screen {
  const ids = HEROES.map((hero) => hero.id);
  let picked: HeroId = rematch?.initial[0] ?? stored(LAST_HERO, ids, ids[0]);
  let opponent: HeroId | 'random' = 'random';
  let difficulty: Difficulty = stored(LAST_LEVEL, DIFFICULTIES, 'normal');
  /** On a shared device: player 1 picks first, then player 2. */
  let step: 0 | 1 = 0;
  let firstPick: HeroId | null = null;
  const place = mode === 'online' ? 'online' : 'solo';
  /** The deck of the player choosing now; on a shared device, `firstDeck` is player 1's once they are done. */
  let deck: DeckChoice = lastChoice(place);
  let firstDeck: DeckChoice | null = null;

  /** On a shared device, on to player 2. A built deck and the common one never meet, so player 1 settles which kind both play. */
  const secondPlayer = (hero: HeroId = picked): void => {
    firstPick = picked;
    picked = hero;
    firstDeck = deck;
    step = 1;
    if (deck !== 'common') deck = 'recommended';
    build();
  };

  const el = h('div.hero-screen');

  /**
   * Online, the name the others will see. An invite link opens this screen
   * straight away, without the menu or the lobby, so it is asked for here.
   * Kept across rebuilds so typing is never lost; saved for next time.
   */
  const nickInput =
    (mode === 'online' || mode === 'ranked') && !rematch
      ? h('input', {
          type: 'text',
          maxlength: 20,
          autocomplete: 'nickname',
          enterkeyhint: 'go',
          placeholder: t('nicknamePlaceholder'),
          value: settings.get().nickname,
        })
      : null;
  nickInput?.addEventListener('change', () => {
    const value = nickInput.value.trim().slice(0, 20);
    if (value) settings.set({ nickname: value });
  });
  nickInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      confirm();
    }
  });

  const title = (): string => {
    const base = mode === 'local' ? t('chooseHeroFor', { who: step === 0 ? t('player1') : t('player2') }) : t('chooseHero');
    if (rematch) return `${t('rematch')} · ${base}`;
    if (mode === 'ffa') return `${t('playFfa')} · ${base}`;
    if (mode === 'ranked') return `${t('modeRanked')} · ${base}`;
    return base;
  };

  /** The board's castles stay as they are while choosing for a rematch. */
  const previewHero = (id: HeroId): void => {
    if (!rematch) battlefield().castles[0].setHero(id);
  };

  const confirm = (): void => {
    if (nickInput && !requireNickname(nickInput)) return;
    audio.play('uiClick');
    remember(LAST_HERO, picked);
    if (mode !== 'ranked' && step === 0) rememberChoice(place, deck);
    if (rematch) {
      if (mode === 'local' && step === 0) {
        secondPlayer(rematch.initial[1]);
        return;
      }
      if (mode === 'local') rematch.onPick([firstPick!, picked], [deckCards(firstDeck!), deckCards(deck)]);
      else rematch.onPick([picked], [deckCards(deck)]);
      return;
    }
    if (mode === 'ai') {
      remember(LAST_LEVEL, difficulty);
      flow.startAi(picked, opponent, difficulty, deckCards(deck));
    } else if (mode === 'ffa') {
      remember(LAST_LEVEL, difficulty);
      flow.startFfa(picked, difficulty, deckCards(deck));
    } else if (mode === 'local') {
      if (step === 0) {
        secondPlayer();
        return;
      }
      flow.startLocal([firstPick!, picked], [deckCards(firstDeck!), deckCards(deck)]);
    } else if (mode === 'ranked') {
      flow.rankedSearch(picked);
    } else if (roomId) {
      void import('./online').then((m) => m.joinOnline(roomId, picked));
    }
  };

  /** Which deck you bring. Ranked, and player 2 when player 1 took the common deck, have no choice. */
  const deckRow = (): HTMLElement => {
    const fixed = mode === 'ranked' ? t('deckRanked') : step === 1 && firstDeck === 'common' ? t('deckBothCommon') : null;
    if (fixed) return h('div.option-row.deck-pick-row', null, h('span', null, t('deck')), h('p.deck-fixed', null, fixed));
    return deckPicker({
      value: deck,
      common: mode !== 'online' && step === 0,
      onPick: (choice) => {
        deck = choice;
        build();
      },
      ...(rematch || mode === 'online' ? {} : { onBuild: () => flow.decks() }),
    });
  };

  const detail = (): HTMLElement => {
    const hero = getHero(picked);
    const parts = heroParts(picked);
    return h(
      'aside.hero-detail.panel',
      { style: `--hero:${heroCss(picked)}` },
      h('div.hero-portrait', null, h('img', { src: artUrl(hero.art), alt: '' })),
      h('h2', null, L(hero.name)),
      h('div.hero-ability', null, h('h3', null, t('passive')), h('p', null, html(rulesHtml(parts.passive)))),
      h('div.hero-ability', null, h('h3', null, t('ultimate')), h('p', null, html(rulesHtml(parts.ultimate)))),
      deckRow(),
      (mode === 'ai' || mode === 'ffa') && !rematch ? aiOptions() : null,
      h(
        'div.hero-actions',
        null,
        nickInput ? h('label.field.hero-nick', null, t('nickname'), nickInput) : null,
        h('button.btn', { type: 'button', onclick: back }, html(iconSvg('arrow')), t('back')),
        h(
          'button.btn.primary.big',
          { type: 'button', onclick: confirm },
          mode === 'local' && step === 0 ? t('confirm') : rematch ? t(mode === 'online' ? 'rematch' : 'startGame') : mode === 'ranked' ? t('rankedSearch') : t('startGame'),
        ),
      ),
    );
  };

  /** Against the AI: a duel or the free-for-all, switched here instead of from the menu. */
  const setMode = (next: 'ai' | 'ffa'): void => {
    if (mode === next) return;
    audio.play('uiClick');
    mode = next;
    setTableSize(mode === 'ffa' ? 3 : 2);
    build();
  };

  const modeRow = (): HTMLElement =>
    h(
      'div.option-row.mode-row',
      null,
      h('span', null, t('gameMode')),
      h(
        'div.segmented',
        { role: 'group', 'aria-label': t('gameMode') },
        h('button', { type: 'button', 'aria-pressed': String(mode === 'ai'), onclick: () => setMode('ai') }, t('modeDuel')),
        h('button', { type: 'button', 'aria-pressed': String(mode === 'ffa'), onclick: () => setMode('ffa') }, t('playFfa')),
      ),
    );

  const aiOptions = (): HTMLElement =>
    h(
      'div.ai-options',
      null,
      modeRow(),
      h(
        'div.option-row',
        null,
        h('span', null, t('difficulty')),
        h(
          'div.segmented',
          { role: 'group', 'aria-label': t('difficulty') },
          DIFFICULTIES.map((level) =>
            h(
              'button',
              {
                type: 'button',
                'aria-pressed': String(level === difficulty),
                onclick: () => {
                  audio.play('uiClick');
                  difficulty = level;
                  build();
                },
              },
              L(DIFFICULTY_NAMES[level]),
            ),
          ),
        ),
        h('small.option-hint', null, L(DIFFICULTY_DESCRIPTIONS[difficulty])),
      ),
      mode === 'ffa'
        ? h('div.option-row', null, h('span', null, t('ffaRivals')), h('small.option-hint', null, t('ffaRivalsHint')))
        : h(
        'div.option-row',
        null,
        h('span', null, t('opponentHero')),
        h(
          'div.opponent-picks',
          null,
          h(
            'button.opp-pick.random',
            {
              type: 'button',
              'aria-pressed': String(opponent === 'random'),
              title: t('randomHero'),
              onclick: () => {
                opponent = 'random';
                audio.play('uiClick');
                build();
              },
            },
            '?',
          ),
          ids.map((id) =>
            h(
              'button.opp-pick',
              {
                type: 'button',
                'aria-pressed': String(opponent === id),
                title: L(getHero(id).name),
                style: `--hero:${heroCss(id)}`,
                onclick: () => {
                  opponent = id;
                  audio.play('uiClick');
                  build();
                },
              },
              h('img', { src: artUrl(getHero(id).art), alt: L(getHero(id).name) }),
            ),
          ),
        ),
      ),
    );

  const back = (): void => {
    audio.play('uiBack');
    if (mode === 'local' && step === 1) {
      step = 0;
      picked = firstPick ?? picked;
      deck = firstDeck ?? deck;
      build();
      return;
    }
    if (rematch) return rematch.onBack();
    if (mode === 'online') flow.lobby();
    else if (mode === 'ranked') flow.lobby('ranked');
    else flow.menu();
  };

  const build = (): void => {
    const grid = h(
      'div.hero-grid',
      { role: 'listbox', 'aria-label': title() },
      ids.map((id) => {
        const card = heroCard(id, { tilt: true, calm: id !== picked });
        // Compact frame: a shorter picture leaves room for readable rules text.
        card.classList.add('compact');
        card.setAttribute('role', 'option');
        card.setAttribute('tabindex', '0');
        card.setAttribute('aria-selected', String(id === picked));
        if (id === picked) card.classList.add('picked');
        if (mode === 'local' && step === 1 && id === firstPick) card.classList.add('taken');
        const choose = (): void => {
          if (picked === id) return;
          picked = id;
          audio.play('cardSelect');
          previewHero(id);
          build();
        };
        card.addEventListener('click', choose);
        card.addEventListener('dblclick', confirm);
        card.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            if (picked === id) confirm();
            else choose();
          }
        });
        return card;
      }),
    );
    el.replaceChildren(h('header.screen-head', null, h('h1', null, title())), h('div.hero-body', null, grid, detail()));
    el.querySelector<HTMLElement>('.hero-card.picked')?.focus({ preventScroll: true });
  };

  let unsubscribe = (): void => {};
  return {
    el,
    mount() {
      // The free-for-all choice shows the heroes' 3-player texts (a rematch keeps the board's table).
      if (!rematch) setTableSize(mode === 'ffa' ? 3 : 2);
      build();
      previewHero(picked);
      unsubscribe = settings.subscribe((next, prev) => {
        if (next.locale !== prev.locale) build();
      });
    },
    unmount() {
      if (!rematch) setTableSize(2);
      unsubscribe();
    },
    resize() {
      if (!rematch) requestAnimationFrame(() => battlefield().layout());
    },
  };
}
