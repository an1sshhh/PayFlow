import { Routes } from '@angular/router';

/** /email_template - the parent route in app.routes.ts checks MENU_PERMISSIONS.emailTemplate. */
export const EMAIL_TEMPLATE_ROUTES: Routes = [
  {
    path: '',
    title: 'Email template configuration - PayFlow',
    loadComponent: () => import('./email-template.component').then((c) => c.EmailTemplateComponent),
  },
];
