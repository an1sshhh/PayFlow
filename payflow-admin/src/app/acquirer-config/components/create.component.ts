import { Component } from '@angular/core';

import { RouterModule } from '@angular/router';

@Component({
  selector: 'app-create-acquirer',
  standalone: true,
  imports: [RouterModule],
  template: `
           <router-outlet></router-outlet>
  `
})
export class createAcqComponent { } // NOSONAR
