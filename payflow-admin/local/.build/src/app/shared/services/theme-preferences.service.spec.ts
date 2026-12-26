import { ThemePreferenceService, ACCENT_COLORS, CUSTOM_ACCENT_COLORS } from './theme-preferences.service';
import { ApiService } from './api.service';

describe('ThemePreferenceService', () => {
  let service: ThemePreferenceService;

  beforeEach(() => {
    service = new ThemePreferenceService({} as ApiService);
  });

  it('resolves standard accent ids to their predefined hex values', () => {
    for (const accent of ACCENT_COLORS) {
      const hex = service.resolveAccentHex({
        theme_mode: 'light',
        dark_variant: 'slate',
        accent_color: accent.id,
        custom_color_id: null
      });
      expect(hex).toBe(accent.value);
    }
  });

  it('prefers the custom accent over the standard accent id', () => {
    const hex = service.resolveAccentHex({
      theme_mode: 'dark',
      dark_variant: 'oled',
      accent_color: 'blue',
      custom_color_id: 'custom_4'
    });
    expect(hex).toBe(CUSTOM_ACCENT_COLORS[3].value);
  });

  it('maps standard preset hex values back to preset ids', () => {
    const ids = service.toIdentifiers('#1A5FBE');
    expect(ids).toEqual({ accent_color: 'blue', custom_color_id: null });
    expect(service.toIdentifiers('#0E9594')).toEqual({ accent_color: 'teal', custom_color_id: null });
  });

  it('represents a non-preset color as a predefined custom id, never the raw hex', () => {
    const ids = service.toIdentifiers('#123456');
    expect(ids.custom_color_id).toMatch(/^custom_\d+$/);
    expect(ids.custom_color_id).not.toBeNull();
  });

  it('snaps an arbitrary picked color to a predefined custom accent', () => {
    const snapped = service.snapToCustomAccent('#123456');
    expect(CUSTOM_ACCENT_COLORS.some(c => c.value === snapped)).toBe(true);
  });

  it('keeps the exact hex when the picked color matches a standard preset', () => {
    expect(service.snapToCustomAccent('#0E9594')).toBe('#0E9594');
  });

  it('falls back to the default accent for invalid input', () => {
    expect(service.snapToCustomAccent('not-a-color')).toBe('#1A5FBE');
  });
});