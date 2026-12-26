import { Routes } from '@angular/router';

export const MIS_CONFIG_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./mis-config.component').then(c => c.MisConfigComponent)
  },
  {
    path: 'add',
    loadComponent: () => import('./components/mis-config-form/mis-config-form.component').then(c => c.MisConfigFormComponent)
  },
  {
    path: 'edit/:id',
    loadComponent: () => import('./components/mis-config-form/mis-config-form.component').then(c => c.MisConfigFormComponent)
  },
  {
    path: 'copy/:id',
    loadComponent: () => import('./components/mis-config-form/mis-config-form.component').then(c => c.MisConfigFormComponent)
  }
];