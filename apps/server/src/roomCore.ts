/**
 * The rules of one room, independent of Cloudflare: seats, the authoritative
 * game, the turn clock, reconnection windows, rematch and cleanup.
 *
 * The Durable Object (`room.ts`) feeds it socket events and alarms and then
 * does what it asks: save `record`, arm the alarm at `nextWake()`, tell the
 * lobby about `summary()` and delete everything once `closed` is set. Tests
 * drive it directly with fake sockets and a fake clock.
 */
import {
  HEROES,
  applyAction,
  createGame,
  getPlayerView,
  redactEvents,
  type Action,
  type EngineError,
  type GameEvent,
  type GameState,
  type HeroId,
  type CardId,
  type PlayerId,
} from '@cardcraft-castles/engine';
import {
  CLOSE_CODES,
  MAX_SPECTATORS,
  PROTOCOL_VERSION,
  RANKED_RULES,
  cleanNickname,
  parseDivineCards,
  parseRoomClientMessage,
  type ActionIntent,
  type Emote,
  type ForfeitCause,
  type GameEnding,
  type HeroChoice,
  type RankedSeatResult,
  type RoomErrorCode,
  type RoomInfo,
  type RoomServerMessage,
  type RoomStatus,
  type RoomSummary,
  type RoomTimings,
  type SeatInfo,
} from '@cardcraft-castles/protocol';
import { TokenBucket } from './limits';

/** Housekeeping limits that are not part of the protocol. */
export const ROOM_LIMITS = {
  /**
   * Open sockets per room: up to three players, a reconnecting tab or an
   * invite page or two, and the spectators.
   */
  maxSockets: 6 + MAX_SPECTATORS,
  /** Per socket: burst of messages, then this many per second. */
  messageBurst: 20,
  messagesPerSecond: 5,
  /** Bad or throttled messages a socket may send before it is closed. */
  maxStrikes: 10,
  emoteCooldownMs: 1500,
  /** A room nobody ever sat in is closed after this long. */
  emptyRoomMs: 2 * 60_000,
  /** A host may wait this long for an opponent. */
  waitingTtlMs: 30 * 60_000,
  /** After a game, the room stays this long for rematches and the result screen. */
  finishedTtlMs: 15 * 60_000,
} as const;

export interface SeatRecord {
  nickname: string;
  /** Public browser id from `join` (absent in records saved before it existed). */
  pid?: string | null;
  /** Hero for the next game. */
  choice: HeroChoice;
  /** Hero of the current or last game. */
  hero: HeroId | null;
  /** Secret that lets this player take the seat back. Only ever sent to them. */
  token: string;
  reconnectBy: number | null;
  left: boolean;
  rematch: boolean;
  /** Turn timeouts in a row. */
  timeouts: number;
  /** Divine cards the player brings (from `join`); absent when none. */
  divine?: CardId[];
  /** The deck the player built (from `join` or `rematch`); absent when they brought none. */
  deck?: CardId[];
}

/** Everything a room stores. One record, so each change is a single write. */
export interface RoomRecord {
  version: 1;
  id: string;
  name: string;
  host: string;
  private: boolean;
  createdAt: number;
  status: RoomStatus;
  /** One entry per seat: 2 for a duel, 3 for free-for-all. */
  seats: (SeatRecord | null)[];
  score: number[];
  games: number;
  game: GameState | null;
  /** The turn the clock is running for and when it runs out. */
  clock: { turn: number; deadline: number } | null;
  ending: GameEnding | null;
  endedAt: number | null;
  timings: RoomTimings;
  /** Twilight Fury; missing in rooms stored by older versions: on. */
  twilight?: boolean;
  /** Ranked rooms only (made by the ranked queue). */
  ranked?: RankedRecord;
}

export interface RankedRecord {
  matchId: string;
  rated: boolean;
  /** Per seat: the display name (`Nick#1234`) and the ticket that claims it. */
  names: string[];
  tickets: string[];
  /** The rating change, once the queue has scored the game. */
  result: (RankedSeatResult | null)[] | null;
  /** The queue has the result (or knows the game never started). */
  reported: boolean;
  /** Seats nobody took before the room gave up (sent to the queue as no-shows). */
  absent?: number[];
}

/** What the lobby needs: the public summary plus whether quick join may use it. */
export interface LobbyRoomUpdate {
  summary: RoomSummary;
  /** Waiting, one player seated and connected: anyone may join. */
  open: boolean;
}

