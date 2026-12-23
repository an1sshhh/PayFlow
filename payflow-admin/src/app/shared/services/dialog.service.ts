import { Injectable, signal } from '@angular/core';

import { IconName } from '../components/ui-components/pf-icon/pf-icon.component';

export type DialogTone = 'primary' | 'warning';

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** `warning` for destructive or irreversible actions (revoke, delete, suspend). */
  tone?: DialogTone;
  icon?: IconName;
}

export interface DialogRequest {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  tone: DialogTone;
  icon: IconName;
}

/**
 * Confirmation dialogs without template code. The root component renders the dialog.
 *
 *   const confirmed = await this.dialog.confirm({
 *     title: 'Revoke API key', message: 'Requests using this key will fail at once.',
 *     confirmLabel: 'Revoke', tone: 'warning',
 *   });
 *   if (!confirmed) return;
 */
@Injectable({ providedIn: 'root' })
export class DialogService {
  private readonly request = signal<DialogRequest | null>(null);
  private resolver: ((confirmed: boolean) => void) | null = null;

  /** The dialog on screen, or null. Read by the root component. */
  readonly state = this.request.asReadonly();

  confirm(options: ConfirmOptions): Promise<boolean> {
    // Only one dialog at a time: an unanswered one counts as cancelled.
    this.resolve(false);

    const tone = options.tone ?? 'primary';
    this.request.set({
      title: options.title,
      message: options.message,
      confirmLabel: options.confirmLabel ?? 'Confirm',
      cancelLabel: options.cancelLabel ?? 'Cancel',
      tone,
      icon: options.icon ?? (tone === 'warning' ? 'alert-triangle' : 'help-circle'),
    });
    return new Promise<boolean>((resolve) => {
      this.resolver = resolve;
    });
  }

  /** Called by the root component when the user answers. */
  resolve(confirmed: boolean): void {
    const resolver = this.resolver;
    this.resolver = null;
    this.request.set(null);
    if (resolver) {
      resolver(confirmed);
    }
  }
}
