import { describe, expect, it } from 'vitest';
import { CARDS, DECK_RULES, applyAction, createGame, isLegalDeck } from '@cardcraft-castles/engine';
import { chooseAction, profileForTier } from '@cardcraft-castles/ai';
import {
  BORDERS,
  DIVINE_CARDS,
  FINAL_RIVALS,
  RIVAL_KINGDOMS,
  EARLY_CARDS,
  EARLY_PER_VICTORY,
  FIRST_CARDS,
  SOFT_BATTLES,
  STARTING_CARDS,
  cardsOwned,
  rewardsFor,
  startingCards,
  TERRITORIES,
  attackable,
  battleSetup,
  heroesDefeated,
  MIN_DECK,
  neighboursOf,
  newCampaign,
  parseCampaign,
  RENAMED,
  isFutureCampaign,
  CAMPAIGN_VERSION,
  playerDeck,
  collection,
  defaultDeck,
  deckBuilderOpen,
  deckIssues,
  setDeck,
  rivalDeck,
  rivalTier,
  settleBattle,
  startBattle,
  ultimateAwake,
  revealedBy,
  visibleTerritories,
  type CampaignDifficulty,
  type CampaignSave,
} from '../src/index';

/** How many cards the player has, copies included. */
const owned = (save: CampaignSave): number => [...collection(save).values()].reduce((a, b) => a + b, 0);

/** A campaign as they began before `FIRST_CARDS`: every basic card from the start. They must play on unchanged. */
function oldCampaign(difficulty?: CampaignDifficulty): CampaignSave {
  const { fewCards: _few, ...save } = newCampaign(difficulty);
  return { ...save, unlocked: STARTING_CARDS.slice() };
}

/** Win `territory` straight away. */
function win(save: CampaignSave, territory: string, hero = save.hero): CampaignSave {
  const started = startBattle(save, territory, hero, `b-${territory}-${save.wins + save.losses}`);
  return settleBattle(started, started.pending!.id, true)!.save;
}

describe('map', () => {
  it('hands out every card exactly once: the starting deck, the rewards and the Crown’s Divine cards', () => {
    const rewards = TERRITORIES.flatMap((t) => t.rewards);
    const all = [...STARTING_CARDS, ...rewards, ...Object.values(DIVINE_CARDS)].sort();
    expect(all).toEqual(CARDS.map((c) => c.id).sort());
  });

  it('borders are between real territories and every territory is reachable', () => {
    const ids = new Set(TERRITORIES.map((t) => t.id));
    for (const [a, b] of BORDERS) expect(ids.has(a) && ids.has(b)).toBe(true);
    const seen = new Set(['valdepiedra']);
    const queue = ['valdepiedra'];
    while (queue.length) for (const n of neighboursOf(queue.shift()!)) if (!seen.has(n)) (seen.add(n), queue.push(n));
    // The Crown has no borders: it opens when the five castles fall.
    expect([...ids].filter((id) => !seen.has(id))).toEqual(['corona']);
  });

  it('each castle sits behind at least two territories of its kingdom', () => {
    for (const k of RIVAL_KINGDOMS) {
      for (const n of neighboursOf(`${k}-castillo`)) {
        expect(n.startsWith(`${k}-`)).toBe(true);
        expect(neighboursOf(n).some((m) => !m.startsWith(`${k}-`))).toBe(false);
      }
    }
  });
});