/** The platform the core runs on: sockets, clock and randomness. */
export interface RoomHost<S> {
  now(): number;
  /** Open sockets of the room (never one that is closing). */
  sockets(): S[];
  seatOf(socket: S): PlayerId | null;
  setSeat(socket: S, seat: PlayerId | null): void;
  /** The socket watches the game without a seat (`watch`). */
  isWatching(socket: S): boolean;
  setWatching(socket: S, on: boolean): void;
  send(socket: S, message: RoomServerMessage): void;
  close(socket: S, code: number, reason: string): void;
  /** Unguessable secret for seat tokens. */
  randomToken(): string;
  /** Unpredictable game seed: it decides both decks. */
  randomSeed(): string;
  /** Uniform integer in [0, n). */
  randomIndex(n: number): number;
}

export interface NewRoom {
  id: string;
  name: string;
  host: string;
  private: boolean;
  timings: RoomTimings;
  /** Seats: 2 (default) or 3 for free-for-all. */
  size?: number;
  /** Twilight Fury (default on). */
  twilight?: boolean;
  /** Made by the ranked queue: seats are claimed with tickets. */
  ranked?: { matchId: string; rated: boolean; names: string[]; tickets: string[] };
}

export function newRoomRecord(room: NewRoom, now: number): RoomRecord {
  const { size = 2, ranked, ...rest } = room;
  return {
    version: 1,
    ...rest,
    ...(ranked ? { ranked: { ...ranked, result: null, reported: false } } : {}),
    createdAt: now,
    status: 'waiting',
    seats: Array.from({ length: size }, () => null),
    score: Array.from({ length: size }, () => 0),
    games: 0,
    game: null,
    clock: null,
    ending: null,
    endedAt: null,
  };
}

export class RoomCore<S> {
  /** True once the room has closed for good: the host deletes it. */
  closed = false;
  private dirty = false;
  private readonly buckets = new Map<S, TokenBucket>();
  private readonly strikes = new Map<S, number>();
  private readonly lastEmote = new Map<PlayerId, number>();

  constructor(
    readonly record: RoomRecord,
    private readonly host: RoomHost<S>,
  ) {}

  /** True if `record` changed since the last call: save it. */
  takeDirty(): boolean {
    const dirty = this.dirty;
    this.dirty = false;
    return dirty;
  }

  // -------------------------------------------------------------------------
  // Events from the host
  // -------------------------------------------------------------------------

  /** A socket connected. It gets the room info straight away (no hidden information in it). */
  connected(socket: S): void {
    if (this.record.status === 'closed') {
      this.host.close(socket, CLOSE_CODES.roomClosed, 'The room is closed');
      return;
    }
    // Over the limit, make room by closing the oldest sockets without a seat
    // (invite pages, tabs that never resumed, then spectators) rather than
    // turning this one away: it may be a player coming back for their seat.
    let others = this.host.sockets().filter((s) => s !== socket);
    while (others.length >= ROOM_LIMITS.maxSockets) {
      const seatless = others.filter((s) => this.host.seatOf(s) === null);
      const spare = seatless.find((s) => !this.host.isWatching(s)) ?? seatless[0];
      if (spare === undefined) break;
      this.host.close(spare, CLOSE_CODES.tooManyConnections, 'Too many connections to this room');
      others = others.filter((s) => s !== spare);
    }
    if (others.length >= ROOM_LIMITS.maxSockets) {
      this.host.close(socket, CLOSE_CODES.tooManyConnections, 'Too many connections to this room');
      return;
    }
    this.host.send(socket, { type: 'room', room: this.info(), now: this.host.now() });
  }

  /** A text message arrived on `socket`. */
  receive(socket: S, text: string): void {
    if (!this.allow(socket)) return;
    const message = parseRoomClientMessage(text);
    if (!message) {
      this.strike(socket);
      this.error(socket, 'badMessage', 'Malformed or unknown message');
      return;
    }
    switch (message.type) {
      case 'join':
        if (this.record.ranked) return this.joinRanked(socket, message.v, message.hero, message.ticket, message.pid);
        return this.join(socket, message.v, message.nickname, message.hero, message.pid, message.divine, message.deck);
      case 'resume':
        return this.resume(socket, message.v, message.token);
      case 'action':
        return this.act(socket, message.action as ActionIntent);
      case 'rematch':
        return this.rematch(socket, message.hero, message.deck);
      case 'emote':
        return this.emote(socket, message.emote);
      case 'leave':
        return this.leave(socket);
      case 'sync':
        return this.sync(socket);
      case 'watch':
        return this.watch(socket, message.v);
    }
  }

