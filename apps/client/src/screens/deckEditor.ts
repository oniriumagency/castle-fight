import { CARDS, DECK_RULES, SCHOOL_NAMES, completeDeck, getCard, maxCopiesOf, type CardId, type School } from '@cardcraft-castles/engine';
import { h, html, toast } from '../app/dom';
import { L, t } from '../app/i18n';
import { audio } from '../fx/audio';
import { SCHOOL_ICON, iconSvg } from '../ui/assets';
import { cardFace } from '../ui/card';
import { hideCardPreview, openCardZoom, showCardPreview } from '../ui/cardZoom';

/**
 * The deck editor: the player's collection on the left, the deck they are
 * building on the right. A tap on a card of the collection adds a copy; the
 * list takes copies out. The header always says how many cards the deck has
 * and whether it can be saved (40 to 60 cards, up to 5 copies of each).
 *
 * It knows nothing about where the cards come from: the campaign opens it
 * with its collection today, and any other collection can use it later.
 */
export interface DeckEditorOptions {
  /** The deck's name; "Your deck" when left out. */
  title?: string;
  /** Copies the player has of each card. */
  owned: ReadonlyMap<CardId, number>;
  /** The deck as it is now. */
  deck: readonly CardId[];
  /** Cards won since the editor was last open: they carry a "new" ribbon. */
  fresh?: ReadonlySet<CardId>;
  /** The deck "Recommended" restores. */
  recommended: () => CardId[];
  onSave: (deck: CardId[]) => void;
  onClose?: () => void;
}

export interface DeckEditor {
  el: HTMLElement;
  close(): void;
}

type Filter = School | 'all';
const SCHOOLS: readonly School[] = ['construccion', 'asalto', 'arcano'];
/** Cost bands of the curve: 0-2, 3-4, 5-6, 7-9 and 10 or more. */
const BANDS: readonly { label: string; fits: (cost: number) => boolean }[] = [
  { label: '0-2', fits: (c) => c <= 2 },
  { label: '3-4', fits: (c) => c >= 3 && c <= 4 },
  { label: '5-6', fits: (c) => c >= 5 && c <= 6 },
  { label: '7-9', fits: (c) => c >= 7 && c <= 9 },
  { label: '10+', fits: (c) => c >= 10 },
];

const byCost = (a: CardId, b: CardId): number => getCard(a).cost - getCard(b).cost || L(getCard(a).name).localeCompare(L(getCard(b).name));

