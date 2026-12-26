import { Routes } from '@angular/router';
import { SftpSchedulerComponent } from './sftp-scheduler.component';

export const SFTP_SCHEDULER_ROUTES: Routes = [
  {
    path: '',
    component: SftpSchedulerComponent,
    data: {
      title: 'SFTP Scheduler',
      breadcrumb: 'SFTP Scheduler'
    }
  }
];
