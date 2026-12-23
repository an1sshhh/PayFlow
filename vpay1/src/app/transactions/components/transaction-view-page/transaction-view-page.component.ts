import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription, finalize } from 'rxjs';

import {
  BreadcrumbItem,
  PfButtonComponent,
  PfCardComponent,
  PfEmptyStateComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
} from '../../../shared/components';
import { PaymentDetail } from '../../../shared/models';
import { ApiService } from '../../../shared/services';
import { TransactionsService } from '../../transactions.service';
import { TransactionViewComponent } from '../transaction-view/transaction-view.component';

/**
 * /transactions/pageview/:paymentId - the transaction view on its own page (deep links from
 * Refunds, the dashboard and the test payment result). A payment that does not exist (404)
 * shows a 'Transaction not found' state with a way back to the list.
 */
@Component({
  selector: 'app-transaction-view-page',
  standalone: true,
  imports: [
    PfButtonComponent,
    PfCardComponent,
    PfEmptyStateComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    TransactionViewComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './transaction-view-page.component.html',
  styleUrls: ['./transaction-view-page.component.scss'],
})
export class TransactionViewPageComponent implements OnInit {
  private readonly service = inject(TransactionsService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly paymentId = signal('');
  protected readonly payment = signal<PaymentDetail | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  /** The API answered 404: no payment with this id (for the active merchant). */
  protected readonly notFound = signal(false);

  protected readonly breadcrumbs = computed<BreadcrumbItem[]>(() => [
    { label: 'Transactions', link: '/transactions' },
    { label: this.paymentId() },
  ]);

  /** The detail request in flight; a new id or 'Try again' cancels it. */
  private request: Subscription | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => this.request?.unsubscribe());
  }

  ngOnInit(): void {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      this.paymentId.set(params.get('paymentId') ?? '');
      this.payment.set(null);
      this.load();
    });
  }

  protected load(): void {
    // Only the latest request may fill the page: a slower earlier response is dropped.
    this.request?.unsubscribe();
    this.request = null;
    const id = this.paymentId();
    if (!id) {
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    this.error.set(null);
    this.notFound.set(false);
    this.request = this.service
      .detail(id, { skipErrorToast: true })
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (detail) => this.payment.set(detail),
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          this.payment.set(null);
          if (apiError.status === 404) {
            this.notFound.set(true);
          } else {
            const reference = apiError.requestId ? ` Request id ${apiError.requestId}.` : '';
            this.error.set(`${apiError.message}${reference}`);
          }
        },
      });
  }

  protected backToList(): void {
    void this.router.navigate(['/transactions']);
  }
}
