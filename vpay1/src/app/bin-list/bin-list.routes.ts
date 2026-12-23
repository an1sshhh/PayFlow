import { Routes } from '@angular/router';

/** /bin-list - the parent route in app.routes.ts checks MENU_PERMISSIONS.binList. */
export const BIN_LIST_ROUTES: Routes = [
  {
    path: '',
    title: 'BIN list - PayFlow',
    loadComponent: () => import('./bin-list.component').then((c) => c.BinListComponent),
  },
];
