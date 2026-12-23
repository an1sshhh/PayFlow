import {
  Component,
  ElementRef,
  HostListener,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

import { environment } from '../../../environments/environment';
import { ProfileComponent } from '../../profile/profile.component';
import { ProfileTab, initialsOf } from '../../profile/profile.service';
import {
  PfSelectComponent,
  PfSelectValue,
} from '../../shared/components/forms-components/pf-select/pf-select.component';
import { PfModalComponent } from '../../shared/components/layout-components/pf-modal/pf-modal.component';
import { PfBadgeComponent } from '../../shared/components/ui-components/pf-badge/pf-badge.component';
import { PfIconComponent } from '../../shared/components/ui-components/pf-icon/pf-icon.component';
import { PfSpinnerComponent } from '../../shared/components/ui-components/pf-spinner/pf-spinner.component';
import { ROLE_LABELS } from '../../shared/models/auth.model';
import { AuthService } from '../../shared/services/auth.service';
import { UserService } from '../../shared/services/user.service';
import { formatDisplayDateTime } from '../../shared/utils/date.util';

/**
 * Top bar: menu toggle and greeting on the left; merchant context (a selector for staff, the
 * merchant name for merchant users), the test-mode marker and the profile menu (View profile,
 * Sign out, last login, version) on the right. View profile opens Profile settings in a modal.
 */
@Component({
  selector: 'app-topbar',
  standalone: true,
  imports: [
    PfBadgeComponent,
    PfIconComponent,
    PfModalComponent,
    PfSelectComponent,
    PfSpinnerComponent,
    ProfileComponent,
  ],
  templateUrl: './topbar.component.html',
  styleUrls: ['./topbar.component.scss'],
})
export class TopbarComponent {
  /** True below desktop: the menu button opens the off-canvas sidebar. */
  readonly menuOpen = input<boolean>(false);
  readonly menuToggled = output<void>();

  protected readonly userService = inject(UserService);
  private readonly auth = inject(AuthService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly appVersion = environment.appVersion;
  protected readonly userMenuOpen = signal(false);
  protected readonly profileOpen = signal(false);
  protected readonly profileTab = signal<ProfileTab>('personal');
  protected readonly signingOut = signal(false);

  protected readonly user = this.userService.user;
  protected readonly roleLabel = computed(() => {
    const role = this.userService.role();
    return role ? ROLE_LABELS[role] : '';
  });
  protected readonly initials = computed(() => initialsOf(this.user()?.name));
  /** The app-wide display format ("22 Dec 2026, 12:20"); 'First login' before any sign-in. */
  protected readonly lastLogin = computed(() =>
    formatDisplayDateTime(this.user()?.lastLoginAt, 'First login'),
  );

  protected onMerchantChange(value: PfSelectValue): void {
    this.userService.selectMerchant(typeof value === 'string' && value ? value : null);
  }

  protected toggleUserMenu(): void {
    this.userMenuOpen.update((open) => !open);
  }

  protected viewProfile(): void {
    this.userMenuOpen.set(false);
    this.profileTab.set('personal');
    this.profileOpen.set(true);
  }

  /** The profile may have changed the name: reload the session so the header shows it. */
  protected onProfileClosed(): void {
    if (this.auth.isAuthenticated()) {
      this.auth.loadProfile().subscribe({ error: () => undefined });
    }
  }

  protected signOut(): void {
    this.userMenuOpen.set(false);
    this.signingOut.set(true);
    this.auth.logout().subscribe({ complete: () => this.signingOut.set(false) });
  }

  @HostListener('document:click', ['$event'])
  protected onDocumentClick(event: MouseEvent): void {
    if (
      this.userMenuOpen() &&
      !this.host.nativeElement.querySelector('.topbar__user')?.contains(event.target as Node)
    ) {
      this.userMenuOpen.set(false);
    }
  }

  @HostListener('document:keydown.escape')
  protected onEscape(): void {
    this.userMenuOpen.set(false);
  }
}