describe('progress', () => {
  it('a campaign from before keeps its 18 starting cards, no ultimate, and two borders to attack', () => {
    const save = oldCampaign();
    expect(save.allies).toEqual(['arquitecta']);
    expect(owned(save)).toBe(72);
    // The deck the game builds: three copies of each of the 18 cards.
    expect(playerDeck(save).length).toBe(54);
    expect(new Set(playerDeck(save)).size).toBe(18);
    expect(ultimateAwake(save)).toBe(false);
    expect(attackable(save).sort()).toEqual(['alambiques-a', 'bastion-a']);
  });

  it('conquering opens the neighbours, the castle gives its hero and wakes the ultimate', () => {
    let save = newCampaign();
    save = win(save, 'bastion-a');
    expect(save.unlocked).toContain('puntales');
    expect(attackable(save)).toContain('bastion-c');
    expect(attackable(save)).not.toContain('bastion-castillo');
    save = win(win(save, 'bastion-c'), 'bastion-b');
    // The hero is always the last battle of their kingdom.
    expect(attackable(save)).not.toContain('bastion-castillo');
    save = win(save, 'bastion-d');
    expect(attackable(save)).toContain('bastion-castillo');
    const started = startBattle(save, 'bastion-castillo', 'arquitecta', 'x');
    const { save: after, outcome } = settleBattle(started, 'x', true)!;
    expect(outcome.ally).toBe('guardian');
    expect(outcome.awakened).toBe(true);
    expect(after.allies).toContain('guardian');
    expect(heroesDefeated(after)).toBe(1);
    // The result counts once.
    expect(settleBattle(after, 'x', true)).toBeNull();
  });

  it('the map shows only the player’s land and what they can attack; the hero shows up last', () => {
    let save = newCampaign();
    expect(visibleTerritories(save).sort()).toEqual(['alambiques-a', 'bastion-a', 'valdepiedra']);
    save = win(save, 'bastion-a');
    expect(visibleTerritories(save)).toContain('bastion-c');
    expect(revealedBy(save, 'bastion-a')).toContain('bastion-c');
    save = win(win(save, 'bastion-c'), 'bastion-b');
    // Three captains down: the castle next to them is still out of sight.
    expect(visibleTerritories(save)).not.toContain('bastion-castillo');
    save = win(save, 'bastion-d');
    expect(visibleTerritories(save)).toContain('bastion-castillo');
    expect(revealedBy(save, 'bastion-d')).toContain('bastion-castillo');
    expect(visibleTerritories(save)).not.toContain('corona');
    // Every visible territory is held or can be attacked, and nothing else.
    const shown = new Set(visibleTerritories(save));
    for (const t of TERRITORIES) expect(shown.has(t.id)).toBe(save.conquered.includes(t.id) || attackable(save).includes(t.id));
  });

  it('a defeat leaves a copy with the territory until it is conquered', () => {
    let save = startBattle(oldCampaign(), 'bastion-a', 'arquitecta', 'l1');
    const lost = settleBattle(save, 'l1', false, () => 0)!;
    expect(lost.outcome.lost).toBe(CARDS.find((c) => STARTING_CARDS.includes(c.id))!.id);
    expect(owned(lost.save)).toBe(71);
    save = startBattle(lost.save, 'bastion-a', 'arquitecta', 'w1');
    const won = settleBattle(save, 'w1', true)!;
    expect(won.outcome.recovered).toEqual([lost.outcome.lost]);
    expect(owned(won.save)).toBe(72 + 4 + 4);
  });

  it('never takes the deck below the minimum', () => {
    let save = oldCampaign();
    for (let i = 0; i < 40; i++) {
      save = startBattle(save, 'bastion-a', 'arquitecta', `l${i}`);
      save = settleBattle(save, `l${i}`, false)!.save;
    }
    expect(owned(save)).toBe(MIN_DECK);
    expect(MIN_DECK).toBe(DECK_RULES.minCards);
    expect(isLegalDeck(playerDeck(save))).toBe(true);
  });

  it('the Crown opens after the five castles and ends the campaign', () => {
    let save = newCampaign();
    const order = ['bastion', 'alambiques', 'ceniza', 'escarcha', 'carmesi'].flatMap((k) => ['a', 'c', 'b', 'd', 'castillo'].map((x) => `${k}-${x}`));
    for (const t of order) {
      expect(attackable(save)).not.toContain('corona');
      save = win(save, t);
    }
    expect(save.allies.length).toBe(6);
    expect(attackable(save)).toContain('corona');
    const setup = battleSetup(save, 'corona', 'mariscal');
    expect(setup.heroes).toEqual(['mariscal', ...FINAL_RIVALS]);
    const started = startBattle(save, 'corona', 'mariscal', 'f');
    const settled = settleBattle(started, 'f', true)!;
    expect(settled.save.finished).toBe(true);
    // Taking the Crown wins the Divine card of the hero who took it.
    expect(settled.outcome.divine).toBe('carga-de-la-corona');
    expect(settleBattle(startBattle(save, 'corona', 'mariscal', 'g'), 'g', false)!.outcome.divine).toBeNull();
  });

  it('every hero has a Divine card, and owned ones join the player’s seat only', () => {
    for (const hero of Object.keys(DIVINE_CARDS)) expect(CARDS.find((c) => c.id === DIVINE_CARDS[hero as keyof typeof DIVINE_CARDS])?.rarity, hero).toBe('divina');
    expect(new Set(Object.values(DIVINE_CARDS)).size).toBe(6);
    const save = newCampaign();
    const setup = battleSetup(save, 'bastion-a', 'arquitecta', ['la-gran-mecha']);
    expect(setup.seats[0]!.exclusiveCards).toEqual(['la-gran-mecha']);
    expect(setup.seats[1]!.exclusiveCards).toBeUndefined();
    expect(battleSetup(save, 'bastion-a', 'arquitecta').seats[0]!.exclusiveCards).toBeUndefined();
  });

  it('reads back what it saved and drops nonsense', () => {
    const save = win(newCampaign('dificil'), 'alambiques-a');
    expect(parseCampaign(JSON.parse(JSON.stringify(save)))).toEqual(save);
    expect(parseCampaign({ v: 2 })).toBeNull();
    expect(parseCampaign(null)).toBeNull();
  });

  it('keeps old saves through updates: lenient fields, unknown ids set aside and brought back', () => {
    const save = win(newCampaign('dificil'), 'alambiques-a');
    // A save written before `seen` existed, with no version, and a difficulty this build does not know.
    const { seen: _seen, v: _v, ...bare } = save;
    const loose = parseCampaign({ ...bare, difficulty: 'pesadilla' })!;
    expect(loose.conquered).toEqual(save.conquered);
    expect(loose.difficulty).toBe('normal');
    expect(loose.seen).toEqual([]);
    // A territory, card and hero this build does not have: kept aside, not dropped.
    const odd = { ...save, conquered: [...save.conquered, 'isla-perdida'], unlocked: [...save.unlocked, 'carta-retirada'], allies: [...save.allies, 'bardo'], held: { 'isla-perdida': ['carta-retirada'] } };
    const parsed = parseCampaign(JSON.parse(JSON.stringify(odd)))!;
    expect(parsed.conquered).toEqual(save.conquered);
    expect(parsed.unlocked).toEqual(save.unlocked);
    expect(parsed.retired).toEqual({ conquered: ['isla-perdida'], unlocked: ['carta-retirada'], allies: ['bardo'], held: { 'isla-perdida': ['carta-retirada'] } });
    // ...and it survives being saved and played on.
    const again = parseCampaign(JSON.parse(JSON.stringify(win(parsed, 'alambiques-c'))))!;
    expect(again.retired).toEqual(parsed.retired);
    // Once a rename points the old id at a real one, the progress comes back.
    RENAMED.territories['isla-perdida'] = 'bastion-a';
    try {
      const back = parseCampaign(JSON.parse(JSON.stringify(again)))!;
      expect(back.conquered).toContain('bastion-a');
      expect(back.retired?.conquered).toEqual([]);
      expect(back.held['bastion-a']).toBeUndefined();
      expect(back.retired?.held).toEqual({ 'bastion-a': ['carta-retirada'] });
    } finally {
      delete RENAMED.territories['isla-perdida'];
    }
    expect(isFutureCampaign({ ...save, v: CAMPAIGN_VERSION + 1 })).toBe(true);
    expect(isFutureCampaign(save)).toBe(false);
  });
});

