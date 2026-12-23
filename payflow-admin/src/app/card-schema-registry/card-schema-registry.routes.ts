import { Routes } from '@angular/router';

/** /card-schema-registry - the parent route in app.routes.ts checks MENU_PERMISSIONS.cardSchemaRegistry. */
export const CARD_SCHEMA_REGISTRY_ROUTES: Routes = [
  {
    path: '',
    title: 'Card schema registry - PayFlow',
    loadComponent: () => import('./card-schema-registry.component').then((c) => c.CardSchemaRegistryComponent),
  },
];
