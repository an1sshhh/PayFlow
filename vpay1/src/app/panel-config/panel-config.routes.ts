import { Routes } from '@angular/router';

/** /panel-config - the parent route in app.routes.ts checks MENU_PERMISSIONS.panelConfig. */
export const PANEL_CONFIG_ROUTES: Routes = [
  {
    path: '',
    title: 'Panel configuration - PayFlow',
    loadComponent: () => import('./panel-config.component').then((c) => c.PanelConfigComponent),
  },
];
