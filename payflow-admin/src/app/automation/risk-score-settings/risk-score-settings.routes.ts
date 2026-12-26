import { Routes } from '@angular/router';

export const RISK_SCORE_SETTINGS_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./risk-score-settings.component').then(c => c.RiskScoreSettingsComponent)
  },
];
