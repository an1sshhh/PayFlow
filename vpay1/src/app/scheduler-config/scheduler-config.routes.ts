import { Routes } from '@angular/router';

/** /scheduler-config - the parent route in app.routes.ts checks MENU_PERMISSIONS.schedulerConfig. */
export const SCHEDULER_CONFIG_ROUTES: Routes = [
  {
    path: '',
    title: 'Scheduler configuration - PayFlow',
    loadComponent: () => import('./scheduler-config.component').then((c) => c.SchedulerConfigComponent),
  },
];
