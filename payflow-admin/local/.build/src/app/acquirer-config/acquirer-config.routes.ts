import { Routes } from '@angular/router';

export const ACQUIRER_CONFIG_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./acquirer-config.component').then(c => c.AcquirerConfigComponent)
  },

];
