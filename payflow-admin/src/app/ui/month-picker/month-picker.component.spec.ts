import { OverlayContainer } from '@angular/cdk/overlay';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { type Mock, expect, vi } from 'vitest';
import { PfMonthPickerComponent } from './month-picker.component';

describe('PfMonthPickerComponent', () => {
  let fixture: ComponentFixture<PfMonthPickerComponent>;
  let picker: PfMonthPickerComponent;
  let control: HTMLInputElement;
  let form: Mock<(value: unknown) => void>;
  const overlay = (): HTMLElement => TestBed.inject(OverlayContainer).getContainerElement();
  const write = (value: unknown) => {
    picker.writeValue(value);
    fixture.detectChanges();
  };
  const pick = (label: string) => {
    overlay().querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click();
    fixture.detectChanges();
  };
  const open = () => {
    control.click();
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(PfMonthPickerComponent);
    document.body.appendChild(fixture.nativeElement);
    picker = fixture.componentInstance;
    form = vi.fn<(value: unknown) => void>();
    picker.registerOnChange(form);
    fixture.detectChanges();
    control = fixture.nativeElement.querySelector('input');
    write({ from: new Date(2026, 2, 1), to: new Date(2026, 4, 1) });
  });

  afterEach(() => fixture.destroy());

  it('emits {from, to} in order, once both months are picked', () => {
    expect(control.value).toBe('Mar 2026 - May 2026');
    open();
    pick('November 2026');
    expect(form).not.toHaveBeenCalled();
    pick('February 2026');
    expect(form).toHaveBeenCalledExactlyOnceWith({ from: new Date(2026, 1, 1), to: new Date(2026, 10, 1) });
    expect(control.value).toBe('Feb 2026 - Nov 2026');
    expect(overlay().querySelector('.panel')).toBeNull();
  });

  it('goes back to the form value when closed half way', () => {
    open();
    pick('November 2026');
    document.body.click();
    fixture.detectChanges();
    expect(control.value).toBe('Mar 2026 - May 2026');
  });

  it('emits one Date when it is not a range', () => {
    fixture.componentRef.setInput('range', false);
    write('');
    write(new Date(2026, 6, 15));
    expect(control.value).toBe('Jul 2026');
    open();
    pick('Next year');
    pick('January 2027');
    expect(form).toHaveBeenCalledExactlyOnceWith(new Date(2027, 0, 1));
  });

  it('moves with the arrow keys, across years', async () => {
    write({ from: new Date(2026, 0, 1), to: new Date(2026, 0, 1) });
    open();
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement!.getAttribute('aria-label')).toBe('December 2025');
  });

  it('shows text the form wrote as it is', () => {
    write('Mar 2026');
    expect(control.value).toBe('Mar 2026');
  });
});
