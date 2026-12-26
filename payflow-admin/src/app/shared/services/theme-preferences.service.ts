import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { ApiService } from './api.service';

export type ThemeMode = 'light' | 'dark';
export type DarkVariant = 'slate' | 'dim' | 'midnight' | 'oled';

export interface AccentColorOption {
  /** Stable identifier persisted in the database. */
  id: string;
  name: string;
  /** Predefined hex color this identifier maps to. */
  value: string;
}

/**
 * The user's appearance preference as stored in the database. Only small
 * identifiers/enums — the full color configs live in the frontend and are
 * mapped from these ids.
 */
export interface UserThemePreferences {
  theme_mode: ThemeMode;
  dark_variant: DarkVariant;
  accent_color: string;
  custom_color_id: string | null;
}

/** Standard accent presets — the id is what gets stored in the database. */
export const ACCENT_COLORS: AccentColorOption[] = [
  { id: 'blue', name: 'PayFlow Blue', value: '#1A5FBE' },
  { id: 'indigo', name: 'Indigo', value: '#4F46E5' },
  { id: 'violet', name: 'Violet', value: '#7C3AED' },
  { id: 'teal', name: 'Teal', value: '#0E9594' },
  { id: 'emerald', name: 'Emerald', value: '#0E9F6E' },
  { id: 'cyan', name: 'Cyan', value: '#0891B2' },
  { id: 'amber', name: 'Amber', value: '#D97706' },
  { id: 'rose', name: 'Rose', value: '#E11D48' }
];

/**
 * Predefined custom accents. Only the identifier (custom_1, custom_2, …) is
 * stored in the database — never the hex value. The custom color picker snaps
 * to the nearest of these so any picked color can be represented by an id.
 */
export const CUSTOM_ACCENT_COLORS: AccentColorOption[] = [
  { id: 'custom_1', name: 'Fuchsia', value: '#D946EF' },
  { id: 'custom_2', name: 'Orange', value: '#F97316' },
  { id: 'custom_3', name: 'Lime', value: '#84CC16' },
  { id: 'custom_4', name: 'Sky', value: '#06B6D4' },
  { id: 'custom_5', name: 'Pink', value: '#EC4899' },
  { id: 'custom_6', name: 'Purple', value: '#A855F7' },
  { id: 'custom_7', name: 'Slate', value: '#64748B' },
  { id: 'custom_8', name: 'Gold', value: '#EAB308' }
];

export const DEFAULT_THEME_PREFERENCES: UserThemePreferences = {
  theme_mode: 'light',
  dark_variant: 'slate',
  accent_color: 'blue',
  custom_color_id: null
};

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/**
 * Manages the logged-in user's appearance preferences.
 *
 * The database (keyed by user id) is the source of truth; localStorage is only
 * used as a temporary per-user UI cache so the no-flash script in index.html
 * can apply the last known theme before the preferences API responds.
 */
@Injectable({
  providedIn: 'root'
})
export class ThemePreferenceService {
  constructor(private readonly apiService: ApiService) {}

  /** Fetch the logged-in user's saved preferences (defaults when none saved). */
  loadPreferences(): Observable<UserThemePreferences> {
    return this.apiService.get<UserThemePreferences>('user_management/get_preferences').pipe(
      map(response => this.normalize(response?.data ?? DEFAULT_THEME_PREFERENCES))
    );
  }

  /** Persist the logged-in user's preference identifiers. */
  savePreferences(prefs: UserThemePreferences): Observable<unknown> {
    return this.apiService.post('user_management/save_preferences', {
      theme_mode: prefs.theme_mode,
      dark_variant: prefs.dark_variant,
      accent_color: prefs.accent_color,
      custom_color_id: prefs.custom_color_id
    });
  }

  /** Resolve the effective accent hex from stored identifiers. */
  resolveAccentHex(prefs: UserThemePreferences): string {
    if (prefs.custom_color_id) {
      const custom = CUSTOM_ACCENT_COLORS.find(c => c.id === prefs.custom_color_id);
      if (custom) { return custom.value; }
    }
    const preset = ACCENT_COLORS.find(c => c.id === prefs.accent_color);
    return preset ? preset.value : ACCENT_COLORS[0].value;
  }

  /**
   * Map an accent hex to the identifiers to persist. Exact matches against a
   * standard preset store the preset id; any other color is represented by the
   * nearest predefined custom accent id.
   */
  toIdentifiers(hex: string): { accent_color: string; custom_color_id: string | null } {
    const normalized = hex.toLowerCase();
    const preset = ACCENT_COLORS.find(c => c.value.toLowerCase() === normalized);
    if (preset) {
      return { accent_color: preset.id, custom_color_id: null };
    }
    return { accent_color: DEFAULT_THEME_PREFERENCES.accent_color, custom_color_id: this.nearestCustomColor(hex).id };
  }

