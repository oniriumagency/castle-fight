import { CARDS, DECK_RULES, DEFAULT_RULES, cardPower, completeDeck, deckProblems, fitDeck, getCard, isCardId, isHeroId } from '@cardcraft-castles/engine';
import type { BattleEventId, CardId, HeroId, Rules, SeatOptions } from '@cardcraft-castles/engine';
import {
  DIVINE_CARDS,
  EARLY_CARDS,
  EARLY_PER_VICTORY,
  FINAL_RIVALS,
  FIRST_CARDS,
  RIVAL_KINGDOMS,
  STARTING_CARDS,
  STARTING_HERO,
  TERRITORIES,
  getKingdom,
  getTerrain,
  getTerritory,
  isTerritoryId,
  neighboursOf,
  type KingdomId,
  type Territory,
} from './data';

/**
 * The player's progress through the campaign and the pure rules that move
 * it on: which territories can be attacked, how each battle is set up, and
 * what winning or losing it does. Nothing here touches storage or the
 * screen, so the client, the tests and the simulations share it.
 */

export type CampaignDifficulty = 'historia' | 'normal' | 'dificil';
export const CAMPAIGN_DIFFICULTIES: readonly CampaignDifficulty[] = ['historia', 'normal', 'dificil'];

export interface CampaignSave {
  v: typeof CAMPAIGN_VERSION;
  difficulty: CampaignDifficulty;
  /** Began with `FIRST_CARDS`. Absent in campaigns from before that, which began with every basic card and go on as they were. */
  fewCards?: true;
  /** Territories the player holds, in the order they were taken (Valdepiedra first). */
  conquered: string[];
  /** Cards unlocked: each one comes with the usual copies for its rarity. */
  unlocked: CardId[];
  /** Copies taken by a territory after a defeat there (one entry per copy), won back by conquering it. */
  held: Record<string, CardId[]>;
  /**
   * The deck the player built, copies included. Absent until they change it:
   * the game then builds one for them (`defaultDeck`). It may name copies the
   * player has since lost; `playerDeck` is what actually goes into battle.
   */
  deck?: CardId[];
  /** Heroes the player can lead into battle: the Architect and every hero defeated in their castle. */
  allies: HeroId[];
  /** Hero picked for the last battle (preselected next time). */
  hero: HeroId;
  /** Scenes and dialogues already shown. */
  seen: string[];
  /** The battle being played, so its result is applied once even after a reload. */
  pending: { id: string; territory: string; hero: HeroId } | null;
  wins: number;
  losses: number;
  finished: boolean;
  startedAt: number;
  /**
   * Progress this version of the game does not know (a territory, card or hero
   * that was removed or renamed without a `RENAMED` entry). It is kept aside
   * instead of being thrown away, and comes back on its own as soon as the id
   * exists again or a rename is added. Absent when there is nothing to keep.
   */
  retired?: RetiredProgress;
}

export interface RetiredProgress {
  conquered: string[];
  unlocked: string[];
  allies: string[];
  held: Record<string, string[]>;
}

/**
 * Version of the save format. Bump it only when the shape of `CampaignSave`
 * changes in a way `parseCampaign` cannot read by itself, and add the step
 * from the previous version to `MIGRATIONS`: every save ever written must
 * keep loading after an update.
 */
export const CAMPAIGN_VERSION = 1;

/**
 * Upgrades a save from version `n` to `n + 1`, by key `n`. Saves are run
 * through every step from their own version to `CAMPAIGN_VERSION`.
 */
const MIGRATIONS: Record<number, (save: Record<string, unknown>) => Record<string, unknown>> = {};

/**
 * Ids renamed since the campaign shipped, old to new. When a territory, card
 * or hero changes its id, add it here so the progress saved under the old one
 * carries over to the new one instead of being set aside.
 */
export const RENAMED: { territories: Record<string, string>; cards: Record<string, string>; heroes: Record<string, string> } = {
  territories: {},
  cards: {},
  heroes: {},
};

/** A defeat never leaves the player with fewer cards than a deck needs. */
export const MIN_DECK = DECK_RULES.minCards;