  /** `socket` closed. If it held a seat, the reconnection window opens. */
  disconnected(socket: S): void {
    this.buckets.delete(socket);
    this.strikes.delete(socket);
    // One spectator fewer: the players see the count.
    if (this.host.isWatching(socket)) {
      if (this.record.status !== 'closed') this.broadcastRoom();
      return;
    }
    const seat = this.host.seatOf(socket);
    if (seat === null || this.isConnected(seat)) return;
    const record = this.record.seats[seat];
    if (!record || record.left || this.record.status === 'closed') return;
    const { timings } = this.record;
    record.reconnectBy =
      this.host.now() + (this.record.status === 'waiting' ? timings.waitingReconnectMs : timings.reconnectMs);
    this.dirty = true;
    this.broadcastRoom();
  }

  /** The alarm rang: run every timer that is due. */
  tick(): void {
    const now = this.host.now();
    const room = this.record;
    if (room.status === 'closed') return;

    // Turn clock.
    if (room.status === 'playing' && room.game && room.clock && room.clock.deadline <= now) {
      const seat = room.game.active;
      const record = room.seats[seat]!;
      record.timeouts += 1;
      this.apply({ type: 'timeout' }, null);
      if (record.timeouts >= room.timings.afkTimeouts) this.forfeit(seat, 'inactive');
    }

    // Reconnection windows.
    for (const seat of this.seatIds()) {
      const record = room.seats[seat];
      if (!record || record.reconnectBy === null || record.reconnectBy > now) continue;
      record.reconnectBy = null;
      this.dirty = true;
      if (room.status === 'waiting') {
        room.seats[seat] = null;
        if (room.seats.every((s) => s === null)) return this.closeRoom();
      } else {
        record.left = true;
        record.rematch = false;
        if (room.status === 'playing') this.forfeit(seat, 'disconnected');
      }
      this.broadcastRoom();
    }

    // A ranked room whose players did not both sit in time gives up.
    if (room.status === 'waiting' && room.ranked && now >= room.createdAt + RANKED_RULES.joinWithinMs) {
      room.ranked.absent = this.seatIds().filter((seat) => room.seats[seat] === null || room.seats[seat]!.reconnectBy !== null);
      return this.closeRoom();
    }

    // Cleanup.
    if (room.status === 'waiting') {
      const nobody = room.seats.every((s) => s === null);
      if ((nobody && now >= room.createdAt + ROOM_LIMITS.emptyRoomMs) || now >= room.createdAt + ROOM_LIMITS.waitingTtlMs) {
        this.closeRoom();
      }
    } else if (room.status === 'finished') {
      const everyoneGone = room.seats.every((s) => !s || s.left);
      if (everyoneGone || now >= (room.endedAt ?? now) + ROOM_LIMITS.finishedTtlMs) this.closeRoom();
    }
  }

  /** When the alarm should ring next, or null when nothing is pending. */
  nextWake(): number | null {
    const room = this.record;
    if (room.status === 'closed') return null;
    const times: number[] = [];
    if (room.status === 'playing' && room.clock) times.push(room.clock.deadline);
    for (const seat of room.seats) if (seat?.reconnectBy != null) times.push(seat.reconnectBy);
    if (room.status === 'waiting') {
      times.push(room.createdAt + ROOM_LIMITS.waitingTtlMs);
      if (room.ranked) times.push(room.createdAt + RANKED_RULES.joinWithinMs);
      if (room.seats.every((s) => s === null)) times.push(room.createdAt + ROOM_LIMITS.emptyRoomMs);
    }
    if (room.status === 'finished' && room.endedAt !== null) times.push(room.endedAt + ROOM_LIMITS.finishedTtlMs);
    return times.length > 0 ? Math.min(...times) : null;
  }

  // -------------------------------------------------------------------------
  // Views
  // -------------------------------------------------------------------------

