import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * `pf-figure-cell`s divided by hairlines: three beside each other, two on tablets, one on phones. The
 * cells must be its direct children.
 */
@Component({
  selector: 'pf-figure-grid',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<ng-content />',
  styleUrl: './figure-grid.component.scss',
})
export class PfFigureGridComponent {}
