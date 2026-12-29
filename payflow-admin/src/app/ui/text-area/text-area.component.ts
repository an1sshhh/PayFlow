import { NgClass, NgStyle } from '@angular/common';
import { ChangeDetectionStrategy, Component, Input, forwardRef, input, output, signal } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { PfFieldRef } from '../field/field-ref';
import { PfFieldShellComponent } from '../field/field-shell.component';

/**
 * Multi-line text field.
 *
 *   <pf-text-area label="Note" [rows]="4" [(ngModel)]="note" />
 */
@Component({
  selector: 'pf-text-area',
  standalone: true,
  imports: [NgClass, NgStyle, PfFieldShellComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './text-area.component.html',
  styleUrl: './text-area.component.scss',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => PfTextAreaComponent), multi: true }],
})
export class PfTextAreaComponent implements ControlValueAccessor {
  readonly label = input<string>('');
  readonly placeholder = input<string>('');
  readonly rows = input<number>(3);
  /**
   * Does not stop typing, as before. Angular's own [maxlength] validator reads the same
   * binding, and the page shows the message.
   */
  readonly maxlength = input<number | null>(null);
  readonly readonly = input<boolean>(false);
  readonly required = input<boolean>(false);
  readonly errorMessage = input<string>('');
  /** Grows with the text while the person types. */
  readonly autoResize = input<boolean>(false);
  readonly inputStyles = input<Record<string, string>>({});
  readonly labelStyles = input<Record<string, string>>({});
  readonly inputClass = input<string>('');
  readonly labelClass = input<string>('');
  readonly autocomplete = input<string>('off');
  readonly width = input<string>('350px');

  // Pages bind these names.
  /* eslint-disable @angular-eslint/no-output-native */
  readonly focus = output<Event>();
  readonly blur = output<Event>();
  readonly keyup = output<KeyboardEvent>();
  readonly keydown = output<KeyboardEvent>();
  /* eslint-enable @angular-eslint/no-output-native */
  readonly inputChange = output<string>();
  readonly valueChange = output<string>();
  readonly textareaResize = output<{ height: number; scrollHeight: number }>();

  private readonly isDisabled = signal(false);
  protected readonly value = signal('');

  @Input()
  get disabled(): boolean {
    return this.isDisabled();
  }
  set disabled(disabled: boolean) {
    this.isDisabled.set(disabled);
  }

  protected readonly field = new PfFieldRef('text-area', this.label, this.errorMessage);

  private onChange: (value: string) => void = () => undefined;
  private onTouched: () => void = () => undefined;

  protected onInput(event: Event): void {
    const target = event.target as HTMLTextAreaElement;
    this.value.set(target.value);
    this.onChange(target.value);
    this.valueChange.emit(target.value);
    this.inputChange.emit(target.value);
    if (this.autoResize()) this.fit(target);
  }

  protected onBlur(event: Event): void {
    this.onTouched();
    this.blur.emit(event);
  }

  writeValue(value: string | null | undefined): void {
    this.value.set(value || '');
  }

  registerOnChange(fn: (value: string) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.isDisabled.set(isDisabled);
  }

  private fit(target: HTMLTextAreaElement): void {
    target.style.height = 'auto';
    target.style.height = `${target.scrollHeight}px`;
    this.textareaResize.emit({ height: target.offsetHeight, scrollHeight: target.scrollHeight });
  }
}
