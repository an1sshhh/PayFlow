import { Routes } from '@angular/router';
import { leaveGuard } from './components/edit-merchant/leave.guard';

export const MERCHANTROUTE: Routes = [
  {
    path: '',
    loadComponent: () => import('./merchant.component').then(m => m.MerchantComponent)
  },
  {
    path: 'create',
    loadComponent: () => import('./components/create-merchant/create-merchant.component').then(m => m.CreateMerchantComponent)
  },
  {
    path: 'edit/:id',
    canDeactivate: [leaveGuard],
    loadComponent: () => import('./components/edit-merchant/edit-merchant.component').then(m => m.EditMerchantComponent)
  },
  {
    path: 'view/:id',
    canDeactivate: [leaveGuard],
    loadComponent: () => import('./components/edit-merchant/edit-merchant.component').then(m => m.EditMerchantComponent)
  },
   {
    path: 'smart-routing-rule/create',
    loadComponent: () => import('./components/edit-merchant/components/smart-routing-rule/components/edit-smart-routing-rule/edit-smart-routing-rule.component').then(m => m.EditSmartRoutingRuleComponent)
  },
  {
    path: 'smart-routing-rule/edit/:id',
    loadComponent: () => import('./components/edit-merchant/components/smart-routing-rule/components/edit-smart-routing-rule/edit-smart-routing-rule.component').then(m => m.EditSmartRoutingRuleComponent)
  }
];
