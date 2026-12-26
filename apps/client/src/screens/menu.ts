import { CARDS } from '@cardcraft-castles/engine';
import { h, html } from '../app/dom';
import { t } from '../app/i18n';
import type { Screen } from '../app/router';
import { canInstall, onInstallChange, promptInstall } from '../app/install';
import { settings } from '../app/settings';
import { battlefield } from '../app/stage';
import { audio } from '../fx/audio';
import { iconSvg, type IconName } from '../ui/assets';
import { logoSvg, oniriumLogoSvg } from '../ui/logo';
import { cardFace } from '../ui/card';
import { skyFor } from '../ui/theme';
import { hasSavedGame } from '../game/localSession';
import { flow } from './flow';
import { openChangelog } from './changelogModal';
import { openHowToPlay } from './howToPlay';
import { unseenRelease } from '../game/changelog';
import { openRecord } from './recordModal';
import { openSettings } from './settingsModal';
import { muteButton } from '../ui/muteButton';
import { hideFeedbackHint, showFeedbackHint } from '../ui/feedback';

/** A few showpiece cards fanned beside the menu: a legendary between two epics. */
function showcase(): HTMLElement {
  const shuffled = (rarity: string): string[] =>
    CARDS.filter((c) => c.rarity === rarity)
      .map((c) => c.id)
      .sort(() => Math.random() - 0.5);
  const [left, right] = shuffled('epica');
  const ids = [left, shuffled('legendaria')[0], right];
  const fan = h('div.menu-fan', { 'aria-hidden': 'true' });
  ids.forEach((id, i) => {
    const card = cardFace(id, { tilt: true });
    card.style.setProperty('--i', String(i - 1));
    fan.appendChild(card);
  });
  return fan;
}

function modeButton(icon: IconName, label: string, hint: string, onClick: () => void): HTMLElement {
  return h(
    'button.mode-btn',
    {
      type: 'button',
      onclick: () => {
        audio.play('uiClick');
        onClick();
      },
      onpointerenter: () => audio.play('uiHover'),
    },
    h('span.mode-icon', null, html(iconSvg(icon))),
    h('span.mode-text', null, h('strong', null, label), h('small', null, hint)),
  );
}

/** A small icon button for the top-right toolbar; `tag` is a short text beside the icon. */
function toolButton(icon: IconName, label: string, onClick: () => void, tag?: string): HTMLElement {
  return h(
    'button.btn.icon-only.tool-btn',
    {
      type: 'button',
      title: label,
      'aria-label': label,
      onclick: () => {
        audio.play('uiClick');
        onClick();
      },
    },
    html(iconSvg(icon)),
    tag ? h('span.tool-tag', null, tag) : null,
  );
}

/** "A game by Onirium" in the bottom right corner, a link to the studio's website (new tab). */
function studioLink(): HTMLElement {
  const href = settings.get().locale === 'en' ? 'https://onirium.agency/en/' : 'https://onirium.agency/';
  return h(
    'a.studio-link',
    {
      href,
      target: '_blank',
      rel: 'noopener',
      title: t('visitStudio'),
      'aria-label': t('visitStudio'),
      onclick: () => audio.play('uiClick'),
      onpointerenter: () => audio.play('uiHover'),
    },
    h('span.studio-by', null, t('madeBy')),
    html(oniriumLogoSvg()),
  );
}

/** The campaign mode. */
function campaignButton(): HTMLElement {
  const btn = modeButton('keep', t('playCampaign'), t('playCampaignHint'), () => flow.campaign());
  btn.classList.add('campaign-mode');
  return btn;
}

export function menuScreen(): Screen {
  const el = h('div.menu-screen');

  const build = (): void => {
    const nickname = h('input', {
      type: 'text',
      maxlength: 20,
      autocomplete: 'nickname',
      placeholder: t('nickname'),
      value: settings.get().nickname,
      'aria-label': t('nickname'),
    });
    nickname.addEventListener('change', () => settings.set({ nickname: nickname.value.trim().slice(0, 20) }));

    const nextLocale = settings.get().locale === 'es' ? 'en' : 'es';
    el.replaceChildren(
      // Top right: help, news, settings, language and sound, as icons.
      h(
        'div.menu-tools',
        null,
        toolButton('book', t('howToPlay'), openHowToPlay),
        toolButton('scroll', t('whatsNew'), openChangelog),
        toolButton('gear', t('settings'), openSettings),
        toolButton('globe', nextLocale === 'en' ? 'English' : 'Español', () => settings.set({ locale: nextLocale }), nextLocale.toUpperCase()),
        muteButton('btn.icon-only'),
      ),
      // Left: who you are, what to play, and the rest.
      h(
        'div.menu-main',
        null,
        h('div.nick', null, nickname),
        h(
          'nav.modes',
          null,
          hasSavedGame() ? modeButton('keep', t('continueGame'), t('continueGameHint'), () => flow.resumeLocal() || build()) : null,
          campaignButton(),
          modeButton('sword', t('playAi'), t('playAiHint'), () => flow.heroSelect('ai')),
          modeButton('globe', t('playOnline'), t('playOnlineHint'), () => flow.lobby()),
          modeButton('users', t('playLocal'), t('playLocalHint'), () => flow.heroSelect('local')),
          modeButton('cards', t('myDecks'), t('myDecksHint'), () => flow.decks()),
        ),
        h(
          'div.menu-secondary',
          null,
          h('button.btn', { type: 'button', onclick: () => (audio.play('uiClick'), openRecord()) }, html(iconSvg('hero')), t('myRecord')),
          canInstall()
            ? h('button.btn', { type: 'button', onclick: () => (audio.play('uiClick'), void promptInstall()) }, html(iconSvg('keep')), t('installApp'))
            : null,
        ),
        h('footer.menu-foot', null, t('version')),
      ),
      // Right: the game's title above the showcase cards.
      h(
        'div.menu-side',
        null,
        h(
          'header.logo',
          null,
          h('h1', null, html(logoSvg())),
          h('p.tagline', null, t('tagline')),
        ),
        showcase(),
      ),
      studioLink(),
    );
  };

  let unsubscribe = (): void => {};
  let unsubscribeInstall = (): void => {};
  return {
    el,
    mount() {
      build();
      audio.music('menu');
      const field = battlefield();
      field.layout();
      void field.setMood(skyFor(null), 900);
      field.setShield(0, 0);
      field.setShield(1, 0);
      void field.animateCastle(0, 42, 18, 1200);
      void field.animateCastle(1, 36, 22, 1200);
      unsubscribe = settings.subscribe((next, prev) => {
        if (next.locale !== prev.locale) build();
      });
      unsubscribeInstall = onInstallChange(build);
      // A new update opens its changes once; the reports bubble waits for the next visit.
      if (unseenRelease()) openChangelog();
      // First visit only: points at the reports button, here where nothing is being played.
      else showFeedbackHint();
    },
    unmount() {
      hideFeedbackHint();
      unsubscribe();
      unsubscribeInstall();
    },
    resize() {
      requestAnimationFrame(() => battlefield().layout());
    },
  };
}