/** Most cards in the deck the game builds for a player who has not built their own. */
export const DEFAULT_DECK_SIZE = 54;

export function newCampaign(difficulty: CampaignDifficulty = 'normal', now = Date.now()): CampaignSave {
  return {
    v: CAMPAIGN_VERSION,
    difficulty,
    fewCards: true,
    conquered: ['valdepiedra'],
    unlocked: FIRST_CARDS.slice(),
    held: {},
    allies: [STARTING_HERO],
    hero: STARTING_HERO,
    seen: [],
    pending: null,
    wins: 0,
    losses: 0,
    finished: false,
    startedAt: now,
  };
}

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []);
const unique = <T>(xs: T[]): T[] => [...new Set(xs)];

/** Splits ids into those this version knows (renames applied) and those it does not. */
function sortIds<T extends string>(ids: string[], renamed: Record<string, string>, known: (id: string) => id is T): { ok: T[]; unknown: string[] } {
  const ok: T[] = [];
  const unknown: string[] = [];
  for (const raw of ids) {
    const id = renamed[raw] ?? raw;
    if (known(id)) ok.push(id);
    else unknown.push(raw);
  }
  return { ok, unknown };
}

/** Whether a save was written by a newer version of the game than this one (it is never read nor overwritten here). */
export function isFutureCampaign(raw: unknown): boolean {
  return !!raw && typeof raw === 'object' && typeof (raw as { v?: unknown }).v === 'number' && (raw as { v: number }).v > CAMPAIGN_VERSION;
}

/**
 * A save read back from storage, brought up to the current version, or null
 * when it is not a campaign at all (or comes from a newer version of the game).
 * Anything this version does not recognise is set aside in `retired`, never lost.
 */
export function parseCampaign(raw: unknown): CampaignSave | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  let s = raw as Record<string, unknown>;
  let v = typeof s.v === 'number' ? s.v : 1;
  if (!Number.isInteger(v) || v < 1 || v > CAMPAIGN_VERSION) return null;
  for (; v < CAMPAIGN_VERSION; v++) {
    const step = MIGRATIONS[v];
    if (!step) return null;
    s = step(s);
  }
  if (!Array.isArray(s.conquered)) return null;

  const old = (s.retired ?? {}) as Partial<Record<keyof RetiredProgress, unknown>>;
  const isTerritory = (id: string): id is string => isTerritoryId(id);
  const conquered = sortIds(unique([...strings(s.conquered), ...strings(old.conquered)]), RENAMED.territories, isTerritory);
  if (!conquered.ok.includes('valdepiedra')) conquered.ok.unshift('valdepiedra');
  const unlocked = sortIds(unique([...strings(s.unlocked), ...strings(old.unlocked)]), RENAMED.cards, isCardId);
  const allies = sortIds(unique([...strings(s.allies), ...strings(old.allies)]), RENAMED.heroes, isHeroId);
  if (!allies.ok.includes(STARTING_HERO)) allies.ok.unshift(STARTING_HERO);

  const held: Record<string, CardId[]> = {};
  const retiredHeld: Record<string, string[]> = {};
  const heldSources = [s.held, old.held].filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x));
  for (const source of heldSources) {
    for (const [rawTerritory, rawCards] of Object.entries(source)) {
      const territory = RENAMED.territories[rawTerritory] ?? rawTerritory;
      const cards = sortIds(strings(rawCards), RENAMED.cards, isCardId);
      if (isTerritoryId(territory)) {
        if (cards.ok.length) held[territory] = [...(held[territory] ?? []), ...cards.ok];
        if (cards.unknown.length) retiredHeld[territory] = [...(retiredHeld[territory] ?? []), ...cards.unknown];
      } else {
        const all = strings(rawCards);
        if (all.length) retiredHeld[rawTerritory] = [...(retiredHeld[rawTerritory] ?? []), ...all];
      }
    }
  }

  // Cards of the deck this version does not know are simply left out: the deck is refilled when it is used.
  const deck = sortIds(strings(s.deck), RENAMED.cards, isCardId).ok;

  const rename = (id: unknown, map: Record<string, string>): string => (typeof id === 'string' ? (map[id] ?? id) : '');
  const hero = rename(s.hero, RENAMED.heroes);
  const p = s.pending as Record<string, unknown> | null | undefined;
  const pendingTerritory = rename(p?.territory, RENAMED.territories);
  const pendingHero = rename(p?.hero, RENAMED.heroes);
  const pending =
    p && typeof p === 'object' && isTerritoryId(pendingTerritory) && isHeroId(pendingHero) && typeof p.id === 'string'
      ? { id: p.id, territory: pendingTerritory, hero: pendingHero }
      : null;

  const save: CampaignSave = {
    v: CAMPAIGN_VERSION,
    // A difficulty this version does not know plays as normal rather than losing the campaign.
    difficulty: CAMPAIGN_DIFFICULTIES.includes(s.difficulty as CampaignDifficulty) ? (s.difficulty as CampaignDifficulty) : 'normal',
    ...(s.fewCards === true ? { fewCards: true as const } : {}),
    conquered: conquered.ok,
    unlocked: unlocked.ok,
    held,
    ...(deck.length ? { deck } : {}),
    allies: allies.ok,
    hero: allies.ok.includes(hero as HeroId) ? (hero as HeroId) : STARTING_HERO,
    seen: unique(strings(s.seen)),
    pending,
    wins: Number(s.wins) || 0,
    losses: Number(s.losses) || 0,
    finished: !!s.finished,
    startedAt: Number(s.startedAt) || Date.now(),
  };
  if (conquered.unknown.length || unlocked.unknown.length || allies.unknown.length || Object.keys(retiredHeld).length) {
    save.retired = { conquered: conquered.unknown, unlocked: unlocked.unknown, allies: allies.unknown, held: retiredHeld };
  }
  return save;
}

