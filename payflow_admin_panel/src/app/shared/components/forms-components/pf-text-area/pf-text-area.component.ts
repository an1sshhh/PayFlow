import { Component, computed, input } from '@angular/core';

import { PfValidationMessageComponent } from '../pf-validation-message/pf-validation-message.component';
import { PfControlBase } from '../pf-control.base';

/**
 * Multi-line text input with an optional character counter.
 *
 *   <pf-text-area formControlName="reason" label="Reason" [rows]="3" [maxLength]="500"></pf-text-area>
 */
@Component({
  selector: 'pf-text-area',
  standalone: true,
  imports: [PfValidationMessageComponent],
  templateUrl: './pf-text-area.component.html',
  styleUrls: ['./pf-text-area.component.scss'],
})
export class PfTextAreaComponent extends PfControlBase<string> {
  readonly rows = input<number>(4);
  readonly maxLength = input<number | null>(null);
  readonly showCount = input<boolean>(true);
  readonly monospace = input<boolean>(false);
  readonly resize = input<'vertical' | 'none'>('vertical');

  protected readonly count = computed(() => (this.current() ?? '').length);

  protected emptyValue(): string {
    return '';
  }

  protected onInput(event: Event): void {
    this.updateValue((event.target as HTMLTextAreaElement).value);
  }

  protected onBlur(): void {
    this.markTouched();
  }
}
