import { Component, viewChild } from '@angular/core';
import { PfButtonComponent, PfTabsComponent } from '../ui';
import { BanksComponent } from './components/banks/banks.component';
import { CreditCardComponent } from './components/credit-card/credit-card.component';
import { UpiComponent } from './components/upi/upi.component';
import { WalletsComponent } from './components/wallets/wallets.component';

@Component({
  selector: 'app-payment-method',
  imports: [PfButtonComponent, PfTabsComponent, CreditCardComponent, UpiComponent, WalletsComponent, BanksComponent],
  templateUrl: './payment-method.component.html',
  styleUrl: './payment-method.component.scss',
})
export class PaymentMethodComponent {
  readonly tabs = [
    { label: 'Debit card', add: 'Add debit card' },
    { label: 'Credit card', add: 'Add credit card' },
    { label: 'UPI', add: 'Add UPI provider' },
    { label: 'Wallets', add: 'Add wallet' },
    { label: 'Banks', add: 'Add bank' },
  ];
  activeTabIndex = 0;

  // Only the open tab's list exists.
  protected readonly cards = viewChild(CreditCardComponent);
  private readonly upi = viewChild(UpiComponent);
  private readonly wallets = viewChild(WalletsComponent);
  private readonly banks = viewChild(BanksComponent);

  /** The open list checks the permission and shows its own form. */
  add(): void {
    (this.cards() ?? this.upi() ?? this.wallets() ?? this.banks())?.add_new();
  }
}
