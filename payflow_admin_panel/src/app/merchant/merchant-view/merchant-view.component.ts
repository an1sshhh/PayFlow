import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { finalize } from 'rxjs/operators';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfDrawerComponent,
  PfListViewComponent,
  PfNotificationBannerComponent,
  PfTableColumn,
  PfTableComponent,
  PfTextAreaComponent,
} from '../../shared/components';
import { Merchant, MerchantCredentials, MerchantStatus, RegeneratedCredentials, User } from '../../shared/models';
import { DatePipe } from '../../shared/pipes';
import { ApiService, DialogService, ToasterService, UserService } from '../../shared/services';
import { UserFormComponent } from '../../user-management/user-form/user-form.component';
import { MerchantService } from '../merchant.service';
import { SecretRevealComponent } from '../secret-reveal/secret-reveal.component';

/** Merchant detail drawer: profile, settings summary, status change and context switch. */
@Component({
  selector: 'app-merchant-view',
  standalone: true,
  imports: [
    DatePipe,
    SecretRevealComponent,
    UserFormComponent,
    PfTableComponent,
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

  protected readonly credentials = signal<MerchantCredentials | null>(null);
  protected readonly credentialsLoading = signal(false);
  protected readonly credentialsError = signal<string | null>(null);
  /** The regenerated secret, shown once; cleared on the next load or when the drawer closes. */
  protected readonly newSecret = signal<RegeneratedCredentials | null>(null);
  protected readonly regenerating = signal(false);

  protected readonly users = signal<User[]>([]);
  protected readonly usersLoading = signal(false);
  protected readonly usersError = signal<string | null>(null);
  protected readonly userFormOpen = signal(false);
  protected readonly userColumns: PfTableColumn<User>[] = [
    { key: 'name', label: 'User' },
    { key: 'email', label: 'Email', hideOn: 'mobile' },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'user' },
    { key: 'lastLoginAt', label: 'Last sign-in', type: 'date', hideOn: 'tablet' },
  ];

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
        } else if (!open) {
          this.newSecret.set(null);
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
      this.credentials.set(null);
      this.users.set([]);
    }
    this.newSecret.set(null);
    this.loadCredentials(id);
    this.loadUsers(id);
    this.service
      .get(id)
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => this.merchant.set(response.data),
        error: (error: unknown) => this.loadError.set(ApiService.toApiError(error).message),
      });
  }

  protected loadCredentials(id: string | null = this.merchantId()): void {
    if (!id) {
      return;
    }
    this.credentialsLoading.set(true);
    this.credentialsError.set(null);
    this.service
      .getCredentials(id)
      .pipe(finalize(() => this.credentialsLoading.set(false)))
      .subscribe({
        next: (credentials) => this.credentials.set(credentials),
        error: (error: unknown) => this.credentialsError.set(ApiService.toApiError(error).message),
      });
  }

  protected loadUsers(id: string | null = this.merchantId()): void {
    if (!id) {
      return;
    }
    this.usersLoading.set(true);
    this.usersError.set(null);
    this.service
      .listUsers(id)
      .pipe(finalize(() => this.usersLoading.set(false)))
      .subscribe({
        next: (users) => this.users.set(users),
        error: (error: unknown) => {
          this.users.set([]);
          this.usersError.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected async regenerate(): Promise<void> {
    const merchant = this.merchant();
    if (!merchant) {
      return;
    }
    const confirmed = await this.dialog.confirm({
      title: `Regenerate the secret of ${merchant.name}`,
      message:
        'The current secret stops working immediately. Every integration using it fails until it is given the new secret.',
      confirmLabel: 'Regenerate secret',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    this.regenerating.set(true);
    this.service
      .regenerateCredentials(merchant.id)
      .pipe(finalize(() => this.regenerating.set(false)))
      .subscribe({
        next: (regenerated) => {
          this.toaster.success('Secret regenerated');
          this.newSecret.set(regenerated);
          this.credentials.update((current) =>
            current
              ? {
                  ...current,
                  prefix: regenerated.prefix,
                  last4: regenerated.last4,
                  createdAt: regenerated.createdAt,
                  lastUsedAt: null,
                }
              : current,
          );
        },
      });
  }

  protected addUser(): void {
    this.userFormOpen.set(true);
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
