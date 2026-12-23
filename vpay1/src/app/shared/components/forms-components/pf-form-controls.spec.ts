import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { SelectOption } from '../../models/common.model';
import { PfCheckboxComponent } from './pf-checkbox/pf-checkbox.component';
import { PfDatePickerComponent } from './pf-date-picker/pf-date-picker.component';
import { PfInputComponent } from './pf-input/pf-input.component';
import { PfMultiSelectComponent } from './pf-multi-select/pf-multi-select.component';
import { PfSearchBarComponent } from './pf-search-bar/pf-search-bar.component';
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

@Component({
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfInputComponent,
    PfSelectComponent,
    PfMultiSelectComponent,
    PfCheckboxComponent,
    PfSwitchComponent,
    PfDatePickerComponent,
    PfSearchBarComponent,
  ],
  template: `
    <form [formGroup]="form" (ngSubmit)="submits = submits + 1">
      <pf-input
        class="enter"
        formControlName="code"
        placeholder="Add a code"
        (enterPressed)="enters = enters + 1"
      ></pf-input>
      <pf-input class="plain" formControlName="name" label="Name"></pf-input>
      <pf-input class="readonly" formControlName="ref" label="Reference" [readonly]="true"></pf-input>
      <pf-select
        class="currency"
        formControlName="currency"
        ariaLabel="Balance currency"
        [options]="currencies"
      ></pf-select>
      <pf-select class="status" placeholder="All statuses" [options]="currencies"></pf-select>
      <pf-multi-select
        formControlName="methods"
        ariaLabel="Methods"
        [options]="methods"
      ></pf-multi-select>
      <pf-switch formControlName="enabled" ariaLabel="Enable nightly job"></pf-switch>
      <pf-checkbox formControlName="view" label="View" [hideLabel]="true"></pf-checkbox>
      <pf-date-picker formControlName="from" placeholder="Select date"></pf-date-picker>
      <pf-search-bar placeholder="Search by name"></pf-search-bar>
    </form>
  `,
})
class LabelLessHostComponent {
  submits = 0;
  enters = 0;
  readonly form = new FormBuilder().group({
    code: [''],
    name: [''],
    ref: ['TXN-1'],
    currency: ['INR' as string | null],
    methods: [['card', 'upi'] as (string | number)[]],
    enabled: [false],
    view: [true],
    from: [''],
  });
  readonly currencies: SelectOption<string>[] = [
    { value: 'INR', label: 'INR' },
    { value: 'USD', label: 'USD' },
  ];
  readonly methods: SelectOption<string>[] = [
    { value: 'card', label: 'Card' },
    { value: 'upi', label: 'UPI' },
  ];
}

describe('pf- form controls without a visible label', () => {
  let fixture: ComponentFixture<LabelLessHostComponent>;
  let host: LabelLessHostComponent;
  let element: HTMLElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(LabelLessHostComponent);
    host = fixture.componentInstance;
    element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });

  function pressEnter(input: HTMLInputElement): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    fixture.detectChanges();
    return event;
  }

  it('name the native control from ariaLabel, else the placeholder, and not with a label', () => {
    expect(element.querySelector('pf-select.currency select')?.getAttribute('aria-label')).toBe(
      'Balance currency',
    );
    expect(element.querySelector('pf-select.status select')?.getAttribute('aria-label')).toBe(
      'All statuses',
    );
    expect(element.querySelector('pf-input.enter input')?.getAttribute('aria-label')).toBe(
      'Add a code',
    );
    expect(element.querySelector('pf-input.plain input')?.hasAttribute('aria-label')).toBe(false);
    expect(element.querySelector('pf-date-picker input')?.getAttribute('aria-label')).toBe(
      'Select date',
    );
    expect(element.querySelector('pf-search-bar input')?.getAttribute('aria-label')).toBe(
      'Search by name',
    );
  });

  it('pf-switch uses ariaLabel instead of the generic name', () => {
    const toggle = element.querySelector('pf-switch button[role="switch"]');
    expect(toggle?.getAttribute('aria-label')).toBe('Enable nightly job');
  });

  it('pf-multi-select names its trigger with ariaLabel and the current selection', () => {
    const trigger = element.querySelector('pf-multi-select .pf-multi__trigger');
    expect(trigger?.getAttribute('aria-label')).toBe('Methods: Card, UPI');
  });

  it('pf-checkbox [hideLabel] keeps the label text for screen readers', () => {
    const label = element.querySelector('pf-checkbox label.pf-checkbox');
    expect(label?.classList.contains('pf-checkbox--label-hidden')).toBe(true);
    expect(label?.querySelector('.pf-checkbox__label')?.textContent).toContain('View');
  });

  it('pf-input [readonly] is marked read-only and keeps its value', () => {
    const box = element.querySelector('pf-input.readonly .pf-input');
    const input = element.querySelector<HTMLInputElement>('pf-input.readonly input')!;
    expect(box?.classList.contains('pf-input--readonly')).toBe(true);
    expect(input.readOnly).toBe(true);
    expect(input.value).toBe('TXN-1');
  });

  it('pf-input with an (enterPressed) listener emits and blocks implicit form submission', () => {
    const event = pressEnter(element.querySelector<HTMLInputElement>('pf-input.enter input')!);
    expect(host.enters).toBe(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('pf-input without an (enterPressed) listener leaves Enter to the form', () => {
    const event = pressEnter(element.querySelector<HTMLInputElement>('pf-input.plain input')!);
    expect(event.defaultPrevented).toBe(false);
    expect(host.enters).toBe(0);
  });

  it('pf-date-picker shows its placeholder while empty and unfocused', () => {
    const placeholder = () => element.querySelector('pf-date-picker .pf-date__placeholder');
    expect(placeholder()?.textContent).toContain('Select date');

    const input = element.querySelector<HTMLInputElement>('pf-date-picker input')!;
    input.dispatchEvent(new Event('focus'));
    fixture.detectChanges();
    expect(placeholder()).toBeNull();

    input.dispatchEvent(new Event('blur'));
    host.form.controls.from.setValue('2026-01-31');
    fixture.detectChanges();
    expect(placeholder()).toBeNull();
  });
});
