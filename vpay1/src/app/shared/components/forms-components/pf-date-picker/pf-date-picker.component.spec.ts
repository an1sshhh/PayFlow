import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { PfDatePickerComponent, formatPickerValue } from './pf-date-picker.component';

@Component({
  standalone: true,
  imports: [ReactiveFormsModule, PfDatePickerComponent],
  template: `
    <form [formGroup]="form">
      <pf-date-picker
        class="from"
        formControlName="from"
        label="From date"
        placeholder="Select date"
        min="2026-01-01"
        max="2026-12-31"
      ></pf-date-picker>
      <pf-date-picker
        class="at"
        formControlName="at"
        label="Period end"
        mode="datetime"
      ></pf-date-picker>
      <pf-date-picker
        class="ref"
        formControlName="ref"
        label="Value date"
        [readonly]="true"
      ></pf-date-picker>
      <pf-date-picker class="locked" formControlName="locked" label="Locked"></pf-date-picker>
      <pf-date-picker
        class="due"
        formControlName="due"
        label="Due date"
        error="Pick a date in this quarter."
      ></pf-date-picker>
    </form>
  `,
})
class DateHostComponent {
  readonly form = new FormBuilder().group({
    from: ['', Validators.required],
    at: ['2026-12-22T09:30'],
    ref: ['2026-03-05'],
    locked: [{ value: '2026-07-01', disabled: true }],
    due: ['2026-12-22'],
  });
}

