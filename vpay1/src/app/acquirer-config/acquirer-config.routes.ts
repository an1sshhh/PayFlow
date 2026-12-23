import { Routes } from '@angular/router';

/**
 * /acquirer-config (Configurations > Acquirer Configuration). The parent route in app.routes.ts
 * checks MENU_PERMISSIONS.acquirerConfig; /gateway-config redirects here.
 */
export const ACQUIRER_CONFIG_ROUTES: Routes = [
  {
    path: '',
    title: 'Acquirer configuration - PayFlow',
    loadComponent: () =>
      import('./acquirer-config.component').then((c) => c.AcquirerConfigComponent),
  },
];
