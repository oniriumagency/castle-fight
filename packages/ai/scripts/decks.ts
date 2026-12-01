/**
 * How much a hand-built deck can gain over the common deck, for a given
 * minimum size and limit of copies. It backs the deck-building rules.
 *
 *   tsx scripts/decks.ts score --games 4000 --seed 1 --out scores.json
 *       Random 40-card decks against each other; what one more copy of each
 *       card is worth to each hero (percentage points of win rate).
 *
 *   tsx scripts/decks.ts power --scores a.json,b.json
 *       Writes those scores, averaged over the heroes, to the engine (`CARD_POWER`).
 *
 *   tsx scripts/decks.ts eval --scores scores.json --hero mariscal --size 30 --caps 4,3,2,1 [--climb 40] [--games 1200]
 *       The best deck those scores suggest under the limits (optionally improved
 *       by trial and error), measured against the common deck and against itself.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { CARDS, HEROES, buildDeckList, DEFAULT_RULES, getCard, playGame } from '@cardcraft-castles/engine';
import type { CardId, HeroId, Rarity } from '@cardcraft-castles/engine';
import { aiPolicy } from '../src/index';
import type { Difficulty } from '../src/index';
import { arg } from './parallel';

const mode = process.argv[2];
const seed = arg('seed', '1');
const level = arg('level', 'normal') as Difficulty;
const policy = aiPolicy(level);
const heroes = HEROES.map((h) => h.id);
const cardIds = CARDS.map((c) => c.id);
const RARITIES: Rarity[] = ['comun', 'rara', 'epica', 'legendaria'];

/** A small seeded generator for the script's own choices (decks, mutations). */
function rngOf(text: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Scores = Record<HeroId, Record<CardId, number>>;
type Caps = Record<Rarity, number>;

function randomDeck(random: () => number, size: number, maxCopies: number | Caps): CardId[] {
  const counts = new Map<CardId, number>();
  const deck: CardId[] = [];
  while (deck.length < size) {
    const id = cardIds[Math.floor(random() * cardIds.length)]!;
    const n = counts.get(id) ?? 0;
    if (n >= (typeof maxCopies === 'number' ? maxCopies : maxCopies[getCard(id).rarity])) continue;
    counts.set(id, n + 1);
    deck.push(id);
  }
  return deck;
}

function score(): void {
  const games = Number(arg('games', '4000'));
  const size = Number(arg('size', '40'));
  const random = rngOf(`score:${seed}`);
  // Per hero and card: sums for the slope of "won" on "copies in the deck".
  const acc = Object.fromEntries(
    heroes.map((h) => [h, { n: 0, w: 0, c: cardIds.map(() => 0), cc: cardIds.map(() => 0), cw: cardIds.map(() => 0) }]),
  );
  for (let g = 0; g < games; g++) {
    const pair = [heroes[Math.floor(random() * heroes.length)]!, heroes[Math.floor(random() * heroes.length)]!];
    const decks = [randomDeck(random, size, 4), randomDeck(random, size, 4)];
    const result = playGame({ seed: `${seed}:score:${g}`, heroes: pair, policy, seats: [{ deck: decks[0]! }, { deck: decks[1]! }] });
    if (result.winner === null) continue;
    for (const seat of [0, 1] as const) {
      const a = acc[pair[seat]!]!;
      const won = result.winner === seat ? 1 : 0;
      a.n += 1;
      a.w += won;
      const counts = new Map<CardId, number>();
      for (const id of decks[seat]!) counts.set(id, (counts.get(id) ?? 0) + 1);
      cardIds.forEach((id, i) => {
        const c = counts.get(id) ?? 0;
        a.c[i]! += c;
        a.cc[i]! += c * c;
        a.cw[i]! += c * won;
      });
    }
  }
  writeFileSync(arg('out', 'scores.json'), JSON.stringify({ games, acc }));
}

/** Adds up `score` runs and turns them into points of win rate per copy. */
function loadScores(files: string[]): Scores {
  const total: Record<string, { n: number; w: number; c: number[]; cc: number[]; cw: number[] }> = {};
  for (const file of files) {
    const { acc } = JSON.parse(readFileSync(file, 'utf8'));
    for (const h of heroes) {
      const t = (total[h] ??= { n: 0, w: 0, c: cardIds.map(() => 0), cc: cardIds.map(() => 0), cw: cardIds.map(() => 0) });
      const a = acc[h];
      t.n += a.n;
      t.w += a.w;
      cardIds.forEach((_, i) => {
        t.c[i]! += a.c[i];
        t.cc[i]! += a.cc[i];
        t.cw[i]! += a.cw[i];
      });
    }
  }
  const out = {} as Scores;
  for (const h of heroes) {
    const t = total[h]!;
    out[h] = {};
    cardIds.forEach((id, i) => {
      const meanC = t.c[i]! / t.n;
      const cov = t.cw[i]! / t.n - meanC * (t.w / t.n);
      const variance = t.cc[i]! / t.n - meanC * meanC;
      out[h]![id] = (100 * cov) / variance;
    });
  }
  return out;
}

function greedyDeck(scores: Record<CardId, number>, size: number, caps: Caps): CardId[] {
  const ranked = cardIds.slice().sort((a, b) => scores[b]! - scores[a]!);
  const deck: CardId[] = [];
  for (const id of ranked) {
    for (let i = 0; i < caps[getCard(id).rarity] && deck.length < size; i++) deck.push(id);
  }
  return deck;
}

interface Measure {
  games: number;
  wins: number;
  turns: number;
}

/** `deck` with `hero` against `rivalDeck`, facing every hero in turn. */
function measure(
  hero: HeroId,
  deck: readonly CardId[],
  rivalDecks: readonly CardId[] | null | ((game: number) => readonly CardId[]),
  games: number,
  tag: string,
): Measure {
  const m: Measure = { games: 0, wins: 0, turns: 0 };
  for (let g = 0; g < games; g++) {
    const rival = heroes[g % heroes.length]!;
    const mine = g % 2;
    const rivalDeck = typeof rivalDecks === 'function' ? rivalDecks(g) : rivalDecks;
    const pair = mine === 0 ? [hero, rival] : [rival, hero];
    const seats = mine === 0 ? [{ deck }, rivalDeck ? { deck: rivalDeck } : {}] : [rivalDeck ? { deck: rivalDeck } : {}, { deck }];
    const result = playGame({ seed: `${seed}:${tag}:${g}`, heroes: pair, policy, seats });
    m.games += 1;
    m.turns += result.turns;
    if (result.winner === mine) m.wins += 1;
  }
  return m;
}

const pct = (m: Measure): number => Math.round((1000 * m.wins) / m.games) / 10;

function summary(deck: readonly CardId[]): string {
  const counts = new Map<CardId, number>();
  for (const id of deck) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].map(([id, n]) => `${n}x ${id}`).join(', ');
}

