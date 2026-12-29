import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, FormsModule, ReactiveFormsModule } from '@angular/forms';
import { expect, vi } from 'vitest';
import { PfFieldGroupComponent } from '../field-group/field-group.component';
import { PfInputComponent } from './input.component';

describe('PfInputComponent', () => {
  let fixture: ComponentFixture<PfInputComponent>;
  let control: HTMLInputElement;
  const set = (inputs: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  };
  const type = (text: string) => {
    control.value = text;
    control.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(PfInputComponent);
    fixture.detectChanges();
    control = fixture.nativeElement.querySelector('input');
  });

  it('emits text as typed, to the page and to the form', () => {
    const page: unknown[] = [];
    const form = vi.fn();
    fixture.componentInstance.valueChange.subscribe(value => page.push(value));
    fixture.componentInstance.registerOnChange(form);
    type('Falcon');
    expect(page).toEqual(['Falcon']);
    expect(form).toHaveBeenCalledExactlyOnceWith('Falcon');
    expect(fixture.componentInstance.value).toBe('Falcon');
  });

  it('emits numbers from a number field, and 0 when it is emptied', () => {
    const values: unknown[] = [];
    set({ type: 'number' });
    fixture.componentInstance.valueChange.subscribe(value => values.push(value));
    type('12.5');
    type('');
    expect(values).toEqual([12.5, 0]);
  });

  it('turns a number above max into 0', () => {
    const values: unknown[] = [];
    set({ type: 'number', max: 100 });
    fixture.componentInstance.valueChange.subscribe(value => values.push(value));
    type('101');
    expect(values).toEqual([0]);
    expect(control.value).toBe('0');
  });

  it('shows a written 0, and nothing for null', () => {
    fixture.componentInstance.writeValue(0);
    fixture.detectChanges();
    expect(control.value).toBe('0');
    fixture.componentInstance.writeValue(null);
    fixture.detectChanges();
    expect(control.value).toBe('');
  });

  it('keeps digits only, with leading zeros unless told otherwise', () => {
    const values: unknown[] = [];
    set({ digitOnly: true });
    fixture.componentInstance.valueChange.subscribe(value => values.push(value));
    type('00a7');
    expect(control.value).toBe('007');
    set({ stripLeadingZeros: true });
    type('007');
    type('00');
    expect(values).toEqual(['007', '7', '0']);
  });

  it('refuses an edit above maxValue and keeps the last value', () => {
    const values: unknown[] = [];
    set({ digitOnly: true, maxValue: 50 });
    fixture.componentInstance.valueChange.subscribe(value => values.push(value));
    type('50');
    type('501');
    expect(values).toEqual(['50']);
    expect(control.value).toBe('50');
  });

  it('refuses script-like text, reports it and puts back what was there', () => {
    const values: unknown[] = [];
    const errors: string[] = [];
    set({ enableValidation: true, customValidationPatterns: ['forbidden'], validationErrorMessage: 'No scripts' });
    fixture.componentInstance.writeValue('Acme');
    fixture.detectChanges();
    fixture.componentInstance.valueChange.subscribe(value => values.push(value));
    fixture.componentInstance.validationErrorEvent.subscribe(error => errors.push(error));
    for (const text of ['Acme<', 'javascript:x', 'onclick=x', 'a forbidden word', 'x'.repeat(401), 'naïve']) type(text);
    expect(values).toEqual([]);
    expect(errors).toEqual(Array(6).fill('No scripts'));
    expect(control.value).toBe('Acme');
    type('Acme & Sons (UK), 24/7');
    expect(values).toEqual(['Acme & Sons (UK), 24/7']);
  });

  it('stops a refused paste and passes on an accepted one', () => {
    set({ enableValidation: true });
    const pasted = vi.fn();
    fixture.componentInstance.inputPaste.subscribe(pasted);
    const paste = (text: string) => {
      const event = new Event('paste', { cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
      control.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(paste('<b>')).toBe(true);
    expect(pasted).not.toHaveBeenCalled();
    expect(paste('4111 1111')).toBe(false);
    expect(pasted).toHaveBeenCalledTimes(1);
  });

  it('waits before the debounced event and sends only the last value', () => {
    vi.useFakeTimers();
    const values: unknown[] = [];
    set({ debounceTime: 500 });
    fixture.componentInstance.debouncedValueChange.subscribe(value => values.push(value));
    type('a');
    vi.advanceTimersByTime(400);
    type('ab');
    vi.advanceTimersByTime(499);
    expect(values).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(values).toEqual(['ab']);
    vi.useRealTimers();
  });

  it('blurs a focused number field on the wheel, so the amount stays', () => {
    document.body.appendChild(fixture.nativeElement);
    set({ type: 'number' });
    control.focus();
    control.dispatchEvent(new Event('wheel'));
    expect(document.activeElement).not.toBe(control);
  });

  it('ties the label and the error to the input', () => {
    set({ label: 'Amount', errorMessage: 'Too much', required: true });
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('label')!.htmlFor).toBe(control.id);
    expect(control.getAttribute('aria-invalid')).toBe('true');
    expect(control.getAttribute('aria-required')).toBe('true');
    expect(host.querySelector(`[id="${control.getAttribute('aria-describedby')}"]`)!.textContent).toContain('Too much');
  });
});

@Component({
  standalone: true,
  imports: [FormsModule, ReactiveFormsModule, PfInputComponent, PfFieldGroupComponent],
  template: `
    <pf-input class="two-way" [(value)]="name" />
    <pf-input class="reactive" [formControl]="code" />
    <pf-field-group label="Fees" [errorMessage]="error()"><pf-input class="grouped" errorMessage="Own message" /></pf-field-group>
  `,
})
class HostComponent {
  readonly name = signal<string | number>('Acme');
  readonly code = new FormControl({ value: 'X1', disabled: true });
  readonly error = signal('');
}

describe('PfInputComponent in a page', () => {
  it('binds both ways, follows a reactive form and takes its name from a field group', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const find = (css: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(css)!;

    const twoWay = find('.two-way input');
    expect(twoWay.value).toBe('Acme');
    twoWay.value = 'Acme Ltd';
    twoWay.dispatchEvent(new Event('input'));
    expect(fixture.componentInstance.name()).toBe('Acme Ltd');

    const reactive = find('.reactive input');
    expect([reactive.value, reactive.disabled]).toEqual(['X1', true]);
    fixture.componentInstance.code.enable();
    fixture.detectChanges();
    expect(reactive.disabled).toBe(false);
    reactive.dispatchEvent(new Event('blur'));
    expect(fixture.componentInstance.code.touched).toBe(true);

    const grouped = find('.grouped input');
    expect(find(`[id="${grouped.getAttribute('aria-labelledby')}"]`).textContent).toBe('Fees');
    expect(find('.grouped .error').textContent).toBe('Own message');
    fixture.componentInstance.error.set('Fees are required');
    fixture.detectChanges();
    expect(find('.grouped .error')).toBeNull();
    expect(find(`[id="${grouped.getAttribute('aria-describedby')}"]`).textContent).toBe('Fees are required');
  });
});
