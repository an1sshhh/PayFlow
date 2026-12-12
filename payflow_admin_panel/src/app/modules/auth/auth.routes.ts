import { Routes } from '@angular/router';

import { guestGuard } from '../../shared/guards/guest.guard';

export const AUTH_ROUTES: Routes = [
  { path: '', redirectTo: 'login', pathMatch: 'full' },
  {
    path: 'login',
    canActivate: [guestGuard],
    title: 'Sign in - PayFlow',
    loadComponent: () => import('./login/login.component').then((c) => c.LoginComponent),
  },
  {
    path: 'register',
    canActivate: [guestGuard],
    title: 'Create a merchant account - PayFlow',
    loadComponent: () => import('./register/register.component').then((c) => c.RegisterComponent),
  },
];
