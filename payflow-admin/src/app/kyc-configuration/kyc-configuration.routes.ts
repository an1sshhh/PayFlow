import { Routes } from '@angular/router';

/** /kyc-configuration - the parent route in app.routes.ts checks MENU_PERMISSIONS.kycConfig. */
export const KYC_CONFIGURATION_ROUTES: Routes = [
  {
    path: '',
    title: 'KYC configuration - PayFlow',
    loadComponent: () => import('./kyc-configuration.component').then((c) => c.KycConfigurationComponent),
  },
];
