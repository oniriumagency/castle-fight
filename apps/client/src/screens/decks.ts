import { DECK_NAME_MAX, DEFAULT_DECK_SIZE, MAX_DECKS, fullCollection, playableDeck, playerDeck, type SavedDeck } from '@cardcraft-castles/campaign';
import { HEROES, completeDeck, getCard, getHero, isLegalDeck, SCHOOL_NAMES, fitDeck, type CardId, type HeroId, type School } from '@cardcraft-castles/engine';
import { h, html, toast } from '../app/dom';
import { L, t } from '../app/i18n';
import { modal, type Screen } from '../app/router';
import { settings } from '../app/settings';
import { battlefield } from '../app/stage';
import { audio } from '../fx/audio';
import { loadCampaign } from '../game/campaignStore';
import { canAddDeck, deleteDeck, loadDecks, newDeckId, ownedCards, saveDeck } from '../game/deckStore';
import { SCHOOL_ICON, artUrl, iconSvg, type IconName } from '../ui/assets';
import { heroCss } from '../ui/theme';
import { openDeckEditor, type DeckEditor } from './deckEditor';
import { flow } from './flow';

const SCHOOLS: readonly School[] = ['construccion', 'asalto', 'arcano'];

/** "My decks": the decks the player built, to play with against the AI, on a shared device and online. */
export function decksScreen(): Screen {
  const el = h('div.decks-screen');
  let editor: DeckEditor | null = null;
  let closeDialog: (() => void) | null = null;

  const store = (deck: SavedDeck): void => {
    if (!saveDeck(deck)) toast(t('decksNotStored'), 'warn', 4000);
    build();
  };

  const edit = (deck: SavedDeck): void => {
    const owned = ownedCards();
    editor = openDeckEditor({
      title: deck.name,
      owned,
      deck: deck.cards,
      recommended: () => completeDeck(owned, [], { size: DEFAULT_DECK_SIZE }),
      onSave: (cards) => store({ ...deck, cards }),
      onClose: () => (editor = null),
    });
  };

  /** Name and cover hero. `onDone` gets the deck with both filled in. */
  const askDetails = (deck: SavedDeck, title: string, action: string, onDone: (deck: SavedDeck) => void): void => {
    let hero: HeroId = deck.hero;
    const name = h('input', { type: 'text', maxlength: DECK_NAME_MAX, value: deck.name, autocomplete: 'off', enterkeyhint: 'done' });
    const heroes = h('div.opponent-picks', { role: 'group', 'aria-label': t('decksCover') });
    const drawHeroes = (): void =>
      heroes.replaceChildren(
        ...HEROES.map(({ id }) =>
          h(
            'button.opp-pick',
            {
              type: 'button',
              'aria-pressed': String(id === hero),
              title: L(getHero(id).name),
              onclick: () => {
                audio.play('uiClick');
                hero = id;
                drawHeroes();
              },
            },
            h('img', { src: artUrl(getHero(id).art), alt: L(getHero(id).name) }),
          ),
        ),
      );
    drawHeroes();
    closeDialog = modal((close) => {
      const done = (): void => {
        audio.play('uiClick');
        close();
        onDone({ ...deck, name: name.value.trim().slice(0, DECK_NAME_MAX) || deck.name, hero });
      };
      name.addEventListener('keydown', (e) => e.key === 'Enter' && done());
      return h(
        'div.modal.panel.deck-details',
        null,
        h('h2', null, title),
        h('label.field', null, t('decksName'), name),
        h('div.field', null, h('span', null, t('decksCover')), heroes),
        h('div.actions', null, h('button.btn', { type: 'button', onclick: () => close() }, t('cancel')), h('button.btn.primary', { type: 'button', onclick: done }, action)),
      );
    });
    name.focus({ preventScroll: true });
    name.select();
  };

  /** The first free "Deck N". */
  const freeName = (): string => {
    const taken = new Set(loadDecks().map((d) => d.name));
    let n = 1;
    while (taken.has(t('decksDefaultName', { n }))) n++;
    return t('decksDefaultName', { n });
  };

  const create = (): void => {
    const owned = ownedCards();
    const save = loadCampaign();
    // Starts from the deck of the campaign (or the best the collection gives), never from an empty list.
    const cards = save ? fitDeck(owned, playerDeck(save)) : completeDeck(owned, [], { size: DEFAULT_DECK_SIZE });
    // Nothing is kept until the editor saves it.
    askDetails({ id: newDeckId(), name: freeName(), hero: save?.hero ?? HEROES[0]!.id, cards }, t('decksNew'), t('decksBuild'), edit);
  };

  const askDelete = (deck: SavedDeck): void => {
    closeDialog = modal((close) =>
      h(
        'div.modal.panel',
        null,
        h('h2', null, t('decksDeleteAsk', { name: deck.name })),
        h('p', null, t('decksDeleteHint')),
        h(
          'div.actions',
          null,
          h('button.btn', { type: 'button', onclick: () => close() }, t('cancel')),
          h(
            'button.btn.danger',
            {
              type: 'button',
              onclick: () => {
                audio.play('cardDiscard', 0.5);
                close();
                deleteDeck(deck.id);
                build();
              },
            },
            t('decksDelete'),
          ),
        ),
      ),
    );
  };

  const tool = (icon: IconName, label: string, onClick: () => void, cls = ''): HTMLElement =>
    h('button.btn.icon-only', { type: 'button', class: cls, title: label, 'aria-label': label, onclick: () => (audio.play('uiClick'), onClick()) }, html(iconSvg(icon)));

  const tile = (deck: SavedDeck, owned: ReadonlyMap<CardId, number>): HTMLElement => {
    const cards = playableDeck(deck, owned);
    return h(
      'article.deck-box.panel',
      { style: `--hero:${heroCss(deck.hero)}`, 'data-deck': deck.id },
      h(
        'button.deck-box-open',
        { type: 'button', 'aria-label': `${t('decksEdit')}: ${deck.name}`, onclick: () => (audio.play('uiClick'), edit({ ...deck, cards })) },
        h('img', { src: artUrl(getHero(deck.hero).art), alt: '' }),
        h('span.deck-box-count', null, t('decksCards', { n: cards.length })),
      ),
      h('h2', null, deck.name),
      h(
        'div.deck-schools',
        null,
        SCHOOLS.map((s) => h('span.deck-school', { class: `s-${s}`, title: L(SCHOOL_NAMES[s]) }, html(iconSvg(SCHOOL_ICON[s])), String(cards.filter((id) => getCard(id).school === s).length))),
      ),
      h(
        'div.deck-box-actions',
        null,
        h('button.btn', { type: 'button', onclick: () => (audio.play('uiClick'), edit({ ...deck, cards })) }, t('decksEdit')),
        tool('pencil', t('decksRename'), () => askDetails(deck, t('decksRename'), t('deckSave'), store)),
        canAddDeck() && isLegalDeck(cards) ? tool('copy', t('decksCopy'), () => askDetails({ ...deck, id: newDeckId(), name: freeName(), cards }, t('decksCopy'), t('deckSave'), store)) : null,
        tool('trash', t('decksDelete'), () => askDelete(deck), 'danger'),
      ),
    );
  };

  const build = (): void => {
    const owned = ownedCards();
    const decks = loadDecks();
    el.replaceChildren(
      h(
        'header.screen-head',
        null,
        h('button.btn.icon-only', { type: 'button', 'aria-label': t('back'), onclick: () => (audio.play('uiBack'), flow.menu()) }, html(iconSvg('arrow'))),
        h('h1', null, t('myDecks')),
        h('p.decks-collection', null, t('decksCollection', { n: owned.size, total: fullCollection().size })),
      ),
      h(
        'div.decks-body',
        null,
        h('p.decks-lead', null, t('decksLead')),
        h(
          'div.decks-grid',
          null,
          decks.length < MAX_DECKS
            ? h('button.deck-box.deck-box-new', { type: 'button', onclick: () => (audio.play('uiClick'), create()) }, h('span', { 'aria-hidden': 'true' }, '+'), h('strong', null, t('decksNew')))
            : null,
          decks.map((deck) => tile(deck, owned)),
        ),
      ),
    );
  };

  let unsubscribe = (): void => {};
  return {
    el,
    mount() {
      audio.music('menu');
      battlefield().layout();
      build();
      unsubscribe = settings.subscribe((next, prev) => {
        if (next.locale !== prev.locale) build();
      });
    },
    unmount() {
      unsubscribe();
      closeDialog?.();
      editor?.close();
    },
    resize() {
      requestAnimationFrame(() => battlefield().layout());
    },
  };
}
