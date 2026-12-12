import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { MainLayoutComponent } from '../../layouts/main-layout.component';
import { UserService } from '../services/user.service';

/**
 * Component of the protected route (`canActivate: [AuthGuard]` in app.routes.ts): the
 * application frame around every signed-in page.
 *
 * When a platform admin switches merchant in the top bar, the page outlet is re-created, so
 * the current page loads its data again for the new scope (AuthInterceptor sends the new
 * `X-Merchant-Id`). Pages therefore never have to listen for merchant changes themselves.
 */
@Component({
  selector: 'app-layout',
  standalone: true,
  imports: [RouterOutlet, MainLayoutComponent],
  templateUrl: './layout.component.html',
  styleUrls: ['./layout.component.scss'],
})
export class LayoutComponent implements OnInit {
  private readonly userService = inject(UserService);

  private readonly scopeKey = computed(
    () => this.userService.activeMerchantId() ?? 'all-merchants',
  );
  protected readonly outletVisible = signal(true);
  private renderedScope: string | null = null;
  private remountTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    effect(() => {
      const scope = this.scopeKey();
      if (this.renderedScope !== null && scope !== this.renderedScope) {
        untracked(() => this.remountOutlet());
      }
      this.renderedScope = scope;
    });
    inject(DestroyRef).onDestroy(() => {
      if (this.remountTimer !== null) {
        clearTimeout(this.remountTimer);
      }
    });
  }

  ngOnInit(): void {
    if (this.userService.isStaff()) {
      this.userService.loadMerchants().subscribe();
    }
  }

  /** Destroys the routed page and activates it again on the next tick. */
  private remountOutlet(): void {
    this.outletVisible.set(false);
    if (this.remountTimer !== null) {
      clearTimeout(this.remountTimer);
    }
    this.remountTimer = setTimeout(() => {
      this.remountTimer = null;
      this.outletVisible.set(true);
    });
  }
}
