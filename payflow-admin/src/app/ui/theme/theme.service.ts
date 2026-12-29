import { DOCUMENT, Injectable, computed, inject, signal } from '@angular/core';

export type ThemeChoice = 'light' | 'dark' | 'device';

/** public/theme.js reads the same key and sets the same attribute before the first paint. */
const KEY = 'payflow-theme';
const BAR = { light: '#59176b', dark: '#160d1a' };

const asChoice = (value: unknown): ThemeChoice => (value === 'dark' || value === 'device' ? value : 'light');

/**
 * Light, dark or whatever the device uses. Kept per browser; light until somebody chooses. The colours
 * themselves are tokens under `data-theme` on the html element, so nothing else has to know the theme,
 * except what is drawn on a canvas or comes as a picture.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly window = this.document.defaultView;
  private readonly device = this.window?.matchMedia?.('(prefers-color-scheme: dark)');
  private readonly deviceDark = signal(!!this.device?.matches);
  private readonly chosen = signal<ThemeChoice>(this.read());

  readonly choice = this.chosen.asReadonly();
  readonly dark = computed(() => this.chosen() === 'dark' || (this.chosen() === 'device' && this.deviceDark()));

  constructor() {
    this.device?.addEventListener?.('change', event => {
      this.deviceDark.set(event.matches);
      this.apply();
    });
    // Another tab chose. Without a key, everything was cleared.
    this.window?.addEventListener('storage', event => {
      if (event.key !== KEY && event.key !== null) return;
      this.chosen.set(asChoice(event.newValue));
      this.apply();
    });
    this.apply();
  }

  choose(choice: ThemeChoice): void {
    this.chosen.set(choice);
    this.apply();
    try {
      this.window?.localStorage.setItem(KEY, choice);
    } catch {
      // Storage is blocked: the choice lasts until the page is reloaded.
    }
  }

  /** At once rather than in an effect, so that charts read the new colours when `dark` changes. */
  private apply(): void {
    const theme = this.dark() ? 'dark' : 'light';
    this.document.documentElement.setAttribute('data-theme', theme);
    this.document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[theme]);
  }

  private read(): ThemeChoice {
    try {
      return asChoice(this.window?.localStorage.getItem(KEY));
    } catch {
      return 'light';
    }
  }
}
