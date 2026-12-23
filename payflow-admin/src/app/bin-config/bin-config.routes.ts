import { Routes } from '@angular/router';

/** /bin-config - the parent route in app.routes.ts checks MENU_PERMISSIONS.binConfig. */
export const BIN_CONFIG_ROUTES: Routes = [
  {
    path: '',
    title: 'BIN configuration - PayFlow',
    loadComponent: () => import('./bin-config.component').then((c) => c.BinConfigComponent),
  },
];
