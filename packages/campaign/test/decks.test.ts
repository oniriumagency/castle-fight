import { describe, expect, it } from 'vitest';
import { CARDS, isLegalDeck } from '@cardcraft-castles/engine';
import { STARTING_CARDS, aiDeckAgainst, collectionOf, fullCollection, ownsDeck, parseDecks, playableDeck, recommendedDeck } from '../src';

const starter = collectionOf([]);

describe('decks built outside the campaign', () => {
  it('owns the starting cards and whatever was unlocked, never Divine cards or unknown ids', () => {
    expect([...starter.keys()].sort()).toEqual([...STARTING_CARDS].sort());
    const divine = CARDS.find((c) => c.rarity === 'divina')!.id;
    const legendary = CARDS.find((c) => c.rarity === 'legendaria')!.id;
    const owned = collectionOf([divine, legendary, 'nope']);
    expect(owned.get(legendary)).toBe(1);
    expect(owned.size).toBe(starter.size + 1);
  });

  it('lends a legal recommended deck', () => {
    expect(isLegalDeck(recommendedDeck())).toBe(true);
    expect(ownsDeck(fullCollection(), recommendedDeck())).toBe(true);
  });

  it('gives the AI a deck of the same size from the same collection', () => {
    const mine = STARTING_CARDS.flatMap((id) => [id, id, id]).slice(0, 45);
    const rival = aiDeckAgainst(mine, starter);
    expect(rival).toHaveLength(45);
    expect(ownsDeck(starter, rival)).toBe(true);
    expect(aiDeckAgainst(recommendedDeck(), starter)).toEqual(recommendedDeck());
  });

  it('reads saved decks back, dropping what makes no sense', () => {
    const good = { id: 'a', name: 'Muro', hero: 'guardian', cards: [STARTING_CARDS[0]!, 'nope', 7] };
    const decks = parseDecks([good, { ...good }, null, { id: 'b' }, { id: 'c', hero: 'batman', cards: [] }]);
    expect(decks).toEqual([
      { id: 'a', name: 'Muro', hero: 'guardian', cards: [STARTING_CARDS[0]] },
      { id: 'c', name: '', hero: 'arquitecta', cards: [] },
    ]);
    expect(parseDecks('x')).toEqual([]);
  });

  it('plays a saved deck as it is, or fits it to the collection', () => {
    const cards = STARTING_CARDS.flatMap((id) => [id, id, id]).slice(0, 45);
    const deck = { id: 'a', name: 'A', hero: 'guardian', cards };
    expect(playableDeck(deck, starter)).toEqual(cards);
    const fitted = playableDeck({ ...deck, cards: recommendedDeck() }, starter);
    expect(isLegalDeck(fitted) && ownsDeck(starter, fitted)).toBe(true);
  });
});
