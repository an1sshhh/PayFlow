import { Injectable, NgZone, ApplicationRef } from '@angular/core';
import { AuthService } from './auth.service';
import { environment } from '../../../environments/environment';

@Injectable({
    providedIn: 'root'
})
export class IdleTimeoutService {
    private timeout: any;
    // Fall back to 15 minutes (PCI DSS 8.2.8) if an environment file omits IdleTimeout.
    private readonly idleTime = ((environment as { IdleTimeout?: number }).IdleTimeout || 15) * 60 * 1000;
    private isWatching = false;

    constructor(
        private readonly ngZone: NgZone,
        private readonly authService: AuthService,
        private readonly appRef: ApplicationRef
    ) { }

    startWatching(): void {
        if (this.isWatching) return;
        this.isWatching = true;
        this.addEventListeners();
        this.resetTimer();
    }

    stopWatching(): void {
        clearTimeout(this.timeout);
        this.isWatching = false;
    }

    private addEventListeners(): void {
        const events = ['click', 'mousemove', 'keypress', 'scroll', 'touchstart'];
        events.forEach(evt => window.addEventListener(evt, this.resetTimer.bind(this)));
    }

    private removeEventListeners(): void {
        const events = ['click', 'mousemove', 'keypress', 'scroll', 'touchstart'];
        events.forEach(evt => window.removeEventListener(evt, this.resetTimer.bind(this)));
    }

    private resetTimer(): void {
        if (!this.isWatching) return;
        clearTimeout(this.timeout);
        this.ngZone.runOutsideAngular(() => {
            this.timeout = setTimeout(() => this.ngZone.run(() => this.logout()), this.idleTime);
        });
    }

    private logout(): void {
        this.stopWatching();
        this.removeEventListeners();
        localStorage.setItem('sessionExpired', 'true');
        this.authService.logout().finally(() => {
            this.cleanUiAndDestroyRoutes();
            window.location.href = '/auth/login';
        });
    }

    private cleanUiAndDestroyRoutes(): void {
        try {
            const selectors = [
                '.modal-backdrop',
                '.cdk-overlay-container',
                '.dropdown-menu.show',
                '.tooltip',
                '.popover',
                '.offcanvas-backdrop'
            ];
            selectors.forEach(sel => document.querySelectorAll(sel).forEach(el => el.remove()));

            document.body.classList.remove('modal-open');
            document.body.style.overflow = '';
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();

            this.appRef.tick();
        } catch (err) {
            console.log('Cleanup failed:', err);
        }
    }

}
