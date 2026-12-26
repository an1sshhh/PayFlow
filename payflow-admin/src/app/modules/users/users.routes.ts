import { Routes } from '@angular/router';

export const USERS_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./users.component').then(m => m.UsersComponent),
    children: [
      {
        path: 'list',
        loadComponent: () => import('./list-user/list-user.component').then(m => m.ListUserComponent)
      },
      {
        path: 'list_event',
        loadComponent: () => import('./list-event/list-event.component').then(m => m.ListEventComponent)
      },
      {
        path: 'create',
        loadComponent: () => import('./create-user/create-user.component').then(m => m.CreateUserComponent)
      },
      {
        path: 'view/:id',
        loadComponent: () => import('./view-user/view-user.component').then(m => m.ViewUserComponent)
      },
      {
        path: '',
        redirectTo: 'list',
        pathMatch: 'full'
      }
    ]
  }
];