describe('a new campaign', () => {
  const KINGDOM = (k: string): string[] => ['a', 'c', 'b', 'd', 'castillo'].map((x) => `${k}-${x}`);

  it('starts with one card per school and a deck of all their copies', () => {
    const save = newCampaign();
    expect(save.unlocked).toEqual(FIRST_CARDS);
    expect(new Set(FIRST_CARDS.map((id) => CARDS.find((c) => c.id === id)!.school)).size).toBe(3);
    expect(playerDeck(save)).toHaveLength(12);
    expect(deckBuilderOpen(save)).toBe(false);
    expect([...FIRST_CARDS, ...EARLY_CARDS].sort()).toEqual([...STARTING_CARDS].sort());
  });

  it('the first victories add the other basic cards to the territory’s reward, whatever the path', () => {
    for (const path of [
      [...KINGDOM('bastion'), ...KINGDOM('ceniza')],
      ['alambiques-a', 'bastion-a', 'alambiques-c', 'bastion-c', 'alambiques-b', 'bastion-b', 'alambiques-d', 'bastion-d', 'escarcha-a'],
    ]) {
      let save = newCampaign();
      path.forEach((id, i) => {
        const promised = rewardsFor(save, id);
        const settled = settleBattle(startBattle(save, id, 'arquitecta', id), id, true)!;
        expect(settled.outcome.rewards).toEqual(promised);
        const early = promised.filter((c) => EARLY_CARDS.includes(c));
        expect(early).toEqual(EARLY_CARDS.slice(i * EARLY_PER_VICTORY, (i + 1) * EARLY_PER_VICTORY));
        save = settled.save;
        // From the second victory on: a legal deck, the builder open and cards left out to choose from.
        expect(deckBuilderOpen(save)).toBe(i >= 1);
        if (i >= 1) {
          expect(isLegalDeck(playerDeck(save))).toBe(true);
          expect(playerDeck(save).length).toBeLessThan(cardsOwned(save));
        } else expect(playerDeck(save)).toHaveLength(cardsOwned(save));
      });
      expect(STARTING_CARDS.every((id) => save.unlocked.includes(id))).toBe(true);
    }
  });

  it('a defeat takes nothing until there are more cards than a deck needs', () => {
    let save = newCampaign();
    const lose = (id: string) => settleBattle(startBattle(save, id, 'arquitecta', 'l'), 'l', false, () => 0)!;
    expect(lose('bastion-a').outcome.lost).toBeNull();
    save = win(save, 'bastion-a');
    expect(lose('bastion-c').outcome.lost).toBeNull();
    save = win(save, 'bastion-c');
    expect(lose('bastion-b').outcome.lost).not.toBeNull();
  });

  it('meets softer captains in its first battles only, with decks of its own size', () => {
    let save = newCampaign();
    KINGDOM('bastion').forEach((id, i) => {
      const kingdom = TERRITORIES.filter((t) => t.kingdom === 'bastion').flatMap((t) => t.rewards);
      const mine = playerDeck(save);
      const deck = rivalDeck(save, id);
      expect(deck).toHaveLength(mine.length);
      const own = deck.filter((c) => kingdom.includes(c)).length;
      if (i === 0) expect(deck).toEqual(mine);
      else expect(own).toBeGreaterThan(0);
      if (i < SOFT_BATTLES) expect(rivalTier(save, id)).toBe(0);
      save = win(save, id);
    });
    expect(rivalTier(save, 'alambiques-a')).toBe(rivalTier(KINGDOM('bastion').reduce((acc, id) => win(acc, id), oldCampaign()), 'alambiques-a'));
  });

  it('knows which cards each campaign began with, also after saving', () => {
    const read = (save: CampaignSave): CampaignSave => parseCampaign(JSON.parse(JSON.stringify(save)))!;
    expect(startingCards(read(newCampaign()))).toEqual(FIRST_CARDS);
    expect(startingCards(read(oldCampaign()))).toEqual(STARTING_CARDS);
    // A campaign from before gets the territory's reward and nothing else.
    expect(rewardsFor(read(oldCampaign()), 'bastion-a')).toEqual(TERRITORIES.find((t) => t.id === 'bastion-a')!.rewards);
  });
});

