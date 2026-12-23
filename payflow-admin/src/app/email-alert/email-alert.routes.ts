import { Routes } from '@angular/router';

/** /email-alert - the parent route in app.routes.ts checks MENU_PERMISSIONS.emailAlert. */
export const EMAIL_ALERT_ROUTES: Routes = [
  {
    path: '',
    title: 'Email alert configuration - PayFlow',
    loadComponent: () => import('./email-alert.component').then((c) => c.EmailAlertComponent),
  },
];
