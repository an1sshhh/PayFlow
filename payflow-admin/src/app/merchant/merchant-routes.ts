import { Routes } from '@angular/router';

/**
 * /merchant-route/... : Merchant Management > Merchant List and its sub-pages. The parent route
 * in app.routes.ts already checks MENU_PERMISSIONS.merchants; `view/:id` is the read-only page.
 */
export const MERCHANT_ROUTES: Routes = [
  {
    path: '',
    title: 'Merchant list - PayFlow',
    loadComponent: () => import('./merchant.component').then((c) => c.MerchantComponent),
  },
  {
    path: 'create',
    title: 'Create merchant - PayFlow',
    loadComponent: () =>
      import('./components/create-merchant/create-merchant.component').then(
        (c) => c.CreateMerchantComponent,
      ),
  },
  {
    path: 'edit/:id',
    title: 'Edit merchant - PayFlow',
    data: { mode: 'edit' },
    loadComponent: () =>
      import('./components/edit-merchant/edit-merchant.component').then(
        (c) => c.EditMerchantComponent,
      ),
  },
  {
    path: 'view/:id',
    title: 'View merchant - PayFlow',
    data: { mode: 'view' },
    loadComponent: () =>
      import('./components/edit-merchant/edit-merchant.component').then(
        (c) => c.EditMerchantComponent,
      ),
  },
  {
    path: 'smart-routing-rule/create',
    title: 'New routing rule - PayFlow',
    loadComponent: () =>
      import('./components/edit-merchant/components/smart-routing-rule/components/edit-smart-routing-rule/edit-smart-routing-rule.component').then(
        (c) => c.EditSmartRoutingRuleComponent,
      ),
  },
  {
    path: 'smart-routing-rule/edit/:id',
    title: 'Edit routing rule - PayFlow',
    loadComponent: () =>
      import('./components/edit-merchant/components/smart-routing-rule/components/edit-smart-routing-rule/edit-smart-routing-rule.component').then(
        (c) => c.EditSmartRoutingRuleComponent,
      ),
  },
];
