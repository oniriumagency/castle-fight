import {
  RESOURCE_NAMES,
  SCHOOL_NAMES,
  costResource,
  effectiveCost,
  getCard,
  hasCombo,
  isComboActive,
  isConditionMet,
  playBlocker,
  type PlayerId,
  type PlayerView,
  type VisibleCard,
} from '@cardcraft-castles/engine';
import { h, html } from '../../app/dom';
import { L, t } from '../../app/i18n';
import { effectsLow } from '../../app/quality';
import { audio } from '../../fx/audio';
import { boostTag } from '../../game/combo';
import { boardBuffs, buffsKey, buffsOnCard, cardBack, cardFace, glossaryFor, rulesInnerHtml, withCombo, type CardBuffs } from '../../ui/card';
import { closeX } from '../../ui/closeX';
import '../../styles/combo-aura.css';

export interface HandContext {
  view: PlayerView;
  /** Seat whose hand this is. */
  seat: PlayerId;
  /** The player may play or discard now. */
  canAct: boolean;
  /** It is the player's turn, but the card of the turn is already played: only "Ready" (and the ultimate) remain. */
  played?: boolean;
}

interface Slot {
  uid: number;
  cardId: string | null;
  el: HTMLElement;
}

/** Why a card cannot be played now, in words, or null if it can. */
export function blockReason(ctx: HandContext, cardId: string): string | null {
  if (!ctx.canAct) return t(ctx.played ? 'blockedAlreadyPlayed' : 'blockedNotYourTurn');
  const blocker = playBlocker(ctx.view, ctx.seat, cardId);
  if (!blocker) return null;
  if (blocker.code === 'cannotAfford') {
    return t('blockedCannotAfford', { resource: L(RESOURCE_NAMES[costResource(cardId)]), cost: effectiveCost(ctx.view, ctx.seat, cardId) });
  }
  if (blocker.code === 'schoolBanned') return t('blockedSchoolBanned');
  if (blocker.code === 'nothingToCopy') return t('blockedNothingToCopy');
  return blocker.message;
}

/**
 * The local player's hand: a fan of cards that can be inspected, played or
 * discarded by tap or keyboard (dragging only plays). Cards are keyed by `uid`, so a
 * re-render keeps existing elements and lets them glide to their new slot.
 */
export class Hand {
  readonly el = h('div.hand', { role: 'list' });
  private slots: Slot[] = [];
  private ctx: HandContext | null = null;
  private selected: number | null = null;
  private drag: { uid: number; el: HTMLElement; startX: number; startY: number; dx: number; dy: number; active: boolean; pointer: number } | null = null;
  /**
   * A card dropped on the table that waits there, where it was let go, until
   * the game plays it (it then flies on from that spot) or refuses it (it then
   * glides back into the hand).
   */
  private held: { uid: number; el: HTMLElement } | null = null;
  /** Where new cards fly in from (the deck), in CSS px. */
  deckPoint = { x: 0, y: 0 };
  /**
   * fan: overlapping arc (desktop). row: flat row, little or no overlap
   * (phones in landscape). scroll: a row wider than the screen that scrolls
   * sideways (phones in portrait), so every card is big enough to read.
   */
  mode: 'fan' | 'row' | 'scroll' = 'fan';
  /** Small cards use the compact frame with a readable minimum text size. */
  compact = false;
  /** Where the big hover preview goes (mouse only); null disables it. */
  previewHost: HTMLElement | null = null;
  private preview: { uid: number; el: HTMLElement; source: HTMLElement; tip: HTMLElement | null } | null = null;
  /** Turn and active seat at the last render, to drop the preview when the turn moves on. */
  private lastTurn: string | null = null;
  private readonly spacer = h('div.hand-spacer', { 'aria-hidden': 'true' });

  onSelect: (uid: number | null) => void = () => {};
  onPlay: (uid: number) => void = () => {};

