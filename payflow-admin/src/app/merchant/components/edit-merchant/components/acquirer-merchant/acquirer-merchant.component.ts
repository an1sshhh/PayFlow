import { Component, computed, input, output, signal } from '@angular/core';

import { PfButtonComponent, PfTab, PfTabsComponent } from '../../../../../shared/components';
import { Merchant } from '../../../../../shared/models';
import { TestBookingModalComponent } from '../test-booking-modal/test-booking-modal.component';
import { MerchantAcquirersComponent } from './merchant-acquirers/merchant-acquirers.component';
import { QrMappingComponent } from './qr-mapping/qr-mapping.component';

/**
 * ACQUIRERS tab: Acquirers (the merchant's acquirer entries, saved from the block itself, so the
 * page footer is hidden here) and QR Mapping, plus Test Booking.
 */
@Component({
  selector: 'app-acquirer-merchant',
  standalone: true,
  imports: [
    PfButtonComponent,
    PfTabsComponent,
    MerchantAcquirersComponent,
    QrMappingComponent,
    TestBookingModalComponent,
  ],
  templateUrl: './acquirer-merchant.component.html',
  styleUrls: ['./acquirer-merchant.component.scss'],
})
export class AcquirerMerchantComponent {
  readonly merchant = input.required<Merchant>();
  readonly readOnly = input<boolean>(false);
  /** The merchant with refreshed settings after the payments switch was saved. */
  readonly changed = output<Merchant>();

  protected readonly payTabs: PfTab[] = [
    { id: 'merchant-acquirers', label: 'Acquirers' },
    { id: 'qr', label: 'QR mapping' },
  ];
  protected readonly payTab = signal<string>('merchant-acquirers');
  protected readonly testBookingOpen = signal(false);
  /** As in the reference: Test Booking is offered to users who can edit the merchant. */
  protected readonly canTestBooking = computed(() => !this.readOnly());

  protected testBooking(): void {
    this.testBookingOpen.set(true);
  }
}