// ---------------------------------------------------------------------------
// Where the player stands
// ---------------------------------------------------------------------------

export function isConquered(save: CampaignSave, territory: string): boolean {
  return save.conquered.includes(territory);
}

/** Rival heroes beaten in their castle. Drives the difficulty and the ultimate. */
export function heroesDefeated(save: CampaignSave): number {
  return RIVAL_KINGDOMS.filter((k) => isConquered(save, `${k}-castillo`)).length;
}

/** The ultimate wakes up after the first hero falls. */
export function ultimateAwake(save: CampaignSave): boolean {
  return heroesDefeated(save) >= 1;
}

/** Territories the player may attack now: next to one they hold (the Crown once all five castles have fallen). */
export function attackable(save: CampaignSave): string[] {
  if (save.finished) return [];
  const out: string[] = [];
  for (const t of TERRITORIES) {
    if (isConquered(save, t.id)) continue;
    if (t.kind === 'final') {
      if (heroesDefeated(save) === RIVAL_KINGDOMS.length) out.push(t.id);
      continue;
    }
    // The hero waits in the castle until all of their captains have fallen.
    if (t.kind === 'castle' && !castleOpen(save, t.kingdom!)) continue;
    if (neighboursOf(t.id).some((n) => isConquered(save, n))) out.push(t.id);
  }
  return out;
}

/**
 * Territories the map shows: those the player holds and those they can attack
 * right now. Everything else stays hidden until it borders the player's land;
 * a hero's castle stays hidden until all four of their captains have fallen,
 * and the Crown until the five castles have. Worked out from the progress
 * alone, so saves need nothing new.
 */
export function visibleTerritories(save: CampaignSave): string[] {
  const open = new Set(attackable(save));
  return TERRITORIES.filter((t) => isConquered(save, t.id) || open.has(t.id)).map((t) => t.id);
}

/** Territories that came into view with the conquest of `territoryId` (what `visibleTerritories` adds compared to before it). */
export function revealedBy(save: CampaignSave, territoryId: string): string[] {
  if (!isConquered(save, territoryId)) return [];
  const before = new Set(visibleTerritories({ ...save, conquered: save.conquered.filter((id) => id !== territoryId), finished: false }));
  return visibleTerritories(save).filter((id) => !before.has(id));
}