  constructor() {
    window.addEventListener('pointermove', (e) => {
      // The mouse is somewhere else than the card being previewed: a card
      // that moved, was redrawn or swapped under the pointer may never get
      // its own pointerleave, and its preview would stay on screen.
      if (this.preview && e.pointerType === 'mouse' && !(e.target instanceof Node && this.preview.source.contains(e.target))) this.hidePreview();
      this.dragMove(e);
    });
    window.addEventListener('blur', () => this.hidePreview());
    window.addEventListener('pointerup', (e) => this.dragEnd(e));
    window.addEventListener('pointercancel', (e) => this.dragEnd(e, true));
  }

  get selectedUid(): number | null {
    return this.selected;
  }

  get context(): HandContext | null {
    return this.ctx;
  }

  cardIdOf(uid: number): string | null {
    return this.slots.find((s) => s.uid === uid)?.cardId ?? null;
  }

  uidAt(index: number): number | null {
    return this.slots[index]?.uid ?? null;
  }

  /** The element of a card in hand (to animate it away). */
  elementOf(uid: number): HTMLElement | null {
    return this.slots.find((s) => s.uid === uid)?.el ?? null;
  }

  /** Takes a card out of the hand without animation (the animator flies it away). */
  detach(uid: number): HTMLElement | null {
    const index = this.slots.findIndex((s) => s.uid === uid);
    if (index < 0) return null;
    const [slot] = this.slots.splice(index, 1);
    if (this.held?.uid === uid) this.held = null;
    this.hidePreview(uid);
    if (this.selected === uid) this.select(null);
    this.layout();
    return slot.el;
  }

  render(cards: readonly VisibleCard[], ctx: HandContext): void {
    this.ctx = ctx;
    // A new turn (or a new player to act) clears the big preview: it would be
    // left over the board with stale costs while the hand is dealt again.
    const turn = `${ctx.view.turn}:${ctx.view.active}`;
    if (turn !== this.lastTurn) this.hidePreview();
    this.lastTurn = turn;
    const keep = new Map(this.slots.map((s) => [s.uid, s]));
    const next: Slot[] = [];
    const seen = new Set<number>();
    for (const card of cards) {
      // Each card once: a uid twice would leave a stuck copy behind.
      if (seen.has(card.uid)) continue;
      seen.add(card.uid);
      let slot = keep.get(card.uid);
      if (slot && slot.cardId !== card.cardId) {
        this.hidePreview(slot.uid);
        slot.el.remove();
        slot = undefined;
      }
      if (!slot) {
        slot = { uid: card.uid, cardId: card.cardId, el: this.makeCard(card) };
        // New cards start at the deck and glide into place.
        const r = this.el.getBoundingClientRect();
        slot.el.style.transition = 'none';
        slot.el.style.transform = `translate(${this.deckPoint.x - r.left}px, ${this.deckPoint.y - r.top}px) scale(0.4) rotate(-20deg)`;
        slot.el.style.opacity = '0';
        this.el.appendChild(slot.el);
        void slot.el.offsetWidth;
        slot.el.style.transition = '';
        slot.el.style.opacity = '';
      }
      keep.delete(card.uid);
      next.push(slot);
    }
    for (const gone of keep.values()) gone.el.remove();
    this.slots = next;
    // Anything else left in the hand (a card element that lost its slot) goes too.
    const live = new Set(next.map((s) => s.el));
    for (const child of Array.from(this.el.children)) {
      if (child.classList.contains('hand-card') && !live.has(child as HTMLElement)) child.remove();
    }
    if (this.preview && !this.slots.some((s) => s.el === this.preview!.source)) this.hidePreview();
    if (this.selected !== null && !this.slots.some((s) => s.uid === this.selected)) this.select(null);
    // The dropped card is gone, or the player can act again without it having
    // been played (the play was refused): it goes back into the hand.
    if (this.held && (!this.slots.some((s) => s.el === this.held!.el) || ctx.canAct)) this.release();
    this.refreshStates();
    this.layout();
  }

