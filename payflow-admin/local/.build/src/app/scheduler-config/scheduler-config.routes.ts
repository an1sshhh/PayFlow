import {Routes} from '@angular/router';

export const SCHEDULER_ROUTE: Routes = [
  { path: '', loadComponent: () => import('./scheduler-config.component').then(m => m.SchedulerConfigComponent) }
];