describe('the player’s deck', () => {
  it('can be built once the first reward cards are won', () => {
    const save = oldCampaign();
    expect(deckBuilderOpen(save)).toBe(false);
    expect(deckBuilderOpen(win(save, 'bastion-a'))).toBe(true);
  });

  it('keeps the deck the player built and takes it into battle', () => {
    const save = win(oldCampaign(), 'bastion-a');
    const built = [...defaultDeck(oldCampaign()).slice(0, 38), 'puntales', 'puntales', 'reparaciones-de-urgencia'] as const;
    const next = setDeck(save, built);
    expect(playerDeck(next).slice().sort()).toEqual([...built].sort());
    expect(battleSetup(next, 'bastion-c', 'arquitecta').seats[0]!.deck).toEqual(playerDeck(next));
    expect(parseCampaign(JSON.parse(JSON.stringify(next)))!.deck).toEqual(next.deck);
  });

  it('refuses decks that break the rules or use cards the player does not have', () => {
    const save = oldCampaign();
    const deck = defaultDeck(save);
    expect(() => setDeck(save, deck.slice(0, 39))).toThrow();
    expect(deckIssues(save, deck.slice(0, 39)).problems[0]!.code).toBe('tooFewCards');
    expect(() => setDeck(save, [...deck.slice(1), 'ciudadela-eterna'])).toThrow();
    expect(deckIssues(save, [...deck.slice(1), 'ciudadela-eterna']).missing).toEqual(['ciudadela-eterna']);
    // Five copies are legal, but the player starts with four of each.
    const five = [...deck.filter((c) => c !== 'escaramuza'), ...Array.from({ length: 5 }, () => 'escaramuza' as const)];
    expect(deckIssues(save, five)).toEqual({ problems: [], missing: ['escaramuza'] });
  });

  it('a built deck that lost a copy in a defeat is filled back up to a legal deck', () => {
    let save = oldCampaign();
    save = setDeck(save, defaultDeck(save).slice(0, 40));
    const first = playerDeck(save)[0]!;
    // Lose every copy of the first card of the deck.
    for (let i = 0; i < 4; i++) save = { ...save, held: { ...save.held, [`x${i}`]: [first] } };
    const deck = playerDeck(save);
    expect(deck).not.toContain(first);
    expect(deck.length).toBe(40);
    expect(isLegalDeck(deck)).toBe(true);
  });

  it('an old save without a deck gets one built from its cards', () => {
    const old = JSON.parse(JSON.stringify(RIVAL_KINGDOMS.slice(0, 2).flatMap((k) => ['a', 'c', 'b', 'd', 'castillo'].map((x) => `${k}-${x}`)).reduce((acc, id) => win(acc, id), newCampaign())));
    delete old.deck;
    const save = parseCampaign(old)!;
    expect(save.deck).toBeUndefined();
    expect(playerDeck(save).length).toBe(54);
    expect(isLegalDeck(playerDeck(save))).toBe(true);
  });
});

