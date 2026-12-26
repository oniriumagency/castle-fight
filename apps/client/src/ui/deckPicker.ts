import { h, html } from '../app/dom';
import { t } from '../app/i18n';
import { modal } from '../app/router';
import { audio } from '../fx/audio';
import { deckCards, loadDecks, type DeckChoice } from '../game/deckStore';
import { iconSvg } from './assets';

export interface DeckPickerOptions {
  value: DeckChoice;
  /** Whether the common deck is on offer. */
  common: boolean;
  onPick: (choice: DeckChoice) => void;
  /** Goes to "My decks"; left out where leaving would lose something (a room, a rematch). */
  onBuild?: () => void;
}

function nameOf(choice: DeckChoice): string {
  if (choice === 'common') return t('deckCommon');
  return loadDecks().find((d) => d.id === choice)?.name ?? t('deckLent');
}

/** The row of the hero screen that says which deck you bring; a press opens the list. */
export function deckPicker(opts: DeckPickerOptions): HTMLElement {
  const open = (): void => {
    audio.play('uiClick');
    modal((close) => {
      const option = (choice: DeckChoice, hint: string): HTMLElement =>
        h(
          'button.deck-option',
          {
            type: 'button',
            'aria-pressed': String(choice === opts.value),
            onclick: () => {
              audio.play('cardSelect');
              close();
              opts.onPick(choice);
            },
          },
          h('strong', null, nameOf(choice)),
          h('small', null, hint),
        );
      const decks = loadDecks();
      return h(
        'div.modal.panel.deck-choose',
        null,
        h('h2', null, t('deckChoose')),
        h(
          'div.deck-options',
          null,
          decks.map((d) => option(d.id, t('decksCards', { n: deckCards(d.id)!.length }))),
          option('recommended', t('deckLentHint')),
          opts.common ? option('common', t('deckCommonHint')) : null,
        ),
        opts.onBuild
          ? h('button.btn', { type: 'button', onclick: () => (audio.play('uiClick'), close(), opts.onBuild!()) }, html(iconSvg('cards')), t('myDecks'))
          : decks.length
            ? null
            : h('p.deck-hint', null, t('deckBuildHint')),
      );
    });
  };
  const cards = deckCards(opts.value);
  return h(
    'div.option-row.deck-pick-row',
    null,
    h('span', null, t('deck')),
    h(
      'button.deck-pick',
      { type: 'button', 'aria-haspopup': 'dialog', onclick: open },
      html(iconSvg('cards')),
      h('strong', null, nameOf(opts.value)),
      cards ? h('small', null, t('decksCards', { n: cards.length })) : null,
      h('span.deck-pick-change', null, t('deckChange')),
    ),
  );
}
