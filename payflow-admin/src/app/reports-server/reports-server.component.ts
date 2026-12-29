import { Component } from '@angular/core';

import { RouterModule } from '@angular/router';

@Component({
  selector: 'app-reports-server',
  standalone: true,
  imports: [RouterModule],
  template: `<router-outlet />`,
})
export class ReportsServerComponent {}
