import { MAX_DECKS, collectionOf, parseDecks, playableDeck, recommendedDeck, type SavedDeck } from '@cardcraft-castles/campaign';
import type { CardId } from '@cardcraft-castles/engine';
import { loadCampaign } from './campaignStore';
import { unlockedCards } from './collectionStore';

/** The decks built in "My decks" and which one the player last chose, kept on this device. */

const KEY = 'cardcraft-castles:decks';
const CHOICE_KEY = 'cardcraft-castles:last-deck';

/** `common`: the deck of every base card, for all sides. `recommended`: the one the game lends. Otherwise a saved deck's id. */
export type DeckChoice = 'common' | 'recommended' | (string & {});
/** Online never offers the common deck, so each remembers its own choice. */
export type DeckPlace = 'solo' | 'online';

/** Copies of each card the player owns outside the campaign. */
export function ownedCards(): Map<CardId, number> {
  // Reading the campaign adds its cards to the collection (one from before the collection existed).
  loadCampaign();
  return collectionOf(unlockedCards());
}

export function loadDecks(): SavedDeck[] {
  try {
    return parseDecks(JSON.parse(localStorage.getItem(KEY) ?? '[]'));
  } catch {
    return [];
  }
}

/** False when the browser would not store them. */
function store(decks: SavedDeck[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(decks));
    return true;
  } catch {
    return false;
  }
}

export const canAddDeck = (): boolean => loadDecks().length < MAX_DECKS;

/** Adds a deck, or replaces the one with its id. A new deck becomes the one chosen for the next game. */
export function saveDeck(deck: SavedDeck): boolean {
  const decks = loadDecks();
  const at = decks.findIndex((d) => d.id === deck.id);
  if (at >= 0) decks[at] = deck;
  else decks.push(deck);
  if (!store(decks)) return false;
  if (at < 0) for (const place of ['solo', 'online'] as const) rememberChoice(place, deck.id);
  return true;
}

export function deleteDeck(id: string): void {
  store(loadDecks().filter((d) => d.id !== id));
}

export function newDeckId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The deck last chosen there; the game's default when there is none or it was deleted. */
export function lastChoice(place: DeckPlace): DeckChoice {
  const fallback = place === 'online' ? 'recommended' : 'common';
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(`${CHOICE_KEY}:${place}`);
  } catch {
    // Storage blocked: the default.
  }
  if (!stored || (stored === 'common' && place === 'online')) return fallback;
  return stored === 'common' || stored === 'recommended' || loadDecks().some((d) => d.id === stored) ? stored : fallback;
}

export function rememberChoice(place: DeckPlace, choice: DeckChoice): void {
  try {
    localStorage.setItem(`${CHOICE_KEY}:${place}`, choice);
  } catch {
    // Not important.
  }
}

/** The cards of a choice, legal and ready to play; null for the common deck. */
export function deckCards(choice: DeckChoice): CardId[] | null {
  if (choice === 'common') return null;
  const deck = loadDecks().find((d) => d.id === choice);
  return deck ? playableDeck(deck, ownedCards()) : recommendedDeck();
}
