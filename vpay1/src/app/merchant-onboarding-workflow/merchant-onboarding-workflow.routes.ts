import { Routes } from '@angular/router';

/** /merchant-onboarding-flow - the parent route in app.routes.ts checks MENU_PERMISSIONS.merchantOnboardingWorkflow. */
export const MERCHANT_ONBOARDING_WORKFLOW_ROUTES: Routes = [
  {
    path: '',
    title: 'Merchant onboarding workflow - PayFlow',
    loadComponent: () => import('./merchant-onboarding-workflow.component').then((c) => c.MerchantOnboardingWorkflowComponent),
  },
];
