import { describe, expect, it } from 'vitest';
import { CARDS, DECK_RULES, deckProblems, isLegalDeck, maxCopiesOf } from '../src/index';

/** As many copies of every card as the rules allow, commons first. */
const fullest = CARDS.slice()
  .sort((a, b) => maxCopiesOf(b.id) - maxCopiesOf(a.id))
  .flatMap((c) => Array.from({ length: maxCopiesOf(c.id) }, () => c.id));

describe('deck rules', () => {
  it('allows 2 copies of a common and 1 of anything rarer', () => {
    expect(maxCopiesOf('escaramuza')).toBe(2);
    expect(maxCopiesOf('catapulta')).toBe(1);
    expect(maxCopiesOf('reloj-de-arena')).toBe(1);
    expect(maxCopiesOf('ciudadela-eterna')).toBe(1);
  });

  it('accepts decks from the minimum to the maximum size', () => {
    expect(isLegalDeck(fullest.slice(0, DECK_RULES.minCards))).toBe(true);
    expect(isLegalDeck(fullest.slice(0, DECK_RULES.maxCards))).toBe(true);
  });

  it('the cards in the game are enough to fill the biggest deck', () => {
    expect(fullest.length).toBeGreaterThanOrEqual(DECK_RULES.maxCards);
  });

  it('says what is wrong with a deck', () => {
    expect(deckProblems(fullest.slice(0, 39))).toEqual([{ code: 'tooFewCards', count: 39, min: 40 }]);
    expect(deckProblems(fullest.slice(0, 61))).toEqual([{ code: 'tooManyCards', count: 61, max: 60 }]);
    const tripled = [...fullest.slice(0, 40), fullest[0]!];
    expect(deckProblems(tripled)).toEqual([{ code: 'tooManyCopies', cardId: fullest[0], count: 3, max: 2 }]);
    const stranger = [...fullest.slice(0, 40), 'nope'];
    expect(deckProblems(stranger)).toEqual([{ code: 'unknownCard', cardId: 'nope' }]);
  });

  it('checks against other limits when given', () => {
    const rules = { minCards: 30, maxCards: 40, maxCopies: { comun: 4, rara: 3, epica: 2, legendaria: 1 } };
    const deck = Array.from({ length: 32 }, (_, i) => fullest.filter((id) => maxCopiesOf(id) === 2)[(i >> 2) * 2]!);
    expect(deckProblems(deck, rules)).toEqual([]);
    expect(isLegalDeck(deck)).toBe(false);
  });
});
