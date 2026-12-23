import { Component, signal } from '@angular/core';

import { PfPageHeaderComponent, PfTab, PfTabsComponent } from '../shared/components';
import { BanksComponent } from './components/banks/banks.component';
import { BinNumbersComponent } from './components/bin-numbers/bin-numbers.component';
import { CreditCardComponent } from './components/credit-card/credit-card.component';
import { UpiComponent } from './components/upi/upi.component';
import { WalletsComponent } from './components/wallets/wallets.component';
import { PaymentMethodTab } from './payment-method.models';

/**
 * Masters > Payment Methods: one page with six tabs (Debit Card, Credit Card, UPI, Wallets,
 * Banks, Bin Numbers Mapping). Each tab loads its own master list.
 */
@Component({
  selector: 'app-payment-method',
  standalone: true,
  imports: [
    PfPageHeaderComponent,
    PfTabsComponent,
    BanksComponent,
    BinNumbersComponent,
    CreditCardComponent,
    UpiComponent,
    WalletsComponent,
  ],
  templateUrl: './payment-method.component.html',
  styleUrls: ['./payment-method.component.scss'],
})
export class PaymentMethodComponent {
  protected readonly tabs: PfTab[] = [
    { id: 'debitcard', label: 'Debit card' },
    { id: 'creditcard', label: 'Credit card' },
    { id: 'upi', label: 'UPI' },
    { id: 'wallets', label: 'Wallets' },
    { id: 'banks', label: 'Banks' },
    { id: 'bin-map', label: 'BIN mapping' },
  ];

  protected readonly activeTab = signal<PaymentMethodTab>('debitcard');

  protected onTabChange(id: string): void {
    if (this.tabs.some((tab) => tab.id === id)) {
      this.activeTab.set(id as PaymentMethodTab);
    }
  }
}
