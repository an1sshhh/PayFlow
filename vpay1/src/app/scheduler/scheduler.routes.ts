import { Routes } from '@angular/router';

/** /configurations/scheduler - the parent route in app.routes.ts checks MENU_PERMISSIONS.configScheduler. */
export const SCHEDULER_ROUTES: Routes = [
  {
    path: '',
    title: 'Scheduler - PayFlow',
    loadComponent: () => import('./scheduler.component').then((c) => c.SchedulerComponent),
  },
];
