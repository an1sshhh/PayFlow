import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { ThemeService } from '../../ui/theme/theme.service';
import { BrandLogoComponent } from './brand-logo.component';

describe('BrandLogoComponent', () => {
  afterEach(() => localStorage.clear());

  const start = () => {
    const fixture = TestBed.createComponent(BrandLogoComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const img = host.querySelector('img')!;
    return {
      host,
      src: () => img.getAttribute('src'),
      tell: (event: 'load' | 'error') => { img.dispatchEvent(new Event(event)); fixture.detectChanges(); },
      theme: (choice: 'light' | 'dark') => { TestBed.inject(ThemeService).choose(choice); fixture.detectChanges(); },
    };
  };

  it('shows the uploaded logo, on white in the dark theme', () => {
    const logo = start();
    expect(logo.src()).toContain('/base/site/image/logo');
    logo.tell('load');
    expect(logo.host.classList).not.toContain('is-plated');
    logo.theme('dark');
    expect(logo.src()).toContain('/base/site/image/logo');
    expect(logo.host.classList).toContain('is-plated');
  });

  it('falls back to the PayFlow logo that fits the theme', () => {
    const logo = start();
    logo.tell('error');
    expect(logo.src()).toBe('/brand/logo.svg');
    logo.tell('load');
    logo.theme('dark');
    expect(logo.src()).toBe('/brand/logo-on-dark.svg');
    expect(logo.host.classList).not.toContain('is-plated');
  });
});
