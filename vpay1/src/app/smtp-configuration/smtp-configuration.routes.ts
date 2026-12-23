import { Routes } from '@angular/router';

/** /smtp-config - the parent route in app.routes.ts checks MENU_PERMISSIONS.smtpConfig. */
export const SMTP_CONFIGURATION_ROUTES: Routes = [
  {
    path: '',
    title: 'SMTP configuration - PayFlow',
    loadComponent: () => import('./smtp-configuration.component').then((c) => c.SmtpConfigurationComponent),
  },
];
