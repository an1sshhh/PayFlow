import { Component, DestroyRef, OnChanges, SimpleChanges, computed, inject, input, output, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfEmptyStateComponent,
  PfSpinnerComponent,
  PfTab,
  PfTabsComponent,
} from '../../../../shared/components';
import { ToasterService } from '../../../../shared/services';
import { apiErrorMessage, isApiPending } from '../../../../shared/utils';
import { RegistrationDetail, RegistrationRow } from '../../reg-newreq.models';
import { RegNewreqService } from '../../reg-newreq.service';
import { AboutCompanyComponent } from '../about-company/about-company.component';
import { BankAccountComponent } from '../bank-account/bank-account.component';
import { ContactDetailsComponent } from '../contact-details/contact-details.component';
import { DocumentsVerificationComponent } from '../documents-verification/documents-verification.component';
import { GstDetailsComponent } from '../gst-details/gst-details.component';
import { ProfileComponent } from '../profile/profile.component';

export type RegistrationTab = 'profile' | 'documents' | 'bank' | 'gst' | 'about' | 'contacts';

/** "View Registration Request" modal body: the registration's details in six tabs. */
@Component({
  selector: 'app-edit-reg-newreq',
  standalone: true,
  imports: [
    AboutCompanyComponent,
    BankAccountComponent,
    ContactDetailsComponent,
    DocumentsVerificationComponent,
    GstDetailsComponent,
    ProfileComponent,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfEmptyStateComponent,
    PfSpinnerComponent,
    PfTabsComponent,
  ],
  templateUrl: './edit-reg-newreq.component.html',
  styleUrls: ['./edit-reg-newreq.component.scss'],
})
export class EditRegNewreqComponent implements OnChanges {
  readonly registrationId = input.required<string>();
  /** The list row: shown when the full record cannot be loaded. */
  readonly registration = input<RegistrationRow | null>(null);
  readonly cancelled = output<void>();

  private readonly service = inject(RegNewreqService);
  private readonly toaster = inject(ToasterService);

  protected readonly tabs: PfTab[] = [
    { id: 'profile', label: 'Profile' },
    { id: 'documents', label: 'Documents' },
    { id: 'bank', label: 'Bank account' },
    { id: 'gst', label: 'GST details' },
    { id: 'about', label: 'About the company' },
    { id: 'contacts', label: 'Contact persons' },
  ];

  protected readonly activeTab = signal<string>('profile');
  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly detail = signal<RegistrationDetail | null>(null);
  /** The loaded record, or (once loading is over) the list row's fields. */
  protected readonly shown = computed<RegistrationDetail | null>(() => {
    const detail = this.detail();
    if (detail || this.loading()) return detail;
    const row = this.registration();
    return row
      ? {
          _id: row.id,
          name: row.name,
          company_name: row.companyName,
          email: row.email,
          email_id: row.email,
          phone: row.phone,
          phone_number: row.phone,
          approver_status: row.approverStatus,
        }
      : null;
  });

  private detailSubscription: Subscription | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.detailSubscription?.unsubscribe());
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['registrationId']) {
      this.activeTab.set('profile');
      this.load(this.registrationId());
    }
  }

  protected cancel(): void {
    this.cancelled.emit();
  }

  private load(id: string): void {
    this.detailSubscription?.unsubscribe();
    this.detail.set(null);
    this.apiPending.set(false);
    this.loading.set(true);
    this.detailSubscription = this.service
      .details(id)
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (detail) => this.detail.set(detail),
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to load registration details. Please try again.'));
        },
      });
  }
}