export function openDeckEditor(opts: DeckEditorOptions): DeckEditor {
  const counts = new Map<CardId, number>();
  for (const id of opts.deck) counts.set(id, (counts.get(id) ?? 0) + 1);
  const start = JSON.stringify([...counts].sort());
  const ownedIds = CARDS.map((c) => c.id).filter((id) => (opts.owned.get(id) ?? 0) > 0);
  let filter: Filter = 'all';
  let closed = false;

  const total = (): number => [...counts.values()].reduce((a, b) => a + b, 0);
  const list = (): CardId[] => CARDS.flatMap((c) => Array.from({ length: counts.get(c.id) ?? 0 }, () => c.id));
  const most = (id: CardId): number => Math.min(opts.owned.get(id) ?? 0, maxCopiesOf(id));
  const dirty = (): boolean => JSON.stringify([...counts].filter(([, n]) => n > 0).sort()) !== start;

  // ---------------------------------------------------------------------------
  // Changing the deck
  // ---------------------------------------------------------------------------
  const nudge = (el: Element | null): void => {
    if (!el) return;
    el.classList.remove('nudge');
    void (el as HTMLElement).offsetWidth;
    el.classList.add('nudge');
  };

  const add = (id: CardId): void => {
    const n = counts.get(id) ?? 0;
    if (n >= most(id)) {
      audio.play('error', 0.4);
      nudge(tiles.get(id) ?? null);
      toast(n >= maxCopiesOf(id) ? t('deckMaxCopies', { n: maxCopiesOf(id) }) : t('deckNoMoreCopies'), 'warn', 1800);
      return;
    }
    if (total() >= DECK_RULES.maxCards) {
      audio.play('error', 0.4);
      nudge(counter);
      toast(t('deckFull', { n: DECK_RULES.maxCards }), 'warn', 1800);
      return;
    }
    counts.set(id, n + 1);
    audio.play('cardSelect', 0.5);
    changed(id, true);
  };

  const remove = (id: CardId): void => {
    const n = counts.get(id) ?? 0;
    if (!n) return;
    if (n === 1) counts.delete(id);
    else counts.set(id, n - 1);
    audio.play('cardDiscard', 0.35);
    changed(id, false);
  };

  const replaceAll = (deck: readonly CardId[]): void => {
    counts.clear();
    for (const id of deck) counts.set(id, (counts.get(id) ?? 0) + 1);
    audio.play('shuffle', 0.5);
    for (const id of ownedIds) drawTile(id);
    drawDeck();
    drawHead();
  };

  // ---------------------------------------------------------------------------
  // The collection
  // ---------------------------------------------------------------------------
  const tiles = new Map<CardId, HTMLElement>();
  const grid = h('div.deck-grid');

  const drawTile = (id: CardId): void => {
    const tile = tiles.get(id);
    if (!tile) return;
    const n = counts.get(id) ?? 0;
    tile.classList.toggle('in', n > 0);
    tile.classList.toggle('maxed', n >= most(id));
    tile.querySelector('.deck-tile-count')!.textContent = `${n}/${opts.owned.get(id) ?? 0}`;
    (tile.querySelector('.deck-tile-less') as HTMLButtonElement).hidden = n === 0;
    tile.setAttribute('aria-label', `${L(getCard(id).name)}. ${t('deckCopies', { n, owned: opts.owned.get(id) ?? 0 })}`);
  };

  const buildTile = (id: CardId): HTMLElement => {
    const face = cardFace(id, { lazy: true, calm: true });
    let held = false;
    let timer = 0;
    const tile = h(
      'div.deck-tile',
      {
        role: 'button',
        tabindex: 0,
        'data-card': id,
        onclick: () => {
          if (held) return void (held = false);
          add(id);
        },
        oncontextmenu: (e: Event) => {
          e.preventDefault();
          openCardZoom(id);
        },
        onkeydown: (ev: Event) => {
          const e = ev as KeyboardEvent;
          if (e.key === 'Enter' || e.key === ' ' || e.key === '+') (e.preventDefault(), add(id));
          else if (e.key === '-' || e.key === 'Backspace' || e.key === 'Delete') (e.preventDefault(), remove(id));
          else if (e.key === 'z' || e.key === 'i') openCardZoom(id);
        },
        // Hold a finger on a card to read it.
        onpointerdown: (e: Event) => {
          if ((e as PointerEvent).pointerType === 'mouse') return;
          held = false;
          timer = window.setTimeout(() => {
            held = true;
            openCardZoom(id);
          }, 420);
        },
        onpointerup: () => window.clearTimeout(timer),
        onpointerleave: () => window.clearTimeout(timer),
        onpointercancel: () => window.clearTimeout(timer),
      },
      face,
      opts.fresh?.has(id) ? h('span.deck-tile-new', null, t('deckNew')) : null,
      h('span.deck-tile-count'),
      h(
        'button.deck-tile-less',
        {
          type: 'button',
          title: t('deckRemove'),
          'aria-label': t('deckRemove'),
          onclick: (e: Event) => {
            e.stopPropagation();
            remove(id);
          },
        },
        '−',
      ),
      h(
        'button.deck-tile-zoom',
        {
          type: 'button',
          title: t('deckRead'),
          'aria-label': t('deckRead'),
          onclick: (e: Event) => {
            e.stopPropagation();
            openCardZoom(id);
          },
        },
        html(iconSvg('eye')),
      ),
    );
    tiles.set(id, tile);
    return tile;
  };

  const drawGrid = (): void => {
    const shown = ownedIds.filter((id) => filter === 'all' || getCard(id).school === filter).sort(byCost);
    grid.replaceChildren(...shown.map((id) => tiles.get(id) ?? buildTile(id)));
    for (const id of shown) drawTile(id);
    grid.scrollTop = 0;
  };

  const filters = h('div.deck-filters', { role: 'tablist', 'aria-label': t('deckCollection') });
  const drawFilters = (): void => {
    const tab = (value: Filter, label: string, icon?: string): HTMLElement =>
      h(
        'button.deck-filter',
        {
          type: 'button',
          role: 'tab',
          'aria-selected': String(filter === value),
          class: `${filter === value ? 'on' : ''} ${value === 'all' ? '' : `s-${value}`}`,
          onclick: () => {
            audio.play('uiClick');
            filter = value;
            drawFilters();
            drawGrid();
          },
        },
        icon ? html(icon) : null,
        h('span', null, label),
      );
    filters.replaceChildren(tab('all', t('deckAll')), ...SCHOOLS.map((s) => tab(s, L(SCHOOL_NAMES[s]), iconSvg(SCHOOL_ICON[s]))));
  };

  // ---------------------------------------------------------------------------
  // The deck
  // ---------------------------------------------------------------------------
  const rows = h('div.deck-rows');
  // A mouse over a row shows the card large, left of the list.
  let hovered: CardId | null = null;
  const preview = (): void => {
    const row = hovered ? rows.querySelector<HTMLElement>(`.deck-row[data-card="${hovered}"]`) : null;
    if (row) showCardPreview(row, hovered!, rows);
    else {
      hovered = null;
      hideCardPreview();
    }
  };
  rows.addEventListener('mouseover', (e) => {
    const id = ((e.target as Element).closest('.deck-row') as HTMLElement | null)?.dataset.card as CardId | undefined;
    // Again after the large view of a card closed, which takes the preview away.
    if (!id || (id === hovered && document.querySelector('.card-zoom-float'))) return;
    hovered = id;
    preview();
  });
  rows.addEventListener('mouseleave', () => {
    hovered = null;
    hideCardPreview();
  });
  rows.addEventListener('scroll', () => hovered && preview(), { passive: true });
  const drawDeck = (flash?: CardId): void => {
    const ids = [...counts.keys()].sort(byCost);
    rows.replaceChildren(
      ...(ids.length
        ? ids.map((id) => {
            const card = getCard(id);
            const n = counts.get(id)!;
            return h(
              'div.deck-row',
              { class: `s-${card.school} r-${card.rarity}${flash === id ? ' flash' : ''}`, 'data-card': id },
              h('span.deck-row-cost', null, String(card.cost)),
              h('button.deck-row-name', { type: 'button', title: t('deckRead'), onclick: () => openCardZoom(id) }, L(card.name)),
              h('span.deck-row-n', null, `×${n}`),
              h('button.deck-row-btn.less', { type: 'button', title: t('deckRemove'), 'aria-label': `${t('deckRemove')}: ${L(card.name)}`, onclick: () => remove(id) }, '−'),
              h(
                'button.deck-row-btn.more',
                { type: 'button', title: t('deckAdd'), 'aria-label': `${t('deckAdd')}: ${L(card.name)}`, disabled: n >= most(id) || total() >= DECK_RULES.maxCards, onclick: () => add(id) },
                '+',
              ),
            );
          })
        : [h('p.deck-empty', null, t('deckEmpty'))]),
    );
    if (flash) rows.querySelector(`[data-card="${flash}"]`)?.scrollIntoView({ block: 'nearest' });
    // The rows were rebuilt: keep the card under the mouse shown (or hide it if it left the deck).
    if (hovered) preview();
  };

  // ---------------------------------------------------------------------------
  // The header: how many cards, of which schools and costs, and what is missing
  // ---------------------------------------------------------------------------
  const counter = h('div.deck-counter', { 'aria-live': 'polite' });
  const status = h('p.deck-status');
  const schools = h('div.deck-schools');
  const curve = h('div.deck-curve', { 'aria-hidden': 'true' });
  const save = h('button.btn.primary.deck-save', { type: 'button', onclick: () => commit() }, t('deckSave')) as HTMLButtonElement;
  const fill = h(
    'button.btn.deck-fill',
    {
      type: 'button',
      title: t('deckCompleteHint'),
      onclick: () => replaceAll(completeDeck(opts.owned, list())),
    },
    t('deckComplete'),
  ) as HTMLButtonElement;

  const drawHead = (): void => {
    const n = total();
    const { minCards, maxCards } = DECK_RULES;
    const ok = n >= minCards && n <= maxCards;
    counter.className = `deck-counter ${ok ? 'ok' : 'bad'}`;
    counter.replaceChildren(h('strong', null, String(n)), h('span', null, t('deckRange', { min: minCards, max: maxCards })));
    status.textContent = n < minCards ? t('deckNeeds', { n: minCards - n }) : n === maxCards ? t('deckAtMax') : t('deckReady');
    status.className = `deck-status ${ok ? 'ok' : 'bad'}`;
    save.disabled = !ok;
    fill.disabled = n >= minCards;

    const deck = list();
    schools.replaceChildren(
      ...SCHOOLS.map((s) =>
        h('span.deck-school', { class: `s-${s}`, title: L(SCHOOL_NAMES[s]) }, html(iconSvg(SCHOOL_ICON[s])), String(deck.filter((id) => getCard(id).school === s).length)),
      ),
    );
    const bands = BANDS.map((band) => deck.filter((id) => band.fits(getCard(id).cost)).length);
    const tallest = Math.max(1, ...bands);
    curve.replaceChildren(
      ...BANDS.map((band, i) => h('span.deck-bar', { title: `${t('deckCost')} ${band.label}: ${bands[i]}` }, h('i', { style: `height:${Math.round((bands[i]! / tallest) * 100)}%` }), h('small', null, band.label))),
    );
  };

  const changed = (id: CardId, added: boolean): void => {
    drawTile(id);
    drawDeck(added ? id : undefined);
    drawHead();
  };

  // ---------------------------------------------------------------------------
  // Leaving
  // ---------------------------------------------------------------------------
  const close = (): void => {
    if (closed) return;
    closed = true;
    hideCardPreview();
    window.removeEventListener('keydown', onKey, true);
    el.classList.remove('in');
    setTimeout(() => el.remove(), 240);
    opts.onClose?.();
  };

  const commit = (): void => {
    const n = total();
    if (n < DECK_RULES.minCards || n > DECK_RULES.maxCards) return;
    audio.play('uiClick');
    opts.onSave(list());
    toast(t('deckSaved'));
    close();
  };

  const cancel = h('button.btn.deck-cancel', { type: 'button' }, t('cancel')) as HTMLButtonElement;
  /** Leaving with changes asks once: the second press leaves. */
  const leave = (): void => {
    if (dirty() && !cancel.dataset.armed) {
      cancel.dataset.armed = '1';
      cancel.textContent = t('deckDiscard');
      cancel.classList.add('danger');
      nudge(cancel);
      return;
    }
    audio.play('uiBack');
    close();
  };
  cancel.onclick = leave;
  const onKey = (e: KeyboardEvent): void => {
    // The card zoom and the tutorial guide sit on top and take their own keys.
    if (e.key !== 'Escape' || document.querySelector('.card-zoom-layer, .coach-layer')) return;
    e.stopPropagation();
    leave();
  };

  const el = h(
    'div.deck-editor',
    { role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title ?? t('deckTitle') },
    h(
      'header.deck-head',
      null,
      h('h2', null, opts.title ?? t('deckTitle')),
      counter,
      schools,
      curve,
      h(
        'div.deck-actions',
        null,
        h('button.btn.deck-recommended', { type: 'button', title: t('deckRecommendedHint'), onclick: () => replaceAll(opts.recommended()) }, t('deckRecommended')),
        fill,
        cancel,
        save,
      ),
    ),
    h(
      'div.deck-body',
      null,
      h('section.deck-collection.panel', null, h('div.deck-section-head', null, h('h3', null, t('deckCollection')), filters), grid, h('p.deck-hint', null, t('deckHint'))),
      h('section.deck-list.panel', null, h('div.deck-section-head', null, h('h3', null, t('deckYours')), status), rows),
    ),
  );

  drawFilters();
  drawGrid();
  drawDeck();
  drawHead();
  window.addEventListener('keydown', onKey, true);
  document.getElementById('overlay')!.appendChild(el);
  audio.play('uiOpen');
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('in')));
  return { el, close };
}
