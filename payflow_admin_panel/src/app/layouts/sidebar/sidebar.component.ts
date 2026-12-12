import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';

import { PfIconComponent } from '../../shared/components/ui-components/pf-icon/pf-icon.component';
import { UserService } from '../../shared/services/user.service';
import { MENU, MenuGroup } from './menu.config';

/**
 * Grouped navigation. Shows only the pages the signed-in role may view; collapses to an
 * icon rail on desktop and becomes an off-canvas panel below desktop (handled by
 * MainLayoutComponent).
 */
@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [RouterLink, RouterLinkActive, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './sidebar.component.html',
  styleUrls: ['./sidebar.component.scss'],
})
export class SidebarComponent {
  readonly collapsed = input<boolean>(false);
  /** Emits when a link is followed (the mobile panel closes). */
  readonly navigated = output<void>();
  readonly collapseToggled = output<void>();

  private readonly userService = inject(UserService);

  protected readonly groups = computed<MenuGroup[]>(() => {
    // Read the permissions signal so the menu updates when the session changes.
    this.userService.permissions();
    return MENU.map((group) => ({
      label: group.label,
      items: group.items.filter((item) => this.userService.canViewPage(item.permission)),
    })).filter((group) => group.items.length > 0);
  });
}
