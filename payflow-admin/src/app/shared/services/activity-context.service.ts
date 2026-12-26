import { Injectable } from '@angular/core';

/**
 * Holds the friendly label of the admin page the user is currently on, set once
 * per navigation by AppComponent. The AuthInterceptor stamps this onto every
 * mutating request (header `x-activity-page`) so the backend audit trail can
 * attribute the activity to the page the user actually used — reliable even
 * when several pages share one backend endpoint (e.g. the card-token pages and
 * profile all POST to /user_management/create).
 *
 * Intentionally dependency-free so the interceptor can inject it without a DI
 * cycle through ApiService/HttpClient.
 */
@Injectable({ providedIn: 'root' })
export class ActivityContextService {
  private pageLabel = '';

  setPageLabel(label: string): void {
    this.pageLabel = label || '';
  }

  getPageLabel(): string {
    return this.pageLabel;
  }
}
