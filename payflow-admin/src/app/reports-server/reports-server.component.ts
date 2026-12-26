import { Component } from '@angular/core';

import { RouterModule } from '@angular/router';

@Component({
  selector: 'app-reports-server',
  standalone: true,
  imports: [RouterModule],
  template: `
    <div class="reports-server-container">
      <router-outlet></router-outlet>
    </div>
  `,
  styles: [`
    .reports-server-container {
      /* Container without tabs */
    }
  `]
})
export class ReportsServerComponent {}
