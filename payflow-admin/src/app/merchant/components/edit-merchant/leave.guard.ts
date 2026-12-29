import { CanDeactivateFn } from '@angular/router';

/**
 * Asks before unsaved changes are lost. Moving between the places of the page itself does not come here,
 * and signing out, also by itself after a while, is never held up.
 */
export const leaveGuard: CanDeactivateFn<{ canLeave(): boolean | Promise<boolean> }> = (page, _route, _state, next) =>
  next.url.startsWith('/auth/') || (page?.canLeave?.() ?? true);