/** A kingdom's castle can be challenged only once its four territories are conquered. */
export function castleOpen(save: CampaignSave, kingdom: KingdomId): boolean {
  return TERRITORIES.filter((t) => t.kingdom === kingdom && t.kind === 'territory').every((t) => isConquered(save, t.id));
}

/** Territories conquered in a kingdom (0 to 5). */
export function kingdomProgress(save: CampaignSave, kingdom: KingdomId): number {
  return TERRITORIES.filter((t) => t.kingdom === kingdom && t.kind !== 'home' && isConquered(save, t.id)).length;
}

// ---------------------------------------------------------------------------
// Decks
// ---------------------------------------------------------------------------

export function copiesOf(cardId: CardId): number {
  return DEFAULT_RULES.deckCopies[getCard(cardId).rarity];
}

/** How many copies of each card the player brings: the rarity's copies minus those held by territories. */
export function collection(save: CampaignSave): Map<CardId, number> {
  const out = new Map<CardId, number>();
  for (const cardId of save.unlocked) out.set(cardId, copiesOf(cardId));
  for (const cards of Object.values(save.held)) {
    for (const cardId of cards) out.set(cardId, Math.max(0, (out.get(cardId) ?? 0) - 1));
  }
  return out;
}

function expand(counts: Map<CardId, number>): CardId[] {
  const deck: CardId[] = [];
  // Catalog order keeps the list stable.
  for (const card of CARDS) for (let i = 0; i < (counts.get(card.id) ?? 0); i++) deck.push(card.id);
  return deck;
}

/** How many cards the player has, copies included. */
export function cardsOwned(save: CampaignSave): number {
  return [...collection(save).values()].reduce((a, b) => a + b, 0);
}

/** The cards this campaign began with. */
export function startingCards(save: CampaignSave): readonly CardId[] {
  return save.fewCards ? FIRST_CARDS : STARTING_CARDS;
}

/**
 * The deck the game builds from the collection: its strongest cards, three
 * copies at most of each while there are enough. It leaves about a quarter of
 * a small collection out, so there is always something to choose; below the
 * minimum it is every card the player has.
 */
export function defaultDeck(save: CampaignSave): CardId[] {
  const size = Math.max(MIN_DECK, Math.min(DEFAULT_DECK_SIZE, Math.ceil(cardsOwned(save) * 0.75)));
  return completeDeck(collection(save), [], { size });
}

/** The deck the player takes into battle: the one they built, made to fit what they still have, or the default one. */
export function playerDeck(save: CampaignSave): CardId[] {
  return save.deck ? fitDeck(collection(save), save.deck) : defaultDeck(save);
}

/** Why `deck` cannot be the player's deck: the rules it breaks and the copies they do not have. Empty when it can. */
export function deckIssues(save: CampaignSave, deck: readonly CardId[]): { problems: ReturnType<typeof deckProblems>; missing: CardId[] } {
  const owned = collection(save);
  const counts = new Map<CardId, number>();
  for (const id of deck) counts.set(id, (counts.get(id) ?? 0) + 1);
  const missing = [...counts].filter(([id, n]) => n > (owned.get(id) ?? 0)).map(([id]) => id);
  return { problems: deckProblems(deck), missing };
}

/** Saves the deck the player built. Throws when it is not a legal deck made of their own cards. */
export function setDeck(save: CampaignSave, deck: readonly CardId[]): CampaignSave {
  const { problems, missing } = deckIssues(save, deck);
  if (problems.length || missing.length) throw new Error('Not a legal deck of the player\'s own cards');
  return { ...save, deck: expand(new Map([...new Set(deck)].map((id) => [id, deck.filter((c) => c === id).length]))) };
}

/** Whether the player can build their deck yet: once they have won cards and own enough for a legal deck. */
export function deckBuilderOpen(save: CampaignSave): boolean {
  const start = startingCards(save);
  return save.unlocked.some((id) => !start.includes(id)) && cardsOwned(save) >= MIN_DECK;
}

