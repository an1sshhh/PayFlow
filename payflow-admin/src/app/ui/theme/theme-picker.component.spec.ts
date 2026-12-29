import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { PfThemePickerComponent } from './theme-picker.component';
import { ThemeService } from './theme.service';

describe('PfThemePickerComponent', () => {
  afterEach(() => localStorage.clear());

  it('offers the three themes, shows the present one and changes it', () => {
    const fixture = TestBed.createComponent(PfThemePickerComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const inputs = [...host.querySelectorAll('input')];
    expect(host.querySelector('legend')!.textContent).toBe('Theme');
    expect([...host.querySelectorAll('label')].map(l => l.textContent!.trim())).toEqual(['Light', 'Dark', 'Same as device']);
    expect(inputs.map(i => i.checked)).toEqual([true, false, false]);

    inputs[1].click();
    expect(TestBed.inject(ThemeService).choice()).toBe('dark');
  });

  it('keeps the words for screen readers when it shows only icons', () => {
    const fixture = TestBed.createComponent(PfThemePickerComponent);
    fixture.componentRef.setInput('icons', true);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Same as device');
  });
});
