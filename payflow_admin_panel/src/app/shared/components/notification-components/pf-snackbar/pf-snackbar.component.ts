import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { ToastType, ToasterService } from '../../../services/toaster.service';
import { PfIconComponent, IconName } from '../../ui-components/pf-icon/pf-icon.component';

const ICONS: Record<ToastType, IconName> = {
  success: 'check-circle',
  info: 'info',
  warning: 'alert-triangle',
  error: 'alert-circle',
};

/**
 * Renders the toasts of ToasterService. Exactly one instance lives in the root component;
 * pages call `toaster.success(...)` / `toaster.error(...)` and never place this themselves.
 * Failures are amber (never red).
 */
@Component({
  selector: 'pf-snackbar',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-snackbar.component.html',
  styleUrls: ['./pf-snackbar.component.scss'],
})
export class PfSnackbarComponent {
  protected readonly toaster = inject(ToasterService);
  protected readonly icons = ICONS;
}