  /** Public room info: the same for everyone. */
  info(): RoomInfo {
    const room = this.record;
    const seat = (index: PlayerId): SeatInfo | null => {
      const s = room.seats[index];
      if (!s) return null;
      return {
        nickname: s.nickname,
        pid: s.pid ?? null,
        hero: s.hero,
        connected: this.isConnected(index),
        reconnectBy: s.reconnectBy,
        left: s.left,
        rematch: s.rematch,
        ownDeck: !!s.deck,
      };
    };
    return {
      id: room.id,
      name: room.name,
      private: room.private,
      status: room.status,
      seats: this.seatIds().map(seat),
      score: room.score.slice(),
      games: room.games,
      ending: room.ending,
      timings: room.timings,
      spectators: this.spectators().length,
      ...(room.ranked ? { ranked: { rated: room.ranked.rated, result: room.ranked.result } } : {}),
    };
  }

  summary(): RoomSummary {
    const room = this.record;
    return {
      id: room.id,
      name: room.name,
      host: room.host,
      status: room.status,
      players: room.seats.filter((s) => s !== null && !s.left).length,
      private: room.private,
      createdAt: room.createdAt,
      turnSeconds: room.timings.turnSeconds,
      size: room.seats.length,
      twilight: room.twilight !== false,
    };
  }

  lobbyUpdate(): LobbyRoomUpdate {
    const summary = this.summary();
    const open =
      summary.status === 'waiting' &&
      summary.players >= 1 &&
      summary.players < this.record.seats.length &&
      this.seatIds().some((seat) => this.record.seats[seat] !== null && this.isConnected(seat));
    return { summary, open };
  }

  // -------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------

  private join(socket: S, version: number, nickname: string, hero: HeroChoice, pid?: string, divine?: string[], deck?: string[]): void {
    if (!this.checkVersion(socket, version)) return;
    const room = this.record;
    if (this.host.seatOf(socket) !== null) return this.error(socket, 'alreadySeated', 'You already have a seat');
    const free = room.seats.findIndex((s) => s === null);
    if (room.status !== 'waiting' || free < 0) {
      this.error(socket, 'roomFull', 'The room is full');
      this.host.close(socket, CLOSE_CODES.roomFull, 'The room is full');
      return;
    }
    const seat = free as PlayerId;
    // A spectator of a waiting room (someone left) may take the free seat.
    this.host.setWatching(socket, false);
    room.seats[seat] = {
      nickname: cleanNickname(nickname) ?? `Jugador ${seat + 1}`,
      pid: pid ?? null,
      choice: hero,
      hero: null,
      token: this.host.randomToken(),
      reconnectBy: null,
      left: false,
      rematch: false,
      timeouts: 0,
      ...(divine?.length ? { divine: parseDivineCards(divine) } : {}),
      ...(deck ? { deck } : {}),
    };
    this.dirty = true;
    this.host.setSeat(socket, seat);
    this.welcome(socket, seat);
    if (room.seats.every((s) => s !== null)) this.startGame();
    else this.broadcastRoom();
  }

  /**
   * A seat in a ranked room: the ticket from the queue says which one, and the
   * name comes from the profile, never from the client. The ticket also takes
   * the seat back (a reload that lost its token).
   */
  private joinRanked(socket: S, version: number, hero: HeroChoice, ticket: string | undefined, pid?: string): void {
    if (!this.checkVersion(socket, version)) return;
    const room = this.record;
    const ranked = room.ranked!;
    const seat = ticket ? ranked.tickets.indexOf(ticket) : -1;
    if (seat < 0) {
      this.error(socket, 'badTicket', 'This ranked game is not yours');
      this.host.close(socket, CLOSE_CODES.roomFull, 'Not your ranked game');
      return;
    }
    const current = this.host.seatOf(socket);
    if (current !== null && current !== seat) return this.error(socket, 'alreadySeated', 'You already have a seat');
    const existing = room.seats[seat];
    if (existing) {
      if (existing.left) return this.error(socket, 'badToken', 'That seat is no longer yours');
      return this.resume(socket, version, existing.token);
    }
    if (room.status !== 'waiting') return this.error(socket, 'roomFull', 'The room is full');
    this.host.setWatching(socket, false);
    room.seats[seat] = {
      nickname: ranked.names[seat] ?? `Jugador ${seat + 1}`,
      pid: pid ?? null,
      choice: hero,
      hero: null,
      token: this.host.randomToken(),
      reconnectBy: null,
      left: false,
      rematch: false,
      timeouts: 0,
    };
    this.dirty = true;
    this.host.setSeat(socket, seat);
    this.welcome(socket, seat);
    if (room.seats.every((s) => s !== null)) this.startGame();
    else this.broadcastRoom();
  }

