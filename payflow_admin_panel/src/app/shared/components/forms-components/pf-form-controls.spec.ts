import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { SelectOption } from '../../models/common.model';
import { PfCheckboxComponent } from './pf-checkbox/pf-checkbox.component';
import { PfInputComponent } from './pf-input/pf-input.component';
import { PfMultiSelectComponent } from './pf-multi-select/pf-multi-select.component';
import { PfSelectComponent } from './pf-select/pf-select.component';
import { PfSwitchComponent } from './pf-switch/pf-switch.component';

@Component({
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfInputComponent,
    PfSelectComponent,
    PfMultiSelectComponent,
    PfCheckboxComponent,
    PfSwitchComponent,
  ],
  template: `
    <form [formGroup]="form">
      <pf-input formControlName="email" label="Email" type="email"></pf-input>
      <pf-input formControlName="amount" label="Amount" type="number"></pf-input>
      <pf-select
        formControlName="currency"
        label="Currency"
        [options]="currencies"
        placeholder="Pick one"
      ></pf-select>
      <pf-select formControlName="priority" label="Priority" [options]="priorities"></pf-select>
      <pf-multi-select
        formControlName="methods"
        label="Methods"
        [options]="methods"
      ></pf-multi-select>
      <pf-checkbox formControlName="agree" label="Agree"></pf-checkbox>
      <pf-switch formControlName="enabled" label="Enabled"></pf-switch>
    </form>
  `,
})
class HostComponent {
  readonly form = new FormBuilder().group({
    email: ['', [Validators.required, Validators.email]],
    amount: [null as number | null],
    currency: ['USD' as string | null],
    priority: [2 as number | null],
    methods: [['upi'] as (string | number)[]],
    agree: [false],
    enabled: [true],
  });
  readonly currencies: SelectOption<string>[] = [
    { value: 'INR', label: 'INR' },
    { value: 'USD', label: 'USD' },
  ];
  readonly priorities: SelectOption<number>[] = [
    { value: 1, label: 'One' },
    { value: 2, label: 'Two' },
  ];
  readonly methods: SelectOption<string>[] = [
    { value: 'card', label: 'Card' },
    { value: 'upi', label: 'UPI' },
    { value: 'wallet', label: 'Wallet' },
  ];
}

describe('pf- form controls with Reactive Forms', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  let element: HTMLElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });

  function type(selector: string, value: string): void {
    const input = element.querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('pf-input writes typed text to the form and shows the label', () => {
    type('pf-input input[type="email"]', 'owner@demo.test');
    expect(host.form.value.email).toBe('owner@demo.test');
    expect(element.querySelector('pf-input label')?.textContent).toContain('Email');
  });

  it('pf-input type=number emits numbers and null when cleared', () => {
    type('pf-input input[type="number"]', '1250.5');
    expect(host.form.value.amount).toBe(1250.5);
    type('pf-input input[type="number"]', '');
    expect(host.form.value.amount).toBeNull();
  });

  it('pf-input shows the validation message only after the control is touched', () => {
    expect(element.querySelector('pf-input pf-validation-message')).toBeNull();
    const input = element.querySelector<HTMLInputElement>('pf-input input[type="email"]')!;
    input.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(element.querySelector('pf-input pf-validation-message')?.textContent).toContain(
      'Email is required.',
    );
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('pf-input shows server errors set on the control', () => {
    const control = host.form.controls.email;
    control.setErrors({ server: 'Email already exists' });
    control.markAsTouched();
    fixture.detectChanges();
    expect(element.querySelector('pf-input pf-validation-message')?.textContent).toContain(
      'Email already exists',
    );
  });

  it('pf-select reflects the form value and emits the typed option value', () => {
    const selects = element.querySelectorAll<HTMLSelectElement>('pf-select select');
    const currency = selects[0];
    const priority = selects[1];
    // Placeholder entry first, then INR (index 0), USD (index 1).
    expect(currency.options[currency.selectedIndex].textContent?.trim()).toBe('USD');
    expect(priority.options[priority.selectedIndex].textContent?.trim()).toBe('Two');

    priority.value = '0';
    priority.dispatchEvent(new Event('change'));
    expect(host.form.value.priority).toBe(1);

    currency.value = '-1';
    currency.dispatchEvent(new Event('change'));
    expect(host.form.value.currency).toBeNull();
  });

  it('pf-select follows setValue from code', () => {
    host.form.controls.currency.setValue('INR');
    fixture.detectChanges();
    const currency = element.querySelector<HTMLSelectElement>('pf-select select')!;
    expect(currency.options[currency.selectedIndex].textContent?.trim()).toBe('INR');
  });

  it('pf-multi-select toggles options in option order', () => {
    element.querySelector<HTMLButtonElement>('pf-multi-select .pf-multi__trigger')!.click();
    fixture.detectChanges();
    const options = element.querySelectorAll<HTMLElement>('pf-multi-select [role="option"]');
    expect(options.length).toBe(3);
    options[0].click();
    fixture.detectChanges();
    expect(host.form.value.methods).toEqual(['card', 'upi']);
    options[1].click();
    fixture.detectChanges();
    expect(host.form.value.methods).toEqual(['card']);
  });

  it('pf-checkbox and pf-switch write booleans', () => {
    const checkbox = element.querySelector<HTMLInputElement>('pf-checkbox input')!;
    checkbox.click();
    fixture.detectChanges();
    expect(host.form.value.agree).toBe(true);

    const toggle = element.querySelector<HTMLButtonElement>('pf-switch button[role="switch"]')!;
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    toggle.click();
    fixture.detectChanges();
    expect(host.form.value.enabled).toBe(false);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('disabling the form control disables the native controls', () => {
    host.form.controls.email.disable();
    host.form.controls.currency.disable();
    fixture.detectChanges();
    expect(element.querySelector<HTMLInputElement>('pf-input input[type="email"]')!.disabled).toBe(
      true,
    );
    expect(element.querySelector<HTMLSelectElement>('pf-select select')!.disabled).toBe(true);
  });
});
