import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { PfFigureCellComponent, PfFigureGridComponent, PfFlowChartComponent } from '../../../../ui/data';
import { DashboardMiniChartComponent } from '../dashboard-mini-chart/dashboard-mini-chart.component';
import { TrendPoint } from '../dashboard-trend/dashboard-trend.component';
import { DashboardFigures, countText } from './dashboard-figures.model';

/** The six figures the dashboard leads with, each with one small chart. */
@Component({
  selector: 'app-dashboard-figures',
  standalone: true,
  imports: [PfFigureCellComponent, PfFigureGridComponent, PfFlowChartComponent, DashboardMiniChartComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-figures.component.html',
  styleUrl: './dashboard-figures.component.scss',
})
export class DashboardFiguresComponent {
  /** Null while the first answer is on its way. */
  readonly figures = input.required<DashboardFigures | null>();
  readonly points = input<TrendPoint[]>([]);
  readonly granularity = input<'hour' | 'day'>('day');

  /** A section below, and an hour or day in it. */
  readonly go = output<{ section: string; bucket?: string }>();

  protected readonly count = countText;
  protected readonly sum = (tiles: { grow: number }[]): number => tiles.reduce((total, t) => total + t.grow, 0);
}
