import { Routes } from '@angular/router';

/** /txn-user-agent-logs - the parent route in app.routes.ts checks MENU_PERMISSIONS.userAgentLogs. */
export const TXN_USER_AGENT_LOGS_ROUTES: Routes = [
  {
    path: '',
    title: 'User-agent logs - PayFlow',
    loadComponent: () => import('./txn-user-agent-logs.component').then((c) => c.TxnUserAgentLogsComponent),
  },
];