  /** A ranked game to score: the queue has not got its result yet. */
  pendingRankedReport(): { matchId: string; winner: number | null } | null {
    const room = this.record;
    if (!room.ranked || room.ranked.reported || room.games === 0 || !room.game?.result) return null;
    return { matchId: room.ranked.matchId, winner: room.game.result.winner };
  }

  /** The queue scored the game: show everyone the new ratings. */
  rankedScored(info: { rated: boolean; result: (RankedSeatResult | null)[] | null } | null): void {
    const ranked = this.record.ranked;
    if (!ranked) return;
    ranked.reported = true;
    ranked.rated = info?.rated ?? false;
    ranked.result = info?.result ?? null;
    this.dirty = true;
    if (this.record.status !== 'closed') this.broadcastRoom();
  }

  private resume(socket: S, version: number, token: string): void {
    if (!this.checkVersion(socket, version)) return;
    const room = this.record;
    const seat = token.length >= 16 ? this.seatIds().find((i) => room.seats[i]?.token === token) : undefined;
    const record = seat === undefined ? null : room.seats[seat];
    if (seat === undefined || !record || record.left) {
      return this.error(socket, 'badToken', 'That seat is no longer yours');
    }
    const current = this.host.seatOf(socket);
    if (current !== null && current !== seat) return this.error(socket, 'alreadySeated', 'You already have a seat');

    // The newest connection wins: close any other socket holding this seat.
    for (const other of this.host.sockets()) {
      if (other !== socket && this.host.seatOf(other) === seat) {
        this.host.setSeat(other, null);
        this.host.close(other, CLOSE_CODES.replaced, 'This seat was taken from another connection');
      }
    }
    this.host.setSeat(socket, seat);
    if (record.reconnectBy !== null) {
      record.reconnectBy = null;
      this.dirty = true;
    }
    this.welcome(socket, seat);
    if (room.game) this.sendState(socket, seat, [], true);
    this.broadcastRoom();
  }

  private act(socket: S, intent: ActionIntent): void {
    const seat = this.host.seatOf(socket);
    if (seat === null) return this.error(socket, 'notSeated', 'Take a seat first');
    if (this.record.status !== 'playing' || !this.record.game) {
      return this.error(socket, 'notPlaying', 'There is no game in progress');
    }
    // Never trust the client about who it is: the seat comes from the socket.
    const action = { ...intent, player: seat } as Action;
    const error = this.apply(action, intent.type === 'concede' ? { seat, cause: 'conceded' } : null);
    if (error) return this.error(socket, error.code, error.message);
    const record = this.record.seats[seat];
    if (record && record.timeouts !== 0) {
      record.timeouts = 0;
      this.dirty = true;
    }
  }

  private rematch(socket: S, hero: HeroChoice | undefined, deck: string[] | undefined): void {
    const seat = this.host.seatOf(socket);
    if (seat === null) return this.error(socket, 'notSeated', 'Take a seat first');
    const room = this.record;
    const me = room.seats[seat]!;
    const others = room.seats.filter((_, i) => i !== seat);
    // Ranked: every game comes from the queue.
    if (room.ranked || room.status !== 'finished' || others.some((s) => !s || s.left)) {
      return this.error(socket, 'rematchUnavailable', 'A rematch is not possible now');
    }
    me.rematch = true;
    if (hero !== undefined) me.choice = hero;
    if (deck) me.deck = deck;
    this.dirty = true;
    if (others.every((s) => s!.rematch)) this.startGame();
    else this.broadcastRoom();
  }

  private emote(socket: S, emote: Emote): void {
    const seat = this.host.seatOf(socket);
    if (seat === null) return this.error(socket, 'notSeated', 'Take a seat first');
    const now = this.host.now();
    if (now - (this.lastEmote.get(seat) ?? -Infinity) < ROOM_LIMITS.emoteCooldownMs) {
      return this.error(socket, 'rateLimited', 'Too many emotes');
    }
    this.lastEmote.set(seat, now);
    this.broadcast({ type: 'emote', seat, emote });
  }

