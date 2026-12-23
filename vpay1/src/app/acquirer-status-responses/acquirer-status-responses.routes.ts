import { Routes } from '@angular/router';

/** /acquirer-status-responses - the parent route in app.routes.ts checks MENU_PERMISSIONS.acquirerStatusResponses. */
export const ACQUIRER_STATUS_RESPONSES_ROUTES: Routes = [
  {
    path: '',
    title: 'Acquirer status responses - PayFlow',
    loadComponent: () => import('./acquirer-status-responses.component').then((c) => c.AcquirerStatusResponsesComponent),
  },
];
