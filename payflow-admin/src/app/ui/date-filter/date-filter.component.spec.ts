import { ComponentFixture, TestBed } from '@angular/core/testing';
import { type Mock, expect, vi } from 'vitest';
import { PfDateFilterComponent } from './date-filter.component';

describe('PfDateFilterComponent', () => {
  let fixture: ComponentFixture<PfDateFilterComponent>;
  let form: Mock<(value: unknown) => void>;
  const host = (): HTMLElement => fixture.nativeElement;
  const preset = (text: string) => [...host().querySelectorAll<HTMLElement>('.preset')].find(button => button.textContent!.trim() === text)!;
  const press = (element: HTMLElement) => {
    element.click();
    fixture.detectChanges();
  };
  const day = (number: number) => press(host().querySelectorAll<HTMLElement>('.cell')[number - 1]);
  const on = () => host().querySelector('.preset.on')?.textContent?.trim();
  const write = (value: Parameters<PfDateFilterComponent['writeValue']>[0]) => {
    fixture.componentInstance.writeValue(value);
    fixture.detectChanges();
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 11, 26, 18, 42), toFake: ['Date'] });
    fixture = TestBed.createComponent(PfDateFilterComponent);
    form = vi.fn<(value: unknown) => void>();
    fixture.componentInstance.registerOnChange(form);
    fixture.detectChanges();
  });

  afterEach(() => vi.useRealTimers());

  it('emits each quick range as DD/MM/YYYY text', () => {
    ['Today', 'Yesterday', 'Last 7 days', 'Last 30 days'].forEach(name => press(preset(name)));
    expect(form.mock.calls.map(([value]) => value)).toEqual([
      { start: '26/12/2026', end: '26/12/2026' },
      { start: '25/12/2026', end: '25/12/2026' },
      { start: '20/12/2026', end: '26/12/2026' },
      { start: '27/11/2026', end: '26/12/2026' },
    ]);
    expect(host().querySelector('pf-calendar')).toBeNull();
  });

  it('recognises a quick range in the value, and nothing in an empty one', () => {
    expect(on()).toBeUndefined();
    write({ start: '20/12/2026', end: '26/12/2026' });
    expect(on()).toBe('Last 7 days');
    write({ start: '01/12/2026', end: '01/12/2026' });
    expect(on()).toBe('Custom dates');
    expect(host().querySelector('dl')!.textContent).toContain('01/12/2026');
    write(null);
    expect(on()).toBeUndefined();
    expect(form).not.toHaveBeenCalled();
  });

  it('waits for the last day of a custom range', () => {
    press(preset('Custom dates'));
    day(10);
    expect(form).not.toHaveBeenCalled();
    day(18);
    expect(form).toHaveBeenCalledExactlyOnceWith({ start: '10/12/2026', end: '18/12/2026' });
  });

  it('starts over on an earlier day, or the same day unless that is allowed', () => {
    press(preset('Custom dates'));
    day(10);
    day(5);
    day(5);
    expect(form).not.toHaveBeenCalled();
    fixture.componentRef.setInput('allowSameDateRange', true);
    fixture.detectChanges();
    day(5);
    expect(form).toHaveBeenCalledExactlyOnceWith({ start: '05/12/2026', end: '05/12/2026' });
  });
});