/** The cards winning `territoryId` now would unlock: the next early cards, then the territory's own. */
export function rewardsFor(save: CampaignSave, territoryId: string): CardId[] {
  const missing = (id: CardId): boolean => !save.unlocked.includes(id);
  return [...EARLY_CARDS.filter(missing).slice(0, EARLY_PER_VICTORY), ...getTerritory(territoryId).rewards.filter(missing)];
}

/** Rewards of a kingdom's territories up to `territory` (A and B: theirs; C and D: also A and B's; the castle: all). */
function kingdomCardsFor(territory: Territory): CardId[] {
  if (!territory.kingdom) return [];
  const all = TERRITORIES.filter((t) => t.kingdom === territory.kingdom);
  const letter = territory.id.slice(-1);
  const pick =
    territory.kind === 'castle'
      ? all
      : letter === 'a' || letter === 'b'
        ? all.filter((t) => t.id === territory.id || t.id.endsWith('-a') || t.id.endsWith('-b'))
        : all.filter((t) => t.kind === 'territory');
  return pick.flatMap((t) => t.rewards);
}

/** Size of the decks the two heroes of the final battle build. */
export const FINAL_DECK_SIZE = 60;

/** How much of a defender's deck is its own kingdom's cards, at most. */
export const RIVAL_OWN_SHARE = 1 / 3;

/** Victories during which a campaign that began with few cards meets softer captains (the first kingdom's four). */
export const SOFT_BATTLES = 4;

/** The kingdom's share of a captain's deck in the soft start after the first battle, tuned with `pnpm sim`. */
const SOFT_OWN_SHARE = 1 / 12;

/** Whether the next battle is one of those. */
function softStart(save: CampaignSave): boolean {
  return !!save.fewCards && save.conquered.length - 1 < SOFT_BATTLES;
}

/** The share for the next battle: none in the first one (the captain plays the player's own cards) and a small one in the rest of the soft start. */
function rivalOwnShare(save: CampaignSave): number {
  if (!softStart(save)) return RIVAL_OWN_SHARE;
  return save.conquered.length === 1 ? 0 : SOFT_OWN_SHARE;
}

/** Of the cards a defender drops from the player's deck to fit its own, the share that is the weakest ones. Tuned with `pnpm sim`. */
export const RIVAL_CULL = 0.5;

/** Deals `total` copies among `cards` one at a time, in order, never more of a card than `limit` allows. */
function dealEvenly(cards: readonly CardId[], limit: (id: CardId) => number, total: number): Map<CardId, number> {
  const out = new Map<CardId, number>();
  let left = total;
  for (let round = 1; left > 0; round++) {
    const open = cards.filter((id) => limit(id) >= round);
    if (!open.length) break;
    for (const id of open) {
      if (left === 0) break;
      out.set(id, round);
      left -= 1;
    }
  }
  return out;
}

/**
 * The defender's deck, built by the same rules as the player's and of the
 * same size. A third of it, at most, is the cards of its own kingdom up to
 * this point (commons and rares may go one copy over the usual, so the
 * kingdom's style shows from the first battle); the rest is the player's own
 * deck, thinned evenly to make room. The rival is never behind and never
 * ahead. A campaign that began with few cards meets less of the kingdom at first
 * (`rivalOwnShare`). In the final battle the two heroes pick the best of every card.
 */
