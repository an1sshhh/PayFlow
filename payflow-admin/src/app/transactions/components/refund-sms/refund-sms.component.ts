import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  model,
  output,
} from '@angular/core';

import {
  IconName,
  PfButtonComponent,
  PfIconComponent,
  PfModalComponent,
} from '../../../shared/components';
import { RefundResult, TransactionsService } from '../../transactions.service';

const TONE_ICONS: Record<RefundResult['tone'], IconName> = {
  success: 'check-circle',
  info: 'clock',
  warning: 'alert-triangle',
};

/**
 * Refund result popup, stacked over the 'Refund Amount' form. It shows every outcome (processed,
 * pending, failed, refused, unavailable) and closes only with 'Close', which also closes the form.
 */
@Component({
  selector: 'app-refund-sms',
  standalone: true,
  imports: [PfButtonComponent, PfIconComponent, PfModalComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './refund-sms.component.html',
  styleUrls: ['./refund-sms.component.scss'],
})
export class RefundSmsComponent {
  private readonly service = inject(TransactionsService);

  readonly open = model<boolean>(false);
  readonly result = input<RefundResult | null>(null);
  /** 'Close' was clicked: close every refund dialog and reload. */
  readonly closeAll = output<void>();

  protected readonly icon = computed<IconName>(() => TONE_ICONS[this.result()?.tone ?? 'info']);
  protected readonly amountLabel = computed(() => {
    const result = this.result();
    return result ? this.service.refundAmountLabel(result) : '';
  });

  protected close(): void {
    this.open.set(false);
    this.closeAll.emit();
  }
}
