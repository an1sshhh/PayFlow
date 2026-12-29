import { OverlayContainer } from '@angular/cdk/overlay';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { type Mock, expect, vi } from 'vitest';
import { PfDatePickerComponent } from './date-picker.component';

describe('PfDatePickerComponent', () => {
  let fixture: ComponentFixture<PfDatePickerComponent>;
  let picker: PfDatePickerComponent;
  let control: HTMLInputElement;
  let form: Mock<(value: unknown) => void>;

  const overlay = (): HTMLElement => TestBed.inject(OverlayContainer).getContainerElement();
  const cell = (label: string) => overlay().querySelector<HTMLButtonElement>(`.cell[aria-label="${label}"]`)!;
  const title = () => overlay().querySelector('.title')!.textContent!.trim();
  const write = (value: unknown) => {
    picker.writeValue(value);
    fixture.detectChanges();
  };
  const press = async (key: string, options: KeyboardEventInit = {}) => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
    fixture.detectChanges();
    await fixture.whenStable();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(PfDatePickerComponent);
    document.body.appendChild(fixture.nativeElement);
    picker = fixture.componentInstance;
    form = vi.fn<(value: unknown) => void>();
    picker.registerOnChange(form);
    fixture.componentRef.setInput('maxDate', new Date(2026, 11, 26, 18, 42));
    fixture.detectChanges();
    control = fixture.nativeElement.querySelector('input');
  });

  afterEach(() => fixture.destroy());

  it('reads a Date, its own format, an ISO date and an ISO timestamp', () => {
    write(new Date(2026, 11, 9, 14));
    expect(control.value).toBe('09/12/2026');
    write('08/12/2026');
    expect(control.value).toBe('08/12/2026');
    write('2026-12-07');
    expect(control.value).toBe('07/12/2026');
    write('2026-12-06T10:00:00');
    expect(control.value).toBe('06/12/2026');
    write('');
    expect(control.value).toBe('');
    expect(form).not.toHaveBeenCalled();
  });

  it('emits a Date at local midnight, closes and returns focus', () => {
    write('2026-12-07');
    control.click();
    fixture.detectChanges();
    cell('Wednesday 9 December 2026').click();
    fixture.detectChanges();
    expect(form).toHaveBeenCalledExactlyOnceWith(new Date(2026, 11, 9));
    expect(control.value).toBe('09/12/2026');
    expect(picker.dropdownVisible).toBe(false);
    expect(document.activeElement).toBe(control);
  });

  it('allows the last day and blocks the days after it', () => {
    write('2026-12-07');
    control.click();
    fixture.detectChanges();
    cell('Sunday 27 December 2026').click();
    expect(form).not.toHaveBeenCalled();
    expect(overlay().querySelector<HTMLButtonElement>('[aria-label=Next]')!.disabled).toBe(true);
    cell('Saturday 26 December 2026').click();
    expect(form).toHaveBeenCalledTimes(1);
  });

  it('moves by day, week, month and year from the keyboard', async () => {
    write('2025-01-31');
    control.focus();
    await press('Enter');
    const at = () => document.activeElement!.getAttribute('aria-label');
    expect(at()).toBe('Friday 31 January 2025');
    await press('PageDown');
    expect(at()).toBe('Friday 28 February 2025');
    await press('ArrowRight');
    expect(at()).toBe('Saturday 1 March 2025');
    await press('ArrowUp');
    expect(at()).toBe('Saturday 22 February 2025');
    await press('Home');
    expect(at()).toBe('Sunday 16 February 2025');
    await press('PageUp', { shiftKey: true });
    expect(at()).toBe('Friday 16 February 2024');
    await press('Escape');
    expect(picker.dropdownVisible).toBe(false);
    expect(document.activeElement).toBe(control);
    expect(form).not.toHaveBeenCalled();
  });

  it('goes from years to months to days', () => {
    write('2026-12-07');
    control.click();
    fixture.detectChanges();
    overlay().querySelector<HTMLElement>('.title')!.click();
    fixture.detectChanges();
    cell('2025').click();
    fixture.detectChanges();
    cell('March 2025').click();
    fixture.detectChanges();
    expect(title()).toBe('March 2025');
    cell('Saturday 1 March 2025').click();
    expect(form).toHaveBeenCalledExactlyOnceWith(new Date(2025, 2, 1));
  });

  it('asks for a required date once the field is left empty, not before', () => {
    fixture.componentRef.setInput('required', true);
    fixture.componentRef.setInput('errorMessage', 'Pick a date');
    write(null);
    const error = () => fixture.nativeElement.querySelector('.error')?.textContent;
    control.click();
    fixture.detectChanges();
    expect(error()).toBeUndefined();
    document.body.click();
    fixture.detectChanges();
    expect(error()).toBe('Pick a date');
    write('2026-12-07');
    expect(error()).toBeUndefined();
  });

  it('closes when a page sets dropdownVisible, and hides its clicks from the page', () => {
    const page = vi.fn(() => (picker.dropdownVisible = false));
    control.click();
    fixture.detectChanges();
    document.addEventListener('click', page);
    overlay().querySelector<HTMLElement>('[aria-label=Previous]')!.click();
    expect(picker.dropdownVisible).toBe(true);
    page();
    document.removeEventListener('click', page);
    expect(picker.dropdownVisible).toBe(false);
    expect(page).toHaveBeenCalledTimes(1);
  });

  it('does not open while disabled', () => {
    picker.setDisabledState(true);
    picker.dropdownVisible = true;
    expect(picker.dropdownVisible).toBe(false);
  });
});
