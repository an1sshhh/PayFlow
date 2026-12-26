import { Injectable, inject } from '@angular/core';
import { catchError } from 'rxjs/operators';
import { of } from 'rxjs';
import { ApiService } from './api.service';

/**
 * Emits one "View" audit entry per admin-page navigation via the backend
 * beacon (POST /base/activity/view). Best-effort and fully non-blocking:
 * consecutive navigations to the same URL are de-duped and any error is
 * swallowed so page-view logging can never disrupt the UI.
 */
@Injectable({ providedIn: 'root' })
export class ActivityLogService {
  private readonly api = inject(ApiService);
  private lastLoggedUrl = '';

  logPageView(parentLabel: string, childLabel: string, url: string): void {
    if (!url || url === this.lastLoggedUrl) {
      return;
    }
    this.lastLoggedUrl = url;

    this.api
      .post('base/activity/view', { parentLabel, childLabel, url })
      .pipe(catchError(() => of(null)))
      .subscribe();
  }

  /**
   * Emits one "Export" audit entry per client-side export (CSV generated in
   * the browser via Blob download never hits an export endpoint, so the backend
   * activityAudit middleware can't capture it). The page label is stamped onto
   * the request automatically by the AuthInterceptor (x-activity-page header).
   * Best-effort and fully non-blocking: any error is swallowed so export
   * logging can never disrupt the UI.
   */
  logExport(payload: {
    module_name?: string;
    module_label?: string;
    action_description?: string;
    module_id?: string;
    merchant_id?: string;
    merchant_name?: string;
    record_count?: number;
    file_name?: string;
  }): void {
    this.api
      .post('base/activity/export', payload)
      .pipe(catchError(() => of(null)))
      .subscribe();
  }
}
