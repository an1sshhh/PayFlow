import { Routes } from '@angular/router';

export const STATUS_CODES_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./status-codes.component').then(c => c.StatusCodesComponent)
  }
];
