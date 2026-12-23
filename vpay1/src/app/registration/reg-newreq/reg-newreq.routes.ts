import { Routes } from '@angular/router';

/** /registration/newreq - the parent route in app.routes.ts checks MENU_PERMISSIONS.registrationNewRequests. */
export const REG_NEWREQ_ROUTES: Routes = [
  {
    path: '',
    title: 'New registration requests - PayFlow',
    loadComponent: () => import('./reg-newreq.component').then((c) => c.RegNewreqComponent),
  },
];
