import { BADGE_STYLES, badgeLabel, resolveBadgeStyle } from './pf-badge.mapping';

describe('badge mapping', () => {
  it('maps failure states to navy and attention states to amber, never anything else', () => {
    expect(resolveBadgeStyle('FAILED', 'payment').tone).toBe('navy');
    expect(resolveBadgeStyle('CAPTURED', 'payment').tone).toBe('success');
    expect(resolveBadgeStyle('RETRYING', 'webhook-delivery').tone).toBe('warning');
    expect(resolveBadgeStyle('OPEN', 'circuit').tone).toBe('navy');
    expect(resolveBadgeStyle('OPEN', 'discrepancy').tone).toBe('warning');
  });

  it('gives each role its own badge', () => {
    expect(resolveBadgeStyle('super_admin', 'role')).toEqual({ tone: 'navy', icon: 'shield' });
    expect(resolveBadgeStyle('admin', 'role').tone).toBe('primary');
    expect(resolveBadgeStyle('merchant', 'role').tone).toBe('neutral');
  });

  it('falls back to any domain, then to neutral', () => {
    expect(resolveBadgeStyle('PROCESSED').tone).toBe('success');
    expect(resolveBadgeStyle('SOMETHING_NEW', 'payment').tone).toBe('neutral');
  });

  it('only uses the palette tones', () => {
    const tones = new Set(
      Object.values(BADGE_STYLES).flatMap((styles) =>
        Object.values(styles).map((style) => style.tone),
      ),
    );
    for (const tone of tones) {
      expect(['success', 'primary', 'info', 'warning', 'navy', 'neutral']).toContain(tone);
    }
  });

  it('humanizes labels', () => {
    expect(badgeLabel('PARTIALLY_REFUNDED')).toBe('Partially refunded');
    expect(badgeLabel('HALF_OPEN')).toBe('Half open');
    expect(badgeLabel(null)).toBe('-');
  });
});