  /** Playable / blocked / combo highlights and live costs. */
  refreshStates(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const buffs = this.buffs();
    const key = buffsKey(buffs);
    for (const slot of this.slots) {
      if (!slot.cardId) continue;
      const card = getCard(slot.cardId);
      const reason = blockReason(ctx, slot.cardId);
      const myTurn = ctx.canAct;
      slot.el.classList.toggle('playable', myTurn && !reason);
      slot.el.classList.toggle('blocked', myTurn && !!reason);
      const combo = myTurn && !reason && isComboActive(ctx.view, ctx.seat, slot.cardId);
      // Combo on or a condition met ("if your rival played Construction..."): same aura.
      const boosted = combo || (myTurn && !reason && isConditionMet(ctx.view, ctx.seat, slot.cardId));
      // An enchantment came or went (or spent a charge), or the Combo or condition turned on: the "+X" after the numbers follow.
      const cardKey = boosted ? `${key}|combo` : key;
      if ((slot.el.dataset.buffs ?? '') !== cardKey) {
        const rules = slot.el.querySelector('.rules > span');
        if (rules) rules.innerHTML = rulesInnerHtml(slot.cardId, withCombo(buffs, boosted));
        slot.el.dataset.buffs = cardKey;
      }
      slot.el.classList.toggle('combo', combo);
      slot.el.classList.toggle('boosted', boosted);
      setComboAura(slot.el, boosted);
      const cost = effectiveCost(ctx.view, ctx.seat, slot.cardId);
      const costEl = slot.el.querySelector('.cost');
      const span = costEl?.querySelector('span');
      if (span && span.textContent !== String(cost)) span.textContent = String(cost);
      costEl?.classList.toggle('down', cost < card.cost);
      costEl?.classList.toggle('up', cost > card.cost);
    }
  }

  /** Positions the cards in a fan (or a flat row on narrow screens). */
  layout(): void {
    const n = this.slots.length;
    this.el.classList.toggle('scroll', this.mode === 'scroll');
    if (!this.spacer.isConnected) this.el.prepend(this.spacer);
    if (n === 0) return;
    const width = this.el.clientWidth;
    const cardW = parseFloat(getComputedStyle(this.el).getPropertyValue('--card-w')) || 150;
    const flat = this.mode !== 'fan';
    const scroll = this.mode === 'scroll';
    const pad = scroll ? 10 : 0;
    const gap = scroll ? cardW + 8 : Math.min(flat ? cardW + 8 : cardW * 0.94, (width - cardW) / Math.max(1, n - 1));
    const total = gap * (n - 1) + cardW;
    const start = scroll ? Math.max(pad, (width - total) / 2) : (width - total) / 2;
    this.spacer.style.width = scroll ? `${total + pad * 2}px` : '0px';
    const mid = (n - 1) / 2;
    this.slots.forEach((slot, i) => {
      slot.el.classList.toggle('compact', this.compact);
      const x = start + gap * i;
      const off = i - mid;
      const rot = flat ? 0 : off * 3.2;
      const y = flat ? 0 : off * off * 3.2;
      const lifted = slot.uid === this.selected && !scroll ? -cardW * 0.22 : 0;
      slot.el.style.setProperty('--x', `${x}px`);
      slot.el.style.setProperty('--y', `${y + lifted}px`);
      slot.el.style.setProperty('--r', `${rot}deg`);
      slot.el.style.zIndex = String(slot.uid === this.selected ? 50 : 10 + i);
      const dragged = this.drag?.active && this.drag.uid === slot.uid;
      if (!dragged && this.held?.el !== slot.el) slot.el.style.transform = '';
      slot.el.classList.toggle('selected', slot.uid === this.selected);
    });
  }

