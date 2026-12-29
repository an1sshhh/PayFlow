import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeService } from './theme.service';

const KEY = 'payflow-theme';

describe('ThemeService', () => {
  let changed: (event: { matches: boolean }) => void;
  const start = (): ThemeService => TestBed.inject(ThemeService);
  const shown = () => document.documentElement.getAttribute('data-theme');
  const device = (matches: boolean) =>
    vi.stubGlobal('matchMedia', () => ({ matches, addEventListener: (_: string, fn: typeof changed) => (changed = fn) }));

  beforeEach(() => {
    localStorage.clear();
    device(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('is light until somebody chooses, also on a dark device', () => {
    device(true);
    expect(start().choice()).toBe('light');
    expect(shown()).toBe('light');
  });

  it('keeps the choice for this browser', () => {
    start().choose('dark');
    expect(shown()).toBe('dark');
    expect(localStorage.getItem(KEY)).toBe('dark');
    TestBed.resetTestingModule();
    expect(start().dark()).toBe(true);
  });

  it('ignores a stored value it does not know', () => {
    localStorage.setItem(KEY, 'pink');
    expect(start().choice()).toBe('light');
  });

  it('works when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const theme = start();
    expect(theme.choice()).toBe('light');
    theme.choose('dark');
    expect(theme.dark()).toBe(true);
    expect(shown()).toBe('dark');
  });

  it('follows the device only when asked to', () => {
    const theme = start();
    changed({ matches: true });
    expect(theme.dark()).toBe(false);
    theme.choose('device');
    expect(shown()).toBe('dark');
    changed({ matches: false });
    expect(theme.dark()).toBe(false);
    expect(shown()).toBe('light');
  });

  it('follows a choice made in another tab', () => {
    const theme = start();
    window.dispatchEvent(new StorageEvent('storage', { key: 'something-else', newValue: 'dark' }));
    expect(theme.choice()).toBe('light');
    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: 'dark' }));
    expect(shown()).toBe('dark');
  });
});