  private leave(socket: S): void {
    if (this.host.isWatching(socket)) {
      this.host.setWatching(socket, false);
      this.broadcastRoom();
      return;
    }
    const seat = this.host.seatOf(socket);
    if (seat === null) return;
    this.host.setSeat(socket, null);
    const room = this.record;
    const record = room.seats[seat]!;
    this.dirty = true;
    switch (room.status) {
      case 'waiting':
        // Walking out of a ranked game before it starts calls it off, and counts as a no-show.
        if (room.ranked) {
          room.ranked.absent = [seat];
          return this.closeRoom();
        }
        room.seats[seat] = null;
        if (room.seats.every((s) => s === null)) return this.closeRoom();
        break;
      case 'playing':
        record.left = true;
        record.reconnectBy = null;
        this.forfeit(seat, 'left');
        return;
      case 'finished':
        record.left = true;
        record.rematch = false;
        record.reconnectBy = null;
        if (room.seats.every((s) => !s || s.left)) return this.closeRoom();
        break;
      default:
        return;
    }
    this.broadcastRoom();
  }

  private sync(socket: S): void {
    this.host.send(socket, { type: 'room', room: this.info(), now: this.host.now() });
    const seat = this.host.seatOf(socket);
    if (seat !== null && this.record.game) this.sendState(socket, seat, [], true);
    else if (this.host.isWatching(socket) && this.record.game) this.sendState(socket, null, [], true);
  }

  /**
   * Watch without a seat. The spectator gets the room and then, like the
   * players, every state, but with every hand hidden: the server decides
   * what they may see, never the client.
   */
  private watch(socket: S, version: number): void {
    if (!this.checkVersion(socket, version)) return;
    if (this.host.seatOf(socket) !== null) return this.error(socket, 'alreadySeated', 'You already have a seat');
    if (!this.host.isWatching(socket)) {
      if (this.spectators().length >= MAX_SPECTATORS) {
        this.error(socket, 'tooManySpectators', 'Too many people are watching this room');
        this.host.close(socket, CLOSE_CODES.tooManyConnections, 'Too many people are watching this room');
        return;
      }
      this.host.setWatching(socket, true);
      this.broadcastRoom();
    }
    this.host.send(socket, { type: 'watching', room: this.info(), now: this.host.now() });
    if (this.record.game) this.sendState(socket, null, [], true);
  }

  // -------------------------------------------------------------------------
  // Game
  // -------------------------------------------------------------------------

  private startGame(): void {
    const room = this.record;
    const now = this.host.now();
    const seats = room.seats as SeatRecord[];
    const heroes: HeroId[] = seats.map((s) =>
      s.choice === 'random' ? HEROES[this.host.randomIndex(HEROES.length)]!.id : s.choice,
    );
    // In a rematch the player after the winner starts (the loser, in a duel).
    const winner = room.ending?.winner ?? null;
    // A built deck beats the common one almost every time, so they never meet: either everyone brings theirs or nobody plays it.
    const ownDecks = !room.ranked && seats.every((s) => s.deck);
    const { state, events } = createGame({
      seed: this.host.randomSeed(),
      heroes,
      ...(winner === null ? {} : { firstPlayer: (winner + 1) % seats.length }),
      rules: { turnSeconds: room.timings.turnSeconds, manualEndTurn: true, ...(room.twilight === false ? { twilightRound: 0 } : {}) },
      seats: seats.map((s) => ({
        ...(ownDecks ? { deck: s.deck! } : {}),
        // Each player's Divine cards join their own deck only.
        ...(s.divine?.length ? { exclusiveCards: parseDivineCards(s.divine) } : {}),
      })),
    });
    seats.forEach((s, i) => {
      s.hero = heroes[i]!;
      s.rematch = false;
      s.timeouts = 0;
      // Someone who dropped while waiting gets the full in-game window.
      if (s.reconnectBy !== null) s.reconnectBy = Math.max(s.reconnectBy, now + room.timings.reconnectMs);
    });
    room.status = 'playing';
    room.games += 1;
    room.ending = null;
    room.endedAt = null;
    room.clock = null;
    this.dirty = true;
    this.broadcastRoom();
    this.publish(state, events, null);
  }

  private apply(action: Action, forfeit: GameEnding['forfeit']): EngineError | null {
    const game = this.record.game;
    if (!game) return { code: 'gameOver', message: 'There is no game' };
    const result = applyAction(game, action);
    if (!result.ok) return result.error;
    this.publish(result.state, result.events, forfeit);
    return null;
  }