  /** Big readable copy of the hovered card above the hand (mouse only). */
  private showPreview(uid: number): void {
    const host = this.previewHost;
    const slot = this.slots.find((s) => s.uid === uid);
    if (!host || !slot?.cardId || this.selected !== null) return;
    this.hidePreview();
    const big = cardFace(slot.cardId, { calm: true, buffs: this.buffs(), combo: slot.el.classList.contains('boosted') });
    const costEl = slot.el.querySelector('.cost');
    if (costEl) big.querySelector('.cost')?.replaceWith(costEl.cloneNode(true));
    big.classList.add('hover-preview');
    big.classList.toggle('combo', slot.el.classList.contains('combo'));
    big.classList.toggle('boosted', slot.el.classList.contains('boosted'));
    if (big.classList.contains('boosted')) big.append(boostTag(slot.cardId, big.classList.contains('combo')));
    big.classList.toggle('blocked', slot.el.classList.contains('blocked'));
    const hostRect = host.getBoundingClientRect();
    const handTop = this.el.getBoundingClientRect().top;
    // As large as the inspect view, standing on the hand in the middle of the
    // table (over the deck), so it never hides a castle or a player's panel.
    const w = Math.round(Math.min(300, Math.max(200, (handTop - hostRect.top - 70) / 1.4)));
    const x = Math.min(Math.max(8, window.innerWidth / 2 - w / 2), window.innerWidth - w - 8);
    big.style.setProperty('--w', `${w}px`);
    big.style.left = `${x - hostRect.left}px`;
    big.style.top = `${Math.max(64, handTop - w * 1.4 - 12) - hostRect.top}px`;
    host.appendChild(big);
    const tip = hasCombo(slot.cardId) ? this.comboTip(slot.cardId, host, x, w, big) : null;
    this.preview = { uid, el: big, source: slot.el, tip };
  }

  /** Beside the preview of a card with a Combo, two lines on how the Combo works. */
  private comboTip(cardId: string, host: HTMLElement, x: number, w: number, big: HTMLElement): HTMLElement {
    const school = L(SCHOOL_NAMES[getCard(cardId).school]);
    const tip = h(
      'div.combo-tip',
      { 'aria-hidden': 'true' },
      h('p', null, h('b', null, t('comboReady')), ' · ', t('comboTipWhen', { school })),
      h('p', null, t('comboTipBreak')),
    );
    host.appendChild(tip);
    const hostRect = host.getBoundingClientRect();
    const gap = 14;
    const tipW = tip.offsetWidth;
    // On the right of the card; on its left when the screen ends first.
    const right = x + w + gap;
    const left = right + tipW <= window.innerWidth - 8 ? right : x - gap - tipW;
    tip.classList.toggle('on-left', left !== right);
    tip.style.left = `${left - hostRect.left}px`;
    tip.style.top = `${parseFloat(big.style.top) + w * 0.18}px`;
    return tip;
  }

  hidePreview(uid?: number): void {
    if (!this.preview || (uid !== undefined && this.preview.uid !== uid)) return;
    this.preview.el.remove();
    this.preview.tip?.remove();
    this.preview = null;
  }

  select(uid: number | null): void {
    this.hidePreview();
    if (this.selected === uid) return;
    this.selected = uid;
    if (uid !== null) audio.play('cardSelect');
    this.layout();
    this.onSelect(uid);
  }

  /** What adds to the numbers on these cards now: the holder's hero, enchantments and the Twilight Fury. */
  buffs(): CardBuffs | null {
    return this.ctx ? boardBuffs(this.ctx.view, this.ctx.seat) : null;
  }

