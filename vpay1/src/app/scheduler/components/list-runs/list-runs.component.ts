import { Component, computed, effect, input, signal, untracked } from '@angular/core';

import {
  BadgeTone,
  PfBadgeComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfTableExpandDirective,
} from '../../../shared/components';
import { PageChangeEvent } from '../../../shared/models';
import { paginateRows } from '../../../shared/utils';
import {
  SCHEDULER_PAGE_SIZE,
  SCHEDULER_PAGE_SIZE_OPTIONS,
  SchedulerRunRow,
  SchedulerRunStepRow,
  runStatusLabel,
  runStatusTone,
} from '../../scheduler.models';

/** Runs of one job (newest first), each expandable into its steps. Paged in memory. */
@Component({
  selector: 'app-list-runs',
  standalone: true,
  imports: [PfBadgeComponent, PfTableCellDirective, PfTableComponent, PfTableExpandDirective],
  templateUrl: './list-runs.component.html',
  styleUrls: ['./list-runs.component.scss'],
})
export class ListRunsComponent {
  readonly runData = input<readonly SchedulerRunRow[]>([]);
  readonly loading = input<boolean>(false);

  protected readonly pageSizeOptions = SCHEDULER_PAGE_SIZE_OPTIONS;
  protected readonly page = signal(1);
  protected readonly limit = signal(SCHEDULER_PAGE_SIZE);
  protected readonly current = computed(() =>
    paginateRows(this.runData(), this.page(), this.limit()),
  );
  protected readonly rows = computed(() => this.current().rows);

  protected readonly columns: PfTableColumn<SchedulerRunRow>[] = [
    { key: 'jobId', label: 'Job ID', mono: true },
    { key: 'runNumber', label: 'Run', type: 'number', align: 'right' },
    { key: 'triggeredBy', label: 'Triggered by' },
    { key: 'triggerNote', label: 'Trigger note', hideOn: 'tablet' },
    { key: 'finalStatus', label: 'Status' },
    { key: 'attempt', label: 'Attempt', type: 'number', align: 'right', hideOn: 'mobile' },
    { key: 'startedAt', label: 'Started at', type: 'date', dateFormat: 'precise' },
    { key: 'completedAt', label: 'Completed at', type: 'date', dateFormat: 'precise', hideOn: 'mobile' },
    { key: 'durationMs', label: 'Duration (ms)', type: 'number', align: 'right', hideOn: 'mobile' },
    { key: 'createdAt', label: 'Created at', type: 'date', dateFormat: 'precise', hideOn: 'tablet' },
    { key: 'updatedAt', label: 'Updated at', type: 'date', dateFormat: 'precise', hideOn: 'tablet' },
  ];

  protected readonly stepColumns: PfTableColumn<SchedulerRunStepRow>[] = [
    { key: 'stepName', label: 'Step name' },
    { key: 'status', label: 'Status' },
    { key: 'output', label: 'Details' },
    { key: 'error', label: 'Error' },
  ];

  constructor() {
    // New runs (another job) start on page 1.
    effect(() => {
      this.runData();
      untracked(() => this.page.set(1));
    });
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
  }

  protected statusLabel(status: string): string {
    return runStatusLabel(status);
  }

  protected statusTone(status: string): BadgeTone {
    return runStatusTone(status);
  }
}