describe('battles', () => {
  it('captains play without passive or ultimate and with their kingdom’s cards', () => {
    const save = oldCampaign();
    const setup = battleSetup(save, 'bastion-a', 'arquitecta');
    expect(setup.heroes).toEqual(['arquitecta', 'guardian']);
    expect(setup.seats[0]!.ultimateLocked).toBe(true);
    expect(setup.seats[1]).toMatchObject({ noPassive: true, ultimateLocked: true });
    expect(setup.seats[1]!.deck).toContain('puntales');
    expect(setup.rules.wallStart).toBe(25);
    const castle = battleSetup(['bastion-a', 'bastion-c', 'bastion-b', 'bastion-d'].reduce((acc, id) => win(acc, id), save), 'bastion-castillo', 'arquitecta');
    expect(castle.seats[1]!.noPassive).toBeUndefined();
    expect(castle.seats[1]!.deck).toContain('ciudadela-eterna');
    expect(isLegalDeck(rivalDeck(save, 'corona'))).toBe(true);
  });

  it('every defender brings a legal deck of the size of the player’s, a third of it from its kingdom at most', () => {
    let save = oldCampaign();
    const path = RIVAL_KINGDOMS.flatMap((k) => ['a', 'c', 'b', 'd', 'castillo'].map((x) => `${k}-${x}`));
    for (const id of path) {
      const mine = playerDeck(save);
      const deck = rivalDeck(save, id);
      expect(isLegalDeck(deck), id).toBe(true);
      expect(deck.length, id).toBe(mine.length);
      const kingdom = new Set(TERRITORIES.filter((t) => t.kingdom === id.split('-')[0]).flatMap((t) => t.rewards));
      const own = deck.filter((c) => kingdom.has(c) && !mine.includes(c)).length;
      expect(own, id).toBeGreaterThan(0);
      expect(own, id).toBeLessThanOrEqual(Math.floor(mine.length / 3));
      save = win(save, id);
    }
  });

  it('gets harder with every hero beaten and with the chosen difficulty', () => {
    const save = oldCampaign();
    // The first castle gets a softer AI on purpose: its deck already makes it the hardest fight so far.
    expect(rivalTier(save, 'bastion-castillo')).toBeLessThan(rivalTier(save, 'bastion-a'));
    const later = ['bastion-a', 'bastion-c', 'bastion-b', 'bastion-d', 'bastion-castillo'].reduce((acc, id) => win(acc, id), save);
    expect(rivalTier(later, 'alambiques-a')).toBeLessThan(rivalTier(later, 'alambiques-castillo'));
    expect(rivalTier(later, 'alambiques-a')).toBeGreaterThan(rivalTier(save, 'alambiques-a'));
    expect(rivalTier(oldCampaign('historia'), 'bastion-a')).toBeLessThan(rivalTier(save, 'bastion-a'));
    expect(rivalTier(oldCampaign('dificil'), 'bastion-a')).toBeGreaterThan(rivalTier(save, 'bastion-a'));
  });

  it('every battle of the campaign plays to the end with the real engine and AI', () => {
    let save = newCampaign();
    for (const t of ['bastion-a', 'alambiques-a', 'alambiques-c']) {
      const setup = battleSetup(save, t, 'arquitecta');
      let { state } = createGame({ seed: t, heroes: setup.heroes, seats: setup.seats, rules: setup.rules, ...(setup.firstEvent ? { firstEvent: setup.firstEvent } : {}) });
      let steps = 0;
      while (state.phase !== 'finished' && steps++ < 2000) {
        const result = applyAction(state, chooseAction(state, 'normal', { profile: profileForTier(setup.tier) }));
        if (!result.ok) throw new Error(result.error.message);
        state = result.state;
      }
      expect(state.phase).toBe('finished');
      save = win(save, t);
    }
  });
});

describe('dialogues', () => {
  it('every rival hero has four different lines for losing land and for beating the player', async () => {
    const { TERRITORY_WON, TERRITORY_WON_ALLY, DEFEAT } = await import('../src/dialogues');
    for (const hero of ['guardian', 'alquimista', 'saboteadora', 'hechicera', 'mariscal']) {
      for (const set of [TERRITORY_WON[hero]!, DEFEAT[hero]!]) {
        expect(set).toHaveLength(4);
        expect(new Set(set.map((l) => l.es)).size).toBe(4);
        expect(set.every((l) => l.es && l.en)).toBe(true);
      }
      expect(TERRITORY_WON_ALLY[hero]?.es).toBeTruthy();
    }
  });
});
