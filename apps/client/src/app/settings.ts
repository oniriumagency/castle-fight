import type { Locale } from '@cardcraft-castles/engine';

export interface Settings {
  locale: Locale;
  /** The player picked the language themselves; otherwise it follows the browser (English if unsure). */
  localeChosen: boolean;
  nickname: string;
  /** 0..1 */
  masterVolume: number;
  musicVolume: number;
  sfxVolume: number;
  /** Silences everything without touching the volumes. */
  muted: boolean;
  animationSpeed: 'normal' | 'fast';
  reducedMotion: boolean;
  screenShake: boolean;
  /** Particles, light and weather. `auto` lowers them if the device struggles. */
  effectsQuality: 'auto' | 'high' | 'low';
  /** Run the turn clock in games between two people on one device (games against the AI have none). */
  localTimer: boolean;
  /** Heroes react to the match in speech bubbles next to their portraits (games on this device). */
  heroReactions: boolean;
}

const KEY = 'cardcraft-castles:settings';

/**
 * The language to start in when the player has not picked one: the first of
 * the browser's preferred languages that the game speaks, and English when
 * none is. On itch.io the game runs in an iframe from another domain and
 * cannot read the page's language, so the browser's is the only signal.
 */
export function browserLocale(
  languages: readonly string[] | undefined = typeof navigator === 'undefined'
    ? undefined
    : navigator.languages?.length
      ? navigator.languages
      : [navigator.language],
): Locale {
  for (const tag of languages ?? []) {
    const base = tag?.toLowerCase().split(/[-_]/)[0];
    if (base === 'es' || base === 'en') return base;
  }
  return 'en';
}

function defaults(): Settings {
  const prefersReduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  return {
    // The browser's language; the menu switches it and the choice is remembered.
    locale: browserLocale(),
    localeChosen: false,
    nickname: '',
    masterVolume: 0.8,
    musicVolume: 0.6,
    sfxVolume: 0.8,
    muted: false,
    animationSpeed: 'normal',
    reducedMotion: prefersReduced,
    screenShake: true,
    effectsQuality: 'auto',
    localTimer: true,
    heroReactions: true,
  };
}

function load(): Settings {
  const base = defaults();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw) as Partial<Settings>;
    const chosen = saved.localeChosen === true && (saved.locale === 'en' || saved.locale === 'es');
    return { ...base, ...saved, locale: chosen ? saved.locale! : base.locale, localeChosen: chosen };
  } catch {
    return base;
  }
}

type Listener = (next: Settings, previous: Settings) => void;

/** Player preferences, kept in this browser. */
class SettingsStore {
  private value = load();
  private listeners = new Set<Listener>();

  get(): Settings {
    return this.value;
  }

  set(patch: Partial<Settings>): void {
    const previous = this.value;
    this.value = { ...previous, ...patch, ...(patch.locale ? { localeChosen: true } : {}) };
    try {
      localStorage.setItem(KEY, JSON.stringify(this.value));
    } catch {
      // Private mode or storage blocked: settings last for this visit only.
    }
    for (const listener of this.listeners) listener(this.value, previous);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export const settings = new SettingsStore();

/** Multiplier for animation durations (fast mode and reduced motion shorten them). */
export function animScale(): number {
  const s = settings.get();
  if (s.reducedMotion) return 0.45;
  return s.animationSpeed === 'fast' ? 0.55 : 1;
}
