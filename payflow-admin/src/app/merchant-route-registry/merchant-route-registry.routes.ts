import { Routes } from '@angular/router';

/** /merchant-route-registry - the parent route in app.routes.ts checks MENU_PERMISSIONS.merchantRoutes. */
export const MERCHANT_ROUTE_REGISTRY_ROUTES: Routes = [
  {
    path: '',
    title: 'Merchant routes - PayFlow',
    loadComponent: () => import('./merchant-route-registry.component').then((c) => c.MerchantRouteRegistryComponent),
  },
];
