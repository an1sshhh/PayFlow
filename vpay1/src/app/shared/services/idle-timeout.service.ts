import { DOCUMENT } from '@angular/common';
import { Injectable, NgZone, inject } from '@angular/core';

import { environment } from '../../../environments/environment';
import { AuthService } from './auth.service';

const ACTIVITY_EVENTS = ['click', 'mousemove', 'keydown', 'scroll', 'touchstart'] as const;

/**
 * Signs the user out after `environment.idleTimeoutMinutes` without input and shows
 * `/auth/login?reason=expired`. AppComponent starts it on every page outside `/auth` and stops
 * it on the auth pages. The listeners run outside the Angular zone, so input does not trigger
 * change detection.
 */
@Injectable({ providedIn: 'root' })
export class IdleTimeoutService {
  private readonly zone = inject(NgZone);
  private readonly auth = inject(AuthService);
  private readonly document = inject(DOCUMENT);

  private readonly idleMs = Math.max(1, environment.idleTimeoutMinutes) * 60 * 1000;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watching = false;
  private readonly onActivity = (): void => this.resetTimer();

  get isWatching(): boolean {
    return this.watching;
  }

  start(): void {
    if (this.watching) {
      return;
    }
    this.watching = true;
    this.zone.runOutsideAngular(() => {
      const target = this.document.defaultView;
      for (const name of ACTIVITY_EVENTS) {
        target?.addEventListener(name, this.onActivity, { passive: true, capture: true });
      }
    });
    this.resetTimer();
  }

  stop(): void {
    if (!this.watching) {
      return;
    }
    this.watching = false;
    this.clearTimer();
    const target = this.document.defaultView;
    for (const name of ACTIVITY_EVENTS) {
      target?.removeEventListener(name, this.onActivity, { capture: true });
    }
  }

  private resetTimer(): void {
    if (!this.watching) {
      return;
    }
    this.clearTimer();
    this.zone.runOutsideAngular(() => {
      this.timer = setTimeout(() => this.zone.run(() => this.expire()), this.idleMs);
    });
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private expire(): void {
    this.stop();
    this.auth.logout('expired').subscribe();
  }
}