export function rivalDeck(save: CampaignSave, territoryId: string): CardId[] {
  const territory = getTerritory(territoryId);
  if (territory.kind === 'final') {
    return completeDeck(new Map(CARDS.map((c) => [c.id, copiesOf(c.id)])), [], { size: FINAL_DECK_SIZE });
  }
  const mine = playerDeck(save);
  // The kingdom's strongest cards first, so they are the ones that make it into the third.
  const kingdom = [...new Set(kingdomCardsFor(territory))].sort((x, y) => cardPower(y) - cardPower(x));
  const most = (id: CardId): number => {
    const rarity = getCard(id).rarity;
    return copiesOf(id) + (rarity === 'comun' || rarity === 'rara' ? 1 : 0);
  };
  const own = dealEvenly(kingdom, most, Math.floor(mine.length * rivalOwnShare(save)));
  const ownTotal = [...own.values()].reduce((a, b) => a + b, 0);
  // The player's deck without the kingdom's cards (they are counted above) makes room for them: part of
  // what goes is its weakest cards, as a player would do, and the rest goes one copy per card at a time.
  const rest = mine.filter((id) => !own.has(id)).sort((a, b) => cardPower(a) - cardPower(b));
  const room = Math.max(0, mine.length - ownTotal);
  const weakest = Math.min(rest.length, Math.round(Math.max(0, rest.length - room) * RIVAL_CULL));
  const counts = new Map<CardId, number>();
  for (const id of rest.slice(weakest)) counts.set(id, (counts.get(id) ?? 0) + 1);
  const order = CARDS.map((c) => c.id).filter((id) => counts.has(id));
  const kept = dealEvenly(order, (id) => counts.get(id)!, room);
  const all = new Map([...kept, ...own]);
  // A small deck can run out of other cards: the player's own copies of the kingdom's cards fill it up.
  let short = mine.length - [...all.values()].reduce((a, b) => a + b, 0);
  for (const id of new Set(mine.filter((c) => own.has(c)))) {
    const add = Math.min(short, mine.filter((c) => c === id).length - own.get(id)!);
    if (add <= 0) continue;
    all.set(id, all.get(id)! + add);
    short -= add;
  }
  return expand(all);
}

// ---------------------------------------------------------------------------
// Difficulty
// ---------------------------------------------------------------------------

const DIFFICULTY_OFFSET: Record<CampaignDifficulty, number> = { historia: -0.5, normal: 0, dificil: 0.4 };

/**
 * How well the defender plays, on the AI's scale (0 = Easy, 1 = Normal,
 * 2 = Hard). It rises with every hero beaten, not with where the territory
 * is, so the second hero is always harder than the first whatever the path.
 */
export function rivalTier(save: CampaignSave, territoryId: string): number {
  const territory = getTerritory(territoryId);
  const stage = heroesDefeated(save);
  // A castle is a step up, except the first: its hero has an ultimate the player does not have yet.
  const castle = territory.kind === 'castle' ? (stage === 0 ? -0.15 : 0.15) : 0;
  // The final battle is two against one, which is hard enough on its own.
  let tier = territory.kind === 'final' ? 0.9 : (softStart(save) ? 0 : 0.15) + 0.3 * stage + castle;
  tier += DIFFICULTY_OFFSET[save.difficulty];
  return Math.min(2, Math.max(0, Math.round(tier * 100) / 100));
}

// ---------------------------------------------------------------------------
// Battles
// ---------------------------------------------------------------------------

export interface BattleSetup {
  territory: string;
  /** Seat 0 is the player; the rest are AIs. */
  heroes: HeroId[];
  seats: SeatOptions[];
  rules: Partial<Rules>;
  firstEvent?: BattleEventId;
  /** The defenders' level (see `rivalTier`). */
  tier: number;
  /** Territory battles: the defender is a captain (no passive, no ultimate). */
  captain: boolean;
}

/**
 * `divine`: the Divine cards the player owns (kept outside the campaign, since
 * they outlast it); they join the player's deck like in any other game.
 */
export function battleSetup(save: CampaignSave, territoryId: string, hero: HeroId, divine: readonly CardId[] = []): BattleSetup {
  const territory = getTerritory(territoryId);
  if (!save.allies.includes(hero)) throw new Error(`"${hero}" has not joined the campaign yet`);
  const terrain = territory.terrain ? getTerrain(territory.terrain) : null;
  const player: SeatOptions = {
    deck: playerDeck(save),
    ...(divine.length ? { exclusiveCards: divine.slice() } : {}),
    ...(ultimateAwake(save) ? {} : { ultimateLocked: true }),
  };
  const base = {
    territory: territoryId,
    rules: { ...terrain?.rules },
    ...(terrain?.firstEvent ? { firstEvent: terrain.firstEvent } : {}),
    tier: rivalTier(save, territoryId),
  };
  if (territory.kind === 'final') {
    const deck = rivalDeck(save, territoryId);
    return { ...base, heroes: [hero, ...FINAL_RIVALS], seats: [player, { deck }, { deck }], captain: false };
  }
  if (!territory.kingdom || territory.kind === 'home') throw new Error(`"${territoryId}" cannot be attacked`);
  const defender = getKingdom(territory.kingdom).hero;
  const deck = rivalDeck(save, territoryId);
  const captain = territory.kind === 'territory';
  return {
    ...base,
    heroes: [hero, defender],
    seats: [player, { deck, ...(captain ? { noPassive: true, ultimateLocked: true } : {}) }],
    captain,
  };
}