describe('pf-date-picker display format', () => {
  let fixture: ComponentFixture<DateHostComponent>;
  let host: DateHostComponent;
  let element: HTMLElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(DateHostComponent);
    host = fixture.componentInstance;
    element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });

  const input = (name: string) =>
    element.querySelector<HTMLInputElement>(`pf-date-picker.${name} input`)!;
  const display = (name: string) =>
    element.querySelector<HTMLElement>(`pf-date-picker.${name} .pf-date__display`);
  const placeholder = (name: string) =>
    element.querySelector<HTMLElement>(`pf-date-picker.${name} .pf-date__placeholder`);
  const box = (name: string) =>
    element.querySelector<HTMLElement>(`pf-date-picker.${name} .pf-date`)!;

  function fire(target: HTMLInputElement, type: string): void {
    target.dispatchEvent(new Event(type));
    fixture.detectChanges();
  }

  it('shows the placeholder, not a formatted value, while empty', () => {
    expect(placeholder('from')?.textContent).toContain('Select date');
    expect(display('from')).toBeNull();
    expect(box('from').classList.contains('pf-date--display')).toBe(false);
  });

  it('shows a filled date as dd MMM yyyy while unfocused and keeps the ISO value', () => {
    host.form.controls.from.setValue('2026-12-22');
    fixture.detectChanges();

    expect(display('from')?.textContent?.trim()).toBe('22 Dec 2026');
    expect(placeholder('from')).toBeNull();
    expect(box('from').classList.contains('pf-date--display')).toBe(true);
    expect(input('from').value).toBe('2026-12-22');
    expect(host.form.controls.from.value).toBe('2026-12-22');
  });

  it('hides the formatted value from screen readers; the native input keeps the value', () => {
    host.form.controls.from.setValue('2026-12-11');
    fixture.detectChanges();

    expect(display('from')?.getAttribute('aria-hidden')).toBe('true');
    expect(input('from').value).toBe('2026-12-11');
    const label = element.querySelector('pf-date-picker.from label');
    expect(label?.getAttribute('for')).toBe(input('from').id);
  });

  it('shows the native editor while focused and the formatted value again after blur', () => {
    host.form.controls.from.setValue('2026-12-22');
    fixture.detectChanges();

    fire(input('from'), 'focus');
    expect(display('from')).toBeNull();
    expect(box('from').classList.contains('pf-date--display')).toBe(false);

    fire(input('from'), 'blur');
    expect(display('from')?.textContent?.trim()).toBe('22 Dec 2026');
  });

  it('writes a typed date to the form as yyyy-MM-dd and formats it after blur', () => {
    const control = input('from');
    fire(control, 'focus');
    control.value = '2026-06-09';
    fire(control, 'input');

    expect(host.form.controls.from.value).toBe('2026-06-09');
    expect(display('from')).toBeNull();

    fire(control, 'blur');
    expect(display('from')?.textContent?.trim()).toBe('09 Jun 2026');
    expect(host.form.controls.from.touched).toBe(true);
  });

  it('clearing the value brings the placeholder back', () => {
    host.form.controls.from.setValue('2026-12-22');
    fixture.detectChanges();

    element.querySelector<HTMLButtonElement>('pf-date-picker.from .pf-date__clear')!.click();
    fixture.detectChanges();
    fire(input('from'), 'blur');

    expect(host.form.controls.from.value).toBe('');
    expect(display('from')).toBeNull();
    expect(placeholder('from')?.textContent).toContain('Select date');
  });

  it('a form reset to empty clears a partly typed date and brings the placeholder back', () => {
    const control = input('from');
    // A partly typed date ("11/dd/yyyy"): the native value is still '' but badInput is set.
    Object.defineProperty(control, 'validity', {
      configurable: true,
      get: () => ({ badInput: true }) as ValidityState,
    });
    fire(control, 'focus');
    fire(control, 'input');
    fire(control, 'blur');
    expect(host.form.controls.from.value).toBe('');
    expect(placeholder('from')).toBeNull();

    // The filter bar's Reset writes '' over a value that is already ''.
    host.form.controls.from.reset('');
    fixture.detectChanges();

    expect(placeholder('from')?.textContent).toContain('Select date');
    expect(control.value).toBe('');
  });

  it('keeps min and max on the native control', () => {
    expect(input('from').getAttribute('min')).toBe('2026-01-01');
    expect(input('from').getAttribute('max')).toBe('2026-12-31');
  });

  it('shows datetime values as dd MMM yyyy, HH:mm', () => {
    expect(input('at').type).toBe('datetime-local');
    expect(display('at')?.textContent?.trim()).toBe('22 Dec 2026, 09:30');
    expect(host.form.controls.at.value).toBe('2026-12-22T09:30');
  });

  it('keeps the formatted value on a read-only picker even when focused', () => {
    expect(input('ref').readOnly).toBe(true);
    fire(input('ref'), 'focus');
    expect(display('ref')?.textContent?.trim()).toBe('05 Mar 2026');
  });

  it('shows a disabled value in the display format, marked disabled', () => {
    expect(input('locked').disabled).toBe(true);
    expect(display('locked')?.textContent?.trim()).toBe('01 Jul 2026');
    expect(box('locked').classList.contains('pf-date--disabled')).toBe(true);
  });

  it('keeps the invalid state on the native control while showing the formatted value', () => {
    expect(display('due')?.textContent?.trim()).toBe('22 Dec 2026');
    expect(input('due').classList.contains('pf-date__control--invalid')).toBe(true);
    expect(input('due').getAttribute('aria-invalid')).toBe('true');
  });

  it('shows the native control for a value it cannot format', () => {
    host.form.controls.from.setValue('2026-02-31');
    fixture.detectChanges();
    expect(display('from')).toBeNull();
    expect(box('from').classList.contains('pf-date--display')).toBe(false);
  });
});

describe('formatPickerValue', () => {
  it('formats date values as local calendar days (no UTC shift)', () => {
    expect(formatPickerValue('2026-12-22', 'date')).toBe('22 Dec 2026');
    expect(formatPickerValue('2026-01-01', 'date')).toBe('01 Jan 2026');
    expect(formatPickerValue('2024-02-29', 'date')).toBe('29 Feb 2024');
  });

  it('formats datetime values in 24h, ignoring seconds', () => {
    expect(formatPickerValue('2026-12-22T09:30', 'datetime')).toBe('22 Dec 2026, 09:30');
    expect(formatPickerValue('2026-12-22T21:05:07', 'datetime')).toBe('22 Dec 2026, 21:05');
  });

  it('returns an empty string for empty, impossible or wrong-shape values', () => {
    expect(formatPickerValue('', 'date')).toBe('');
    expect(formatPickerValue(null, 'date')).toBe('');
    expect(formatPickerValue('2026-02-31', 'date')).toBe('');
    expect(formatPickerValue('2026-13-01', 'date')).toBe('');
    expect(formatPickerValue('2026-12-22T09:30', 'date')).toBe('');
    expect(formatPickerValue('2026-12-22', 'datetime')).toBe('');
    expect(formatPickerValue('2026-12-22T24:00', 'datetime')).toBe('');
    expect(formatPickerValue('12/22/2026', 'date')).toBe('');
  });
});
