import { getCard, isCardId } from './catalog';
import type { CardId, Rarity } from './types';

/**
 * The rules a hand-built deck must follow. They are apart from the game
 * rules: the engine plays any list it is given (campaign rivals, tests), and
 * whoever accepts a player's deck (the editor, the server) checks it here.
 *
 * The numbers come from `pnpm --filter @cardcraft-castles/ai decks`: with few
 * copies and at least 40 cards a deck needs some 27 different cards, and
 * games between two tuned decks last about as long as with the common deck.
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
  maxCopies: Object.freeze({ comun: 2, rara: 1, epica: 1, legendaria: 1 }),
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