  private makeCard(card: VisibleCard): HTMLElement {
    const el = card.cardId ? cardFace(card.cardId, { tilt: true, calm: true, buffs: this.buffs() }) : cardBack();
    el.classList.add('hand-card');
    el.setAttribute('role', 'listitem');
    el.tabIndex = 0;
    el.dataset.uid = String(card.uid);
    el.addEventListener('pointerenter', (e) => {
      if (e.pointerType !== 'mouse') return;
      audio.play('cardHover');
      if (!this.drag?.active) this.showPreview(card.uid);
    });
    // Back on a card whose preview was cleared (the turn moved on): show it again.
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' && !this.preview && !this.drag) this.showPreview(card.uid);
    });
    el.addEventListener('pointerleave', () => this.hidePreview(card.uid));
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.hidePreview();
      this.drag = { uid: card.uid, el, startX: e.clientX, startY: e.clientY, dx: 0, dy: 0, active: false, pointer: e.pointerId };
    });
    el.addEventListener('click', () => {
      if (this.suppressClick) {
        this.suppressClick = false;
        return;
      }
      this.select(this.selected === card.uid ? null : card.uid);
    });
    el.addEventListener('dblclick', () => this.onPlay(card.uid));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (this.selected === card.uid) this.onPlay(card.uid);
        else this.select(card.uid);
      }
    });
    return el;
  }

  private suppressClick = false;

  private dragMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointer) return;
    d.dx = e.clientX - d.startX;
    d.dy = e.clientY - d.startY;
    if (!d.active) {
      if (Math.hypot(d.dx, d.dy) < 12) return;
      // In a scrolling hand a sideways swipe scrolls; only an upward pull drags.
      if (!this.ctx?.canAct || (this.mode === 'scroll' && Math.abs(d.dx) > Math.abs(d.dy))) {
        this.drag = null;
        return;
      }
      d.active = true;
      this.hidePreview();
      d.el.classList.add('dragging');
      this.el.classList.add('has-drag');
      try {
        d.el.setPointerCapture(e.pointerId);
      } catch {
        // Not critical.
      }
    }
    d.el.style.transform = `translate(calc(var(--x) + ${d.dx}px), calc(var(--y) + ${d.dy}px)) scale(1.08)`;
    const zone = this.dropZone(e.clientY);
    this.el.dataset.drop = zone ?? '';
  }

  private dragEnd(e: PointerEvent, cancelled = false): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointer) return;
    this.drag = null;
    if (!d.active) return;
    this.suppressClick = true;
    setTimeout(() => (this.suppressClick = false), 50);
    d.el.classList.remove('dragging');
    this.el.classList.remove('has-drag');
    this.el.dataset.drop = '';
    const zone = cancelled ? null : this.dropZone(e.clientY);
    if (zone !== 'play') {
      d.el.style.transform = '';
      return;
    }
    // The card stays where it was let go (in pixels, so a new layout of the
    // hand cannot move it) and the played card flies on from there.
    const x = parseFloat(d.el.style.getPropertyValue('--x')) || 0;
    const y = parseFloat(d.el.style.getPropertyValue('--y')) || 0;
    d.el.style.transform = `translate(${x + d.dx}px, ${y + d.dy}px) scale(1.08)`;
    d.el.classList.add('held');
    this.held = { uid: d.uid, el: d.el };
    this.onPlay(d.uid);
    // Not sent (it cannot be played now, or the board is busy): back to the hand.
    if (this.held?.el === d.el && this.ctx?.canAct) this.release();
  }

  /** The dropped card glides back to its place in the hand. */
  private release(): void {
    const held = this.held;
    if (!held) return;
    this.held = null;
    held.el.classList.remove('held');
    held.el.style.transform = '';
  }

  /** Dragging only plays: discarding is done from the big card view or with the Delete key. */
  private dropZone(y: number): 'play' | null {
    const handTop = this.el.getBoundingClientRect().top;
    return y < handTop - 30 ? 'play' : null;
  }
}

/**
 * Big view of the selected card with Play / Discard and the keyword
 * glossary. Also used to inspect enchantments, heroes and opponent cards
 * (without actions).
 */
