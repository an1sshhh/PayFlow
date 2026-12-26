import { Routes } from '@angular/router';

export const BLOCKLISTS_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./blocklists.component').then(c => c.BlocklistsComponent)
  },
];
