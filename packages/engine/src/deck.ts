import { CARDS, getCard, isCardId } from './catalog';
import { CARD_POWER } from './data/cardPower';
import type { CardId, Rarity } from './types';

/**
 * The rules a hand-built deck must follow. They are apart from the game
 * rules: the engine plays any list it is given (campaign rivals, tests), and
 * whoever accepts a player's deck (the editor, the server) checks it here.
 *
 * 40 to 60 cards and up to 5 copies of any card, whatever its rarity. The
 * simulations behind it are in `pnpm --filter @cardcraft-castles/ai decks`
 * (fewer copies make for longer games; 5 of anything was the owner's choice).
 */
export interface DeckRules {
  minCards: number;
  maxCards: number;
  /** Most copies of one card, by its rarity. */
  maxCopies: Record<Rarity, number>;
}

export const DECK_RULES: DeckRules = Object.freeze({
  minCards: 40,
  maxCards: 60,
  // Divine cards never go in a deck: their owner always carries one copy on top of it.
  maxCopies: Object.freeze({ comun: 5, rara: 5, epica: 5, legendaria: 5, divina: 0 }),
});

export type DeckProblem =
  | { code: 'tooFewCards'; count: number; min: number }
  | { code: 'tooManyCards'; count: number; max: number }
  | { code: 'tooManyCopies'; cardId: CardId; count: number; max: number }
  | { code: 'unknownCard'; cardId: string };

/** Most copies of a card a deck may carry. */
export function maxCopiesOf(cardId: CardId, rules: DeckRules = DECK_RULES): number {
  return rules.maxCopies[getCard(cardId).rarity];
}

/** Everything that keeps a list from being a legal deck, in a stable order. Empty when it is legal. */
export function deckProblems(deck: readonly string[], rules: DeckRules = DECK_RULES): DeckProblem[] {
  const problems: DeckProblem[] = [];
  if (deck.length < rules.minCards) problems.push({ code: 'tooFewCards', count: deck.length, min: rules.minCards });
  if (deck.length > rules.maxCards) problems.push({ code: 'tooManyCards', count: deck.length, max: rules.maxCards });
  const counts = new Map<string, number>();
  for (const id of deck) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const [id, count] of counts) {
    if (!isCardId(id)) problems.push({ code: 'unknownCard', cardId: id });
    else if (count > maxCopiesOf(id, rules)) problems.push({ code: 'tooManyCopies', cardId: id, count, max: maxCopiesOf(id, rules) });
  }
  return problems;
}

export function isLegalDeck(deck: readonly string[], rules: DeckRules = DECK_RULES): deck is CardId[] {
  return deckProblems(deck, rules).length === 0;
}

/** How much the deck builder likes a card (see `CARD_POWER`). */
export function cardPower(cardId: CardId): number {
  return CARD_POWER[cardId] ?? 0;
}

function countsOf(deck: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const id of deck) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

/** A deck as a list in catalog order, from how many copies of each card it carries. */
function listOf(counts: ReadonlyMap<string, number>): CardId[] {
  const deck: CardId[] = [];
  for (const card of CARDS) for (let i = 0; i < (counts.get(card.id) ?? 0); i++) deck.push(card.id);
  return deck;
}

export interface CompleteOptions {
  /** How many cards the deck should end with (default: the minimum). Never more than the maximum. */
  size?: number;
  /** Copies of one card the builder adds before moving on to the next best one (default 3), for variety. */
  perCard?: number;
  rules?: DeckRules;
}

/**
 * The "Complete" button: keeps what is in `deck` and adds the strongest cards
 * of `owned` (copies the player has of each card) until the deck reaches
 * `size`. It adds up to `perCard` copies of each card first, and only goes
 * past that when the collection is too small to fill the deck otherwise.
 * Returns the deck in catalog order; shorter than `size` when `owned` runs out.
 */
export function completeDeck(owned: ReadonlyMap<CardId, number>, deck: readonly CardId[] = [], options: CompleteOptions = {}): CardId[] {
  const rules = options.rules ?? DECK_RULES;
  const size = Math.min(options.size ?? rules.minCards, rules.maxCards);
  const counts = countsOf(deck);
  let total = deck.length;
  const best = CARDS.filter((c) => (owned.get(c.id) ?? 0) > 0)
    .map((c, i) => ({ id: c.id, power: cardPower(c.id), i }))
    .sort((a, b) => b.power - a.power || a.i - b.i);
  for (const limit of [options.perCard ?? 3, Infinity]) {
    for (const { id } of best) {
      const most = Math.min(owned.get(id) ?? 0, maxCopiesOf(id, rules), limit);
      while (total < size && (counts.get(id) ?? 0) < most) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
        total += 1;
      }
    }
  }
  return listOf(counts);
}

/**
 * Makes a saved deck playable again after the collection changed under it (a
 * copy lost in a defeat, a card that no longer exists): drops what the player
 * no longer has, trims the weakest cards over the maximum and fills up to the
 * minimum with the best of the rest. A legal deck the player owns comes back as it was.
 */
export function fitDeck(owned: ReadonlyMap<CardId, number>, deck: readonly string[], rules: DeckRules = DECK_RULES): CardId[] {
  const counts = new Map<CardId, number>();
  for (const [id, n] of countsOf(deck)) {
    if (!isCardId(id)) continue;
    const keep = Math.min(n, owned.get(id) ?? 0, maxCopiesOf(id, rules));
    if (keep > 0) counts.set(id, keep);
  }
  let kept = listOf(counts);
  if (kept.length > rules.maxCards) {
    // Weakest first, so those are the ones that go.
    const weakest = kept.slice().sort((a, b) => cardPower(a) - cardPower(b));
    for (const id of weakest.slice(0, kept.length - rules.maxCards)) counts.set(id, counts.get(id)! - 1);
    kept = listOf(counts);
  }
  return kept.length < rules.minCards ? completeDeck(owned, kept, { rules }) : kept;
}