  /**
   * Snap an arbitrary picked color to a predefined custom accent so only an
   * identifier needs to be persisted. Exact preset matches stay as-is.
   */
  snapToCustomAccent(hex: string): string {
    if (!HEX_COLOR_PATTERN.test(hex)) {
      return this.resolveAccentHex(DEFAULT_THEME_PREFERENCES);
    }
    const preset = ACCENT_COLORS.find(c => c.value.toLowerCase() === hex.toLowerCase());
    return preset ? preset.value : this.nearestCustomColor(hex).value;
  }

  /** Temporary per-user localStorage cache (not the source of truth). */
  cachePreferences(prefs: UserThemePreferences): void {
    try {
      localStorage.setItem(this.cacheKey('theme-mode'), prefs.theme_mode);
      localStorage.setItem(this.cacheKey('dark-variant'), prefs.dark_variant);
      localStorage.setItem(this.cacheKey('accent'), this.resolveAccentHex(prefs));
    } catch {
      /* storage unavailable */
    }
  }

  /** Read the temporary per-user cache; null when nothing is cached. */
  readCachedPreferences(): UserThemePreferences | null {
    try {
      const mode = localStorage.getItem(this.cacheKey('theme-mode'));
      const variant = localStorage.getItem(this.cacheKey('dark-variant'));
      const accentHex = localStorage.getItem(this.cacheKey('accent'));
      if (mode === null && variant === null && accentHex === null) { return null; }

      const prefs: UserThemePreferences = {
        ...DEFAULT_THEME_PREFERENCES,
        theme_mode: mode === 'dark' ? 'dark' : 'light',
        dark_variant: this.isDarkVariant(variant) ? variant : 'slate'
      };
      if (accentHex && HEX_COLOR_PATTERN.test(accentHex)) {
        const ids = this.toIdentifiers(accentHex);
        prefs.accent_color = ids.accent_color;
        prefs.custom_color_id = ids.custom_color_id;
      }
      return prefs;
    } catch {
      return null;
    }
  }

  /** Remove the per-user cache and legacy generic theme keys. */
  clearCachedPreferences(): void {
    try {
      localStorage.removeItem(this.cacheKey('theme-mode'));
      localStorage.removeItem(this.cacheKey('dark-variant'));
      localStorage.removeItem(this.cacheKey('accent'));
      localStorage.removeItem('payflow-theme');
      localStorage.removeItem('payflow-dark-variant');
      localStorage.removeItem('payflow-accent');
    } catch {
      /* storage unavailable */
    }
  }

  private normalize(prefs: UserThemePreferences): UserThemePreferences {
    return {
      theme_mode: prefs?.theme_mode === 'dark' ? 'dark' : 'light',
      dark_variant: this.isDarkVariant(prefs?.dark_variant) ? prefs.dark_variant : 'slate',
      accent_color: ACCENT_COLORS.some(c => c.id === prefs?.accent_color) ? prefs.accent_color : 'blue',
      custom_color_id: typeof prefs?.custom_color_id === 'string' && prefs.custom_color_id ? prefs.custom_color_id : null
    };
  }

  private isDarkVariant(value: unknown): value is DarkVariant {
    return value === 'slate' || value === 'dim' || value === 'midnight' || value === 'oled';
  }

  private nearestCustomColor(hex: string): AccentColorOption {
    const target = this.hexToRgb(hex);
    if (!target) { return CUSTOM_ACCENT_COLORS[0]; }
    let nearest = CUSTOM_ACCENT_COLORS[0];
    let nearestDistance = Number.MAX_VALUE;
    for (const option of CUSTOM_ACCENT_COLORS) {
      const rgb = this.hexToRgb(option.value);
      if (!rgb) { continue; }
      const distance =
        (rgb.r - target.r) ** 2 + (rgb.g - target.g) ** 2 + (rgb.b - target.b) ** 2;
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = option;
      }
    }
    return nearest;
  }

  private hexToRgb(hex: string): { r: number; g: number; b: number } | null {
    const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
    if (!m) { return null; }
    const n = parseInt(m[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  /**
   * Per-user cache key so each user gets an independent cache, mirroring the
   * namespacing the no-flash script in index.html uses.
   */
  private cacheKey(base: string): string {
    const userId = this.getActiveUserId();
    return userId ? `payflow-theme-${userId}-${base}` : `payflow-${base}`;
  }

  private getActiveUserId(): string {
    try {
      return localStorage.getItem('payflow-active-user') || '';
    } catch {
      return '';
    }
  }
}