import { Routes } from '@angular/router';

export const WHITELABEL_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./whitelabel.component').then(c => c.WhitelabelComponent)
  },
  {
    path: 'create',
    loadComponent: () => import('./components/edit-whitelabel/edit-whitelabel.component').then(c => c.EditWhitelabelComponent)
  },
  {
    path: 'view/:id',
    loadComponent: () => import('./components/edit-whitelabel/edit-whitelabel.component').then(c => c.EditWhitelabelComponent)
  },
  {
    path: 'edit/:id',
    loadComponent: () => import('./components/edit-whitelabel/edit-whitelabel.component').then(c => c.EditWhitelabelComponent)
  }
];
