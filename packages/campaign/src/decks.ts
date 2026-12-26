import { CARDS, completeDeck, fitDeck, getCard, isCardId, isHeroId, isLegalDeck, type CardId, type HeroId } from '@cardcraft-castles/engine';
import { STARTING_CARDS } from './data';
import { DEFAULT_DECK_SIZE, copiesOf } from './progress';

/**
 * The decks players build outside the campaign ("My decks") and the cards
 * they build them with. Like the rest of this package it touches neither
 * storage nor the screen; the client keeps the list.
 */

export interface SavedDeck {
  id: string;
  name: string;
  /** Hero on the cover. Any hero can play the deck. */
  hero: HeroId;
  cards: CardId[];
}

/** Most decks a player keeps. */
export const MAX_DECKS = 12;
export const DECK_NAME_MAX = 24;

export type Collection = ReadonlyMap<CardId, number>;

/**
 * Copies of each card a player owns outside the campaign: the starting cards
 * and every card they ever unlocked, with the usual copies for its rarity.
 * Copies a territory holds after a defeat only matter in that campaign.
 */
export function collectionOf(unlocked: Iterable<string>): Map<CardId, number> {
  const ids = new Set<string>([...STARTING_CARDS, ...unlocked]);
  return new Map(CARDS.filter((c) => ids.has(c.id) && c.rarity !== 'divina').map((c) => [c.id, copiesOf(c.id)]));
}

/** Every card of the game (Divine cards apart), with the usual copies: what the recommended deck is built from. */
export function fullCollection(): Map<CardId, number> {
  return collectionOf(CARDS.map((c) => c.id));
}

/** The deck the game lends to anyone who does not bring their own. The same for everybody. */
export function recommendedDeck(): CardId[] {
  return completeDeck(fullCollection(), [], { size: DEFAULT_DECK_SIZE });
}

/** Whether every copy of `deck` is in `owned`. */
export function ownsDeck(owned: Collection, deck: readonly CardId[]): boolean {
  const counts = new Map<CardId, number>();
  for (const id of deck) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].every(([id, n]) => n <= (owned.get(id) ?? 0));
}

/**
 * The deck an AI brings against a player's own deck: the best of the same
 * collection and the same size, so the rival is never behind nor ahead for
 * the cards it has. Against the recommended deck it draws from every card.
 */
export function aiDeckAgainst(deck: readonly CardId[], owned: Collection): CardId[] {
  return completeDeck(ownsDeck(owned, deck) ? owned : fullCollection(), [], { size: deck.length });
}

/** The saved list read back from storage. Entries that make no sense are dropped; cards this version does not know are left out. */
export function parseDecks(raw: unknown): SavedDeck[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedDeck[] = [];
  for (const entry of raw as unknown[]) {
    if (!entry || typeof entry !== 'object') continue;
    const { id, name, hero, cards } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || !id || out.some((d) => d.id === id) || !Array.isArray(cards)) continue;
    out.push({
      id,
      name: typeof name === 'string' ? name.slice(0, DECK_NAME_MAX) : '',
      hero: typeof hero === 'string' && isHeroId(hero) ? hero : 'arquitecta',
      cards: cards.filter((c): c is CardId => typeof c === 'string' && isCardId(c) && getCard(c).rarity !== 'divina'),
    });
  }
  return out;
}

/** The cards a saved deck goes into a game with: as saved, or made to fit when the rules or the collection changed under it. */
export function playableDeck(deck: SavedDeck, owned: Collection): CardId[] {
  return isLegalDeck(deck.cards) && ownsDeck(owned, deck.cards) ? deck.cards.slice() : fitDeck(owned, deck.cards);
}
