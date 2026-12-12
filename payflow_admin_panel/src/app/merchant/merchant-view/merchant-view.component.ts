import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { finalize } from 'rxjs/operators';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfDrawerComponent,
  PfListViewComponent,
  PfNotificationBannerComponent,
  PfTextAreaComponent,
} from '../../shared/components';
import { Merchant, MerchantStatus } from '../../shared/models';
import { ApiService, DialogService, ToasterService, UserService } from '../../shared/services';
import { MerchantService } from '../merchant.service';

/** Merchant detail drawer: profile, settings summary, status change and context switch. */
@Component({
  selector: 'app-merchant-view',
  standalone: true,
  imports: [
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfDrawerComponent,
    PfListViewComponent,
    PfNotificationBannerComponent,
    PfTextAreaComponent,
  ],
  templateUrl: './merchant-view.component.html',
  styleUrls: ['./merchant-view.component.scss'],
})
export class MerchantViewComponent {
  private readonly service = inject(MerchantService);
  private readonly userService = inject(UserService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);

  readonly open = model<boolean>(false);
  readonly merchantId = input<string | null>(null);
  readonly changed = output<Merchant>();
  readonly switchTo = output<Merchant>();

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly merchant = signal<Merchant | null>(null);
  protected readonly reason = signal('');
  protected readonly updating = signal(false);

  protected readonly profileItems = computed(() => {
    const merchant = this.merchant();
    return merchant ? this.service.profileItems(merchant) : [];
  });
  protected readonly settingsItems = computed(() => {
    const merchant = this.merchant();
    return merchant ? this.service.settingsItems(merchant) : [];
  });
  protected readonly isCurrentContext = computed(
    () => !!this.merchant() && this.merchant()?.id === this.userService.selectedMerchantId(),
  );

  constructor() {
    effect(() => {
      const open = this.open();
      const id = this.merchantId();
      untracked(() => {
        if (open && id) {
          this.load(id);
        }
      });
    });
  }

  protected load(id: string | null = this.merchantId()): void {
    if (!id) {
      return;
    }
    this.loading.set(true);
    this.loadError.set(null);
    this.reason.set('');
    if (this.merchant()?.id !== id) {
      this.merchant.set(null);
    }
    this.service
      .get(id)
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => this.merchant.set(response.data),
        error: (error: unknown) => this.loadError.set(ApiService.toApiError(error).message),
      });
  }

  protected work(): void {
    const merchant = this.merchant();
    if (merchant) {
      this.open.set(false);
      this.switchTo.emit(merchant);
    }
  }

  protected async setStatus(status: MerchantStatus): Promise<void> {
    const merchant = this.merchant();
    if (!merchant) {
      return;
    }
    const suspend = status === 'SUSPENDED';
    const confirmed = await this.dialog.confirm({
      title: `${suspend ? 'Suspend' : 'Activate'} ${merchant.name}`,
      message: suspend
        ? 'Its users are signed out and its API keys stop working at once.'
        : 'Its users can sign in again and its API keys work again.',
      confirmLabel: suspend ? 'Suspend merchant' : 'Activate merchant',
      tone: suspend ? 'warning' : 'primary',
    });
    if (!confirmed) {
      return;
    }
    this.updating.set(true);
    this.service
      .setStatus(merchant.id, status, this.reason().trim() || undefined)
      .pipe(finalize(() => this.updating.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || `${merchant.name} updated`);
          this.merchant.set({ ...response.data, settings: merchant.settings });
          this.reason.set('');
          this.changed.emit(response.data);
        },
      });
  }
}
