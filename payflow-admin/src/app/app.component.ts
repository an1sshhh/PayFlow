import { Component, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs/operators';

import { PfConfirmationDialogComponent } from './shared/components/notification-components/pf-confirmation-dialog/pf-confirmation-dialog.component';
import { PfSnackbarComponent } from './shared/components/notification-components/pf-snackbar/pf-snackbar.component';
import { DialogService } from './shared/services/dialog.service';
import { IdleTimeoutService } from './shared/services/idle-timeout.service';

/**
 * Application root. Hosts the router outlet plus the two global overlays (snackbar and
 * confirmation dialog) so that every page, including the auth pages, can use
 * ToasterService and DialogService without placing anything in its own template.
 *
 * Watches for inactivity on every page outside `/auth` (IdleTimeoutService).
 */
@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, PfSnackbarComponent, PfConfirmationDialogComponent],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss'],
})
export class AppComponent {
  protected readonly dialog = inject(DialogService);
  private readonly idle = inject(IdleTimeoutService);

  constructor() {
    inject(Router)
      .events.pipe(
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        takeUntilDestroyed(inject(DestroyRef)),
      )
      .subscribe((event) => {
        if (isAuthUrl(event.urlAfterRedirects)) {
          this.idle.stop();
        } else {
          this.idle.start();
        }
      });
  }
}

function isAuthUrl(url: string): boolean {
  const path = url.split(/[?#]/)[0];
  return path === '/auth' || path.startsWith('/auth/');
}
