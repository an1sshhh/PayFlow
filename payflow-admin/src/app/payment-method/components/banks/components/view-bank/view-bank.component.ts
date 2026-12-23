import { Component, computed, input, output, signal } from '@angular/core';

import {
  PfButtonComponent,
  PfIconComponent,
  PfListItem,
  PfListViewComponent,
} from '../../../../../shared/components';
import { MethodRow } from '../../../../payment-method.models';

/** Read-only details of a bank: code, name, popular, status and logo (object URL from the list). */
@Component({
  selector: 'app-view-bank',
  standalone: true,
  imports: [PfButtonComponent, PfIconComponent, PfListViewComponent],
  templateUrl: './view-bank.component.html',
  styleUrls: ['./view-bank.component.scss'],
})
export class ViewBankComponent {
  readonly bank = input.required<MethodRow>();
  /** Object URL of the stored logo, empty when there is none (or it is still loading). */
  readonly logoUrl = input<string>('');
  readonly closed = output<void>();

  protected readonly logoFailed = signal(false);

  protected readonly items = computed<PfListItem[]>(() => {
    const bank = this.bank();
    return [
      { label: 'Bank code', value: bank.code, type: 'code', copyable: true },
      { label: 'Bank name', value: bank.name },
      { label: 'Popular', value: bank.popularLabel },
      { label: 'Status', value: bank.statusLabel },
    ];
  });
}
