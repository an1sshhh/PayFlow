import { NgClass, NgStyle } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input, computed, forwardRef, input, output, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { PfFieldRef } from '../field/field-ref';

/**
 * On/off setting.
 *
 *   <pf-switch label="Allow refund" [(ngModel)]="allowRefund" />
 *   <pf-switch [checked]="locked" (change)="onLockChange($event)" />
 *
 * `change` fires once per flip and always carries a boolean.
 */
@Component({
  selector: 'pf-switch',
  standalone: true,
  imports: [NgClass, NgStyle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './switch.component.html',
  styleUrl: './switch.component.scss',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => PfSwitchComponent), multi: true }],
})
export class PfSwitchComponent implements ControlValueAccessor {
  readonly label = input<string>('');
  /** With offLabel, replaces the label and follows the state. */
  readonly onLabel = input<string>('');
  readonly offLabel = input<string>('');
  readonly hint = input<string>('');
  readonly readonly = input<boolean>(false);
  readonly required = input<boolean>(false);
  readonly formControlName = input<string>('');
  readonly color = input<string>('');
  /** 'status' and 'downtime' are green while on, for "active" and "up". */
  readonly colorMode = input<'default' | 'status' | 'downtime'>('default');
  readonly size = input<'small' | 'medium' | 'large'>('medium');
  readonly labelPosition = input<'left' | 'right' | 'top'>('right');
  readonly inputClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly inputStyles = input<Record<string, string>>({});
  readonly labelStyles = input<Record<string, string>>({});

  // eslint-disable-next-line @angular-eslint/no-output-native -- pages bind this name
  readonly change = output<boolean>();

  private readonly isChecked = signal(false);
  private readonly isDisabled = signal(false);

  @Input()
  get checked(): boolean {
    return this.isChecked();
  }
  set checked(checked: boolean) {
    this.isChecked.set(checked);
  }

  @Input()
  get disabled(): boolean {
    return this.isDisabled();
  }
  set disabled(disabled: boolean) {
    this.isDisabled.set(disabled);
  }

  protected readonly shownLabel = computed(() => {
    if (this.onLabel() && this.offLabel()) return this.isChecked() ? this.onLabel() : this.offLabel();
    return this.label();
  });
  protected readonly field = new PfFieldRef('switch', this.shownLabel);

  private onChange: (checked: boolean) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  protected onNativeChange(event: Event): void {
    // The native event would bubble to the page's (change) as a second call with an Event.
    event.stopPropagation();
    const checked = (event.target as HTMLInputElement).checked;
    this.isChecked.set(checked);
    this.onChange(checked);
    this.onTouched();
    this.change.emit(checked);
  }

  writeValue(checked: boolean): void {
    this.isChecked.set(checked);
  }

  registerOnChange(fn: (checked: boolean) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.isDisabled.set(isDisabled);
  }
}
