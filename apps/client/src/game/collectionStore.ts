/**
 * The cards this player has ever unlocked, kept on this device apart from the
 * campaign: starting a new campaign (or deleting it) never takes them away.
 * `campaignStore` adds to the list; `deckStore` turns it into a collection.
 */
const KEY = 'cardcraft-castles:collection';

/** Card ids unlocked, as stored. May name cards this version does not know. */
export function unlockedCards(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Keeps cards the campaign unlocked. */
export function rememberCards(ids: readonly string[]): void {
  const stored = unlockedCards();
  const all = new Set([...stored, ...ids]);
  if (all.size === stored.length) return;
  try {
    localStorage.setItem(KEY, JSON.stringify([...all]));
  } catch {
    // Storage full or blocked: they are added again from the campaign next time.
  }
}
