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

import {
  PfSelectComponent,
  PfSelectValue,
} from '../../shared/components/forms-components/pf-select/pf-select.component';
import { PfBadgeComponent } from '../../shared/components/ui-components/pf-badge/pf-badge.component';
import { PfIconComponent } from '../../shared/components/ui-components/pf-icon/pf-icon.component';
import { ROLE_LABELS } from '../../shared/models/auth.model';
import { AuthService } from '../../shared/services/auth.service';
import { UserService } from '../../shared/services/user.service';
import { ChangePasswordComponent } from './change-password/change-password.component';

/**
 * Top bar: menu toggle, merchant context (a selector for platform admins, the merchant name
 * for everybody else) and the user menu (change password, sign out).
 */
@Component({
  selector: 'app-topbar',
  standalone: true,
  imports: [ChangePasswordComponent, PfBadgeComponent, PfIconComponent, PfSelectComponent],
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

  protected readonly userMenuOpen = signal(false);
  protected readonly changePasswordOpen = signal(false);
  protected readonly signingOut = signal(false);

  protected readonly user = this.userService.user;
  protected readonly roleLabel = computed(() => {
    const role = this.userService.role();
    return role ? ROLE_LABELS[role] : '';
  });
  protected readonly initials = computed(() => {
    const name = this.user()?.name ?? '';
    const parts = name.trim().split(/\s+/).filter(Boolean);
    const letters =
      parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] ?? '?').slice(0, 2);
    return letters.toUpperCase();
  });

  protected onMerchantChange(value: PfSelectValue): void {
    this.userService.selectMerchant(typeof value === 'string' && value ? value : null);
  }

  protected toggleUserMenu(): void {
    this.userMenuOpen.update((open) => !open);
  }

  protected openChangePassword(): void {
    this.userMenuOpen.set(false);
    this.changePasswordOpen.set(true);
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

  @HostListener('keydown.escape')
  protected onEscape(): void {
    this.userMenuOpen.set(false);
  }
}
