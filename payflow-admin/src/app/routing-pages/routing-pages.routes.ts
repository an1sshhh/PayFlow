import { Routes } from '@angular/router';

/** /routing-pages - the parent route in app.routes.ts checks MENU_PERMISSIONS.routingPages. */
export const ROUTING_PAGES_ROUTES: Routes = [
  {
    path: '',
    title: 'Routing pages - PayFlow',
    loadComponent: () => import('./routing-pages.component').then((c) => c.RoutingPagesComponent),
  },
];