  private forfeit(seat: PlayerId, cause: ForfeitCause): void {
    if (this.record.status !== 'playing') return;
    this.apply({ type: 'concede', player: seat }, { seat, cause });
  }

  /** Store the new state, restart the clock on a new turn and send each player their view. */
  private publish(state: GameState, events: GameEvent[], forfeit: GameEnding['forfeit']): void {
    const room = this.record;
    const now = this.host.now();
    room.game = state;
    this.dirty = true;

    if (state.result) {
      room.status = 'finished';
      room.clock = null;
      room.endedAt = now;
      room.ending = { winner: state.result.winner, reason: state.result.reason, forfeit };
      if (state.result.winner !== null) room.score[state.result.winner] += 1;
      for (const seat of room.seats) if (seat) seat.rematch = false;
    } else if (state.rules.turnSeconds <= 0) {
      // No time limit: turns never run out.
      room.clock = null;
    } else if (!room.clock || room.clock.turn !== state.turn) {
      room.clock = { turn: state.turn, deadline: now + state.rules.turnSeconds * 1000 };
    }

    for (const socket of this.host.sockets()) {
      const seat = this.host.seatOf(socket);
      if (seat !== null) this.sendState(socket, seat, events, false);
      else if (this.host.isWatching(socket)) this.sendState(socket, null, events, false);
    }
    if (state.result) this.broadcastRoom();
  }

  /** `seat` null: a spectator's view. */
  private sendState(socket: S, seat: PlayerId | null, events: GameEvent[], resumed: boolean): void {
    const game = this.record.game!;
    const view = getPlayerView(game, seat);
    // What each player put in their deck is theirs to know.
    view.players.forEach((p, i) => {
      if (i !== seat) delete p.deckList;
    });
    this.host.send(socket, {
      type: 'state',
      view,
      events: redactEvents(events, seat),
      deadline: this.record.clock?.deadline ?? null,
      now: this.host.now(),
      resumed,
    });
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private closeRoom(): void {
    this.record.status = 'closed';
    this.record.game = null;
    this.closed = true;
    this.dirty = true;
    for (const socket of this.host.sockets()) {
      this.host.close(socket, CLOSE_CODES.roomClosed, 'The room was closed');
    }
  }

  private seatIds(): PlayerId[] {
    return this.record.seats.map((_, i) => i);
  }

  private spectators(): S[] {
    return this.host.sockets().filter((socket) => this.host.isWatching(socket));
  }

  private isConnected(seat: PlayerId): boolean {
    return this.host.sockets().some((socket) => this.host.seatOf(socket) === seat);
  }

  private welcome(socket: S, seat: PlayerId): void {
    this.host.send(socket, {
      type: 'welcome',
      seat,
      token: this.record.seats[seat]!.token,
      room: this.info(),
      now: this.host.now(),
    });
  }

  private broadcastRoom(): void {
    this.broadcast({ type: 'room', room: this.info(), now: this.host.now() });
  }

  private broadcast(message: RoomServerMessage): void {
    for (const socket of this.host.sockets()) this.host.send(socket, message);
  }

  private checkVersion(socket: S, version: number): boolean {
    if (version === PROTOCOL_VERSION) return true;
    this.error(socket, 'outdated', `The server speaks protocol ${PROTOCOL_VERSION}: reload the page`);
    this.host.close(socket, CLOSE_CODES.outdated, 'Outdated client');
    return false;
  }

  private error(socket: S, code: RoomErrorCode, message: string): void {
    this.host.send(socket, { type: 'error', code, message });
  }

  /** Per-socket flood control. */
  private allow(socket: S): boolean {
    let bucket = this.buckets.get(socket);
    if (!bucket) {
      bucket = new TokenBucket(ROOM_LIMITS.messageBurst, ROOM_LIMITS.messagesPerSecond, this.host.now());
      this.buckets.set(socket, bucket);
    }
    if (bucket.take(this.host.now())) return true;
    this.strike(socket);
    this.error(socket, 'rateLimited', 'Slow down');
    return false;
  }

  private strike(socket: S): void {
    const strikes = (this.strikes.get(socket) ?? 0) + 1;
    this.strikes.set(socket, strikes);
    if (strikes > ROOM_LIMITS.maxStrikes) {
      this.host.close(socket, CLOSE_CODES.abuse, 'Too many invalid messages');
    }
  }
}