function evaluate(): void {
  const hero = arg('hero', 'mariscal') as HeroId;
  const size = Number(arg('size', '30'));
  const capList = arg('caps', '4,3,2,1').split(',').map(Number);
  const caps = Object.fromEntries(RARITIES.map((r, i) => [r, capList[i]!])) as Caps;
  const games = Number(arg('games', '1200'));
  const climb = Number(arg('climb', '0'));
  const scores = loadScores(arg('scores', 'scores.json').split(','))[hero]!;
  const random = rngOf(`eval:${seed}:${hero}:${size}:${capList}`);

  let deck = greedyDeck(scores, size, caps);
  // Trial and error: swap one copy for a copy of another card and keep the change when it wins more.
  if (climb > 0) {
    const trial = 400;
    let best = measure(hero, deck, null, trial, 'climb0');
    for (let step = 1; step <= climb; step++) {
      const next = deck.slice();
      next.splice(Math.floor(random() * next.length), 1);
      for (;;) {
        const id = cardIds[Math.floor(random() * cardIds.length)]!;
        if (next.filter((c) => c === id).length < caps[getCard(id).rarity]) {
          next.push(id);
          break;
        }
      }
      const tried = measure(hero, next, null, trial, `climb${step}`);
      // Both were measured with different deals, so ask for a clear margin before believing it.
      if (tried.wins > best.wins + trial * 0.02) {
        deck = next;
        best = tried;
      }
    }
  }

  const common = buildDeckList(DEFAULT_RULES);
  const base = measure(hero, common, null, games, 'final');
  const tuned = measure(hero, deck, null, games, 'final');
  const mirror = measure(hero, deck, deck, Math.round(games / 2), 'mirror');
  // Against someone who fills a legal deck without thinking: a different random deck every few games.
  const casual = Array.from({ length: 24 }, () => randomDeck(random, size, caps));
  const vsCasual = measure(hero, deck, (g) => casual[Math.floor(g / 2) % casual.length]!, Math.round(games / 2), 'casual');
  const casualBase = measure(hero, casual[0]!, (g) => casual[1 + (Math.floor(g / 2) % (casual.length - 1))]!, Math.round(games / 2), 'casualBase');
  const line = {
    hero,
    size,
    caps: capList.join('/'),
    climb,
    distinct: new Set(deck).size,
    baseline: pct(base),
    tuned: pct(tuned),
    lift: Math.round((pct(tuned) - pct(base)) * 10) / 10,
    turnsVsCommon: Math.round((10 * tuned.turns) / tuned.games) / 10,
    turnsMirror: Math.round((10 * mirror.turns) / mirror.games) / 10,
    vsCasual: pct(vsCasual),
    casualVsCasual: pct(casualBase),
    turnsCasual: Math.round((10 * casualBase.turns) / casualBase.games) / 10,
    deck: summary(deck),
  };
  console.log(JSON.stringify(line));
}

if (mode === 'score') score();
else if (mode === 'eval') evaluate();
else if (mode === 'show') {
  const scores = loadScores(arg('scores', 'scores.json').split(','));
  for (const h of heroes) {
    const ranked = cardIds.slice().sort((a, b) => scores[h]![b]! - scores[h]![a]!);
    console.log(`\n${h}`);
    console.log('  + ' + ranked.slice(0, 12).map((id) => `${id} ${scores[h]![id]!.toFixed(1)}`).join(', '));
    console.log('  - ' + ranked.slice(-8).map((id) => `${id} ${scores[h]![id]!.toFixed(1)}`).join(', '));
  }
} else if (mode === 'power') {
  // One number per card for the deck builder: the average over the heroes, in tenths of a point.
  const scores = loadScores(arg('scores', 'scores.json').split(','));
  const lines = cardIds.map((id) => {
    const mean = heroes.reduce((sum, h) => sum + scores[h]![id]!, 0) / heroes.length;
    return `  '${id}': ${Math.round(mean * 10)},`;
  });
  writeFileSync(
    arg('out', '../engine/src/data/cardPower.ts'),
    `import type { CardId } from '../types';\n\n/**\n * How much one more copy of each card helps a deck win, in tenths of a point of\n * win rate, averaged over the heroes. Measured, not designed: written by\n * \`pnpm --filter @cardcraft-castles/ai decks power\` from games between random\n * decks. The deck builder uses it to suggest cards; a card missing here counts as 0.\n */\nexport const CARD_POWER: Partial<Record<CardId, number>> = {\n${lines.join('\n')}\n};\n`,
  );
} else {
  console.error('Usage: decks.ts score|eval|show|power (see the top of the file)');
  process.exit(1);
}
