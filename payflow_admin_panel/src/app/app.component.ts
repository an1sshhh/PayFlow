import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

import { PfConfirmationDialogComponent } from './shared/components/notification-components/pf-confirmation-dialog/pf-confirmation-dialog.component';
import { PfSnackbarComponent } from './shared/components/notification-components/pf-snackbar/pf-snackbar.component';
import { DialogService } from './shared/services/dialog.service';

/**
 * Application root. Hosts the router outlet plus the two global overlays (snackbar and
 * confirmation dialog) so that every page, including the auth pages, can use
 * ToasterService and DialogService without placing anything in its own template.
 */
@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, PfSnackbarComponent, PfConfirmationDialogComponent],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss'],
})
export class AppComponent {
  constructor(protected readonly dialog: DialogService) {}
}
