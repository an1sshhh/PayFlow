import { Component } from '@angular/core';
import { MainLayoutComponent } from '../../layouts/main-layout.component';

/** Route shell for signed-in pages. */
@Component({
  selector: 'app-layout',
  standalone: true,
  imports: [MainLayoutComponent],
  template: '<app-main-layout />',
})
export class LayoutComponent {}