/** Marks a battle as started, so its result is applied exactly once. */
export function startBattle(save: CampaignSave, territoryId: string, hero: HeroId, id: string): CampaignSave {
  if (!attackable(save).includes(territoryId)) throw new Error(`"${territoryId}" cannot be attacked now`);
  return { ...save, hero, pending: { id, territory: territoryId, hero } };
}

export interface BattleOutcome {
  won: boolean;
  territory: string;
  /** Cards unlocked by the victory. */
  rewards: CardId[];
  /** Copies won back from this territory. */
  recovered: CardId[];
  /** The hero who joins after their castle falls. */
  ally: HeroId | null;
  /** True when this victory woke the ultimate up (the first hero beaten). */
  awakened: boolean;
  /** The copy the territory took after a defeat. */
  lost: CardId | null;
  /** The Crown fell: the campaign is over. */
  finished: boolean;
  /** The Divine card of the hero who took the Crown (the player keeps it whether or not they had it). */
  divine: CardId | null;
}

/**
 * Applies the result of the pending battle. Returns null when `battleId` is
 * not the pending battle (already applied, or a stale game).
 *
 * Losing costs one copy of a random card, which that territory keeps until
 * the player conquers it; nothing is taken once the deck is down to `MIN_DECK`.
 */
export function settleBattle(
  save: CampaignSave,
  battleId: string,
  won: boolean,
  random: () => number = Math.random,
): { save: CampaignSave; outcome: BattleOutcome } | null {
  const pending = save.pending;
  if (!pending || pending.id !== battleId) return null;
  const territory = getTerritory(pending.territory);
  const next: CampaignSave = { ...save, pending: null, held: { ...save.held } };
  const outcome: BattleOutcome = { won, territory: territory.id, rewards: [], recovered: [], ally: null, awakened: false, lost: null, finished: false, divine: null };

  if (won) {
    const wasAwake = ultimateAwake(save);
    next.wins = save.wins + 1;
    next.conquered = [...save.conquered, territory.id];
    const rewards = rewardsFor(save, territory.id);
    next.unlocked = [...save.unlocked, ...rewards];
    outcome.rewards = rewards;
    outcome.recovered = next.held[territory.id] ?? [];
    delete next.held[territory.id];
    if (territory.kind === 'castle' && territory.kingdom) {
      const hero = getKingdom(territory.kingdom).hero;
      if (!next.allies.includes(hero)) {
        next.allies = [...next.allies, hero];
        outcome.ally = hero;
      }
    }
    outcome.awakened = !wasAwake && ultimateAwake(next);
    if (territory.kind === 'final') {
      next.finished = true;
      outcome.finished = true;
      outcome.divine = DIVINE_CARDS[pending.hero];
    }
    return { save: next, outcome };
  }

  next.losses = save.losses + 1;
  const owned = collection(save);
  const deck = expand(owned);
  if (deck.length > MIN_DECK && territory.kind !== 'final') {
    const lost = deck[Math.floor(random() * deck.length)]!;
    next.held[territory.id] = [...(next.held[territory.id] ?? []), lost];
    outcome.lost = lost;
  }
  return { save: next, outcome };
}

/** Records that a scene or dialogue was shown. */
export function markSeen(save: CampaignSave, key: string): CampaignSave {
  return save.seen.includes(key) ? save : { ...save, seen: [...save.seen, key] };
}
