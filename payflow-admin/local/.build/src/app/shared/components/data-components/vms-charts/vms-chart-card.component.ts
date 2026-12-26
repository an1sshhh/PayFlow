import { Component, Inject, PLATFORM_ID, input, output, ChangeDetectionStrategy } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { NgxEchartsModule, NGX_ECHARTS_CONFIG } from 'ngx-echarts';
import type { EChartsOption } from 'echarts';

export interface ChartAction {
  icon: string;
  tooltip: string;
  action: string;
}

export interface FilterOption {
  label: string;
  value: string;
  active?: boolean;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-chart-card',
  standalone: true,
  imports: [NgxEchartsModule],
  providers: [
    {
      provide: NGX_ECHARTS_CONFIG,
      useFactory: () => ({ 
        echarts: () => import('echarts')
      })
    }
  ],
  templateUrl: './vms-chart-card.component.html',
  styleUrls: ['./vms-chart-card.component.scss']
})
export class VmsChartCardComponent {
  readonly title = input<string>('');
  readonly subtitle = input<string>('');
  readonly chartOptions = input<EChartsOption>({});
  readonly actions = input<ChartAction[]>([]);
  readonly filters = input<FilterOption[]>([]);
  readonly showRefresh = input<boolean>(true);
  readonly showExpand = input<boolean>(true);
  readonly showMore = input<boolean>(true);
  readonly loading = input<boolean>(false);
  readonly height = input<string>('300px');
  readonly fullWidth = input<boolean>(false);

  readonly actionClick = output<string>();
  readonly filterChange = output<string>();
  readonly refresh = output<void>();

  isBrowser: boolean;

  constructor(@Inject(PLATFORM_ID) private readonly platformId: Object) { 
    this.isBrowser = isPlatformBrowser(this.platformId);
  }

  onActionClick(action: string): void {
    this.actionClick.emit(action);
  }

  onFilterClick(filter: FilterOption): void {
    // Update active state
    this.filters().forEach(f => f.active = false);
    filter.active = true;
    this.filterChange.emit(filter.value);
  }

  onRefresh(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.refresh.emit();
  }
}