export function inspectPanel(opts: {
  card: HTMLElement;
  text: string;
  /** Shown to the right of the card, e.g. the card a Mirage copied. */
  extra?: HTMLElement | null;
  actions?: { play: () => void; discard: () => void; reason: string | null; canAct: boolean };
  close: () => void;
  /** Bonuses raising the card's numbers, explained one per source. */
  buffs?: ReturnType<typeof buffsOnCard>;
}): InspectPanel {
  const gloss = glossaryFor(opts.text);
  const buffEntries = (buffs: NonNullable<typeof opts.buffs>): HTMLElement[] =>
    (['combo', 'cond', 'attack', 'build', 'status'] as const).flatMap((kind) => {
      const list = buffs.filter((b) => b.kind === kind);
      if (!list.length) return [];
      return [
        h('dt.buff-line', null, t(kind === 'combo' ? 'buffCombo' : kind === 'cond' ? 'buffCond' : kind === 'attack' ? 'buffDamage' : kind === 'build' ? 'buffBuild' : 'buffTurns')),
        ...list.map(({ buff }) => h('dd.buff-line', null, h(`b.buff.${buff.source}-buff`, null, `+${buff.amount}`), ' ', buff.label)),
      ];
    });
  const glossary = h('dl.glossary', null, ...buffEntries(opts.buffs ?? []), gloss.flatMap((g) => [h('dt', null, g.word), h('dd', null, g.text)]));
  /** Follows the bonuses while open: an enchantment running out takes its line away. */
  const updateBuffs = (buffs: NonNullable<typeof opts.buffs>): void => {
    glossary.querySelectorAll(':scope > .buff-line').forEach((el) => el.remove());
    glossary.prepend(...buffEntries(buffs));
    glossary.hidden = !glossary.childElementCount;
  };
  glossary.hidden = !glossary.childElementCount;
  const a = opts.actions;
  const reasonEl = h('p.inspect-reason');
  const playBtn = h('button.btn.primary.big', { type: 'button', onclick: () => a?.play() }, t('play'));
  const discardBtn = h('button.btn', { type: 'button', onclick: () => a?.discard() }, t('discard'));
  const hintEl = h('p.inspect-hint', null, html(t('dragHint')));
  /** Follows the game while open: the turn starting enables Play without reopening the card. */
  const updateActions = (reason: string | null, canAct: boolean): void => {
    reasonEl.textContent = reason ?? '';
    reasonEl.hidden = !reason;
    playBtn.disabled = !!reason;
    discardBtn.disabled = !canAct;
    hintEl.hidden = !canAct;
  };
  if (a) updateActions(a.reason, a.canAct);
  const panel = h(
    'div.inspect',
    {
      // Anywhere but the card and what is written beside it closes the view.
      onclick: (e: Event) => {
        const target = e.target as HTMLElement;
        if (target === e.currentTarget || target.matches('.inspect-box, .inspect-card, .inspect-side, .inspect-copied')) opts.close();
      },
    },
    h(
      'div.inspect-box',
      null,
      h('div.inspect-card', null, opts.card, closeX(opts.close, true)),
      opts.extra ?? null,
      h(
        'div.inspect-side',
        null,
        glossary,
        a ? reasonEl : null,
        a ? h('div.inspect-actions', null, playBtn, discardBtn) : null,
        a ? hintEl : null,
      ),
    ),
  );
  return Object.assign(panel, { updateActions, updateBuffs });
}

export type InspectPanel = HTMLDivElement & {
  updateActions: (reason: string | null, canAct: boolean) => void;
  updateBuffs: (buffs: ReturnType<typeof buffsOnCard>) => void;
};

/**
 * The magic aura around a card in hand that would get its stronger effect
 * if played now (Combo on, or a condition met): a soft halo
 * behind it, a spinning arcane ring, a sweep of light over the face and
 * sparks rising along its sides. Only transform and opacity animate, so it
 * stays light on phones; reduced motion keeps a still, bright aura.
 */
function setComboAura(card: HTMLElement, on: boolean): void {
  const glow = card.querySelector(':scope > .combo-glow');
  if (!on) {
    glow?.remove();
    card.querySelector(':scope > .combo-aura')?.remove();
    return;
  }
  if (glow) return;
  const sparks = effectsLow() ? 4 : 8;
  let dots = '';
  for (let i = 0; i < sparks; i++) dots += `<b style="--i:${i};--n:${sparks}"></b>`;
  card.insertAdjacentHTML(
    'beforeend',
    `<div class="combo-glow" aria-hidden="true"></div>` +
      `<div class="combo-aura" aria-hidden="true"><div class="ca-ring"><i></i></div><div class="ca-sweep"><i></i></div><div class="ca-sparks">${dots}</div></div>`,
  );
}
