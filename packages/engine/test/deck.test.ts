import { describe, expect, it } from 'vitest';
import { CARDS, DECK_RULES, buildDeckList, DEFAULT_RULES, cardPower, completeDeck, deckProblems, fitDeck, isLegalDeck, maxCopiesOf } from '../src/index';
import type { CardId } from '../src/index';

const copies = (deck: readonly string[], id: string): number => deck.filter((c) => c === id).length;
/** Five copies of each card, in catalog order. */
const fives = CARDS.flatMap((c) => Array.from({ length: 5 }, () => c.id));
/** What the common deck holds: 4, 3, 2 or 1 copies by rarity. */
const common = new Map<CardId, number>();
for (const id of buildDeckList(DEFAULT_RULES)) common.set(id, (common.get(id) ?? 0) + 1);

describe('deck rules', () => {
  it('allows 5 copies of any card, whatever its rarity', () => {
    for (const id of ['escaramuza', 'catapulta', 'reloj-de-arena', 'ciudadela-eterna'] as const) expect(maxCopiesOf(id)).toBe(5);
  });

  it('accepts decks from 40 to 60 cards', () => {
    expect(isLegalDeck(fives.slice(0, DECK_RULES.minCards))).toBe(true);
    expect(isLegalDeck(fives.slice(0, DECK_RULES.maxCards))).toBe(true);
  });

  it('says what is wrong with a deck', () => {
    expect(deckProblems(fives.slice(0, 39))).toEqual([{ code: 'tooFewCards', count: 39, min: 40 }]);
    expect(deckProblems(fives.slice(0, 61))).toEqual([{ code: 'tooManyCards', count: 61, max: 60 }]);
    expect(deckProblems([...fives.slice(0, 40), fives[0]!])).toEqual([{ code: 'tooManyCopies', cardId: fives[0], count: 6, max: 5 }]);
    expect(deckProblems([...fives.slice(0, 40), 'nope'])).toEqual([{ code: 'unknownCard', cardId: 'nope' }]);
  });

  it('checks against other limits when given', () => {
    const rules = { minCards: 10, maxCards: 20, maxCopies: { comun: 2, rara: 1, epica: 1, legendaria: 1, divina: 0 } };
    expect(deckProblems(['escaramuza', 'escaramuza', 'escaramuza'], rules)).toEqual([
      { code: 'tooFewCards', count: 3, min: 10 },
      { code: 'tooManyCopies', cardId: 'escaramuza', count: 3, max: 2 },
    ]);
  });
});

describe('completing a deck', () => {
  it('fills an empty deck to the minimum with the strongest cards, three copies at most of each', () => {
    const deck = completeDeck(common);
    expect(deck.length).toBe(40);
    expect(isLegalDeck(deck)).toBe(true);
    for (const id of new Set(deck)) expect(copies(deck, id)).toBeLessThanOrEqual(Math.min(3, common.get(id)!));
    const weakestIn = Math.min(...deck.map(cardPower));
    const left = CARDS.filter((c) => !deck.includes(c.id));
    expect(Math.max(...left.map((c) => cardPower(c.id)))).toBeLessThanOrEqual(weakestIn);
  });

  it('keeps the cards already chosen', () => {
    const chosen: CardId[] = ['cantera-abierta', 'cantera-abierta', 'contrafuertes'];
    const deck = completeDeck(common, chosen, { size: 50 });
    expect(deck.length).toBe(50);
    expect(copies(deck, 'cantera-abierta')).toBe(2);
    expect(copies(deck, 'contrafuertes')).toBe(1);
  });

  it('uses more copies of each card when the collection is small, and stops when it runs out', () => {
    const few = new Map<CardId, number>(CARDS.slice(0, 10).map((c) => [c.id, 4]));
    expect(completeDeck(few).length).toBe(40);
    const tiny = new Map<CardId, number>(CARDS.slice(0, 5).map((c) => [c.id, 4]));
    expect(completeDeck(tiny).length).toBe(20);
  });

  it('never goes past the maximum', () => {
    expect(completeDeck(common, [], { size: 200 }).length).toBe(60);
  });
});

describe('fitting a saved deck to the collection', () => {
  it('leaves a legal deck the player owns as it was', () => {
    const deck = completeDeck(common, [], { size: 45 });
    expect(fitDeck(common, deck)).toEqual(deck);
  });

  it('drops copies the player no longer has and fills the gap', () => {
    const deck = completeDeck(common);
    const gone = deck[0]!;
    const owned = new Map(common);
    owned.set(gone, copies(deck, gone) - 1);
    const fitted = fitDeck(owned, deck);
    expect(copies(fitted, gone)).toBe(copies(deck, gone) - 1);
    expect(fitted.length).toBe(40);
  });

  it('drops unknown cards and trims the weakest over the maximum', () => {
    const owned = new Map<CardId, number>(CARDS.map((c) => [c.id, 5]));
    const fitted = fitDeck(owned, [...fives.slice(0, 70), 'nope']);
    expect(fitted.length).toBe(60);
    expect(isLegalDeck(fitted)).toBe(true);
    const dropped = fives.slice(0, 70).filter((id) => copies(fitted, id) < 5);
    expect(Math.max(...dropped.map(cardPower))).toBeLessThanOrEqual(Math.min(...fitted.map(cardPower)));
  });
});
