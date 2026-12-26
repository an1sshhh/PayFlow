import { Component, OnInit, inject, ChangeDetectorRef, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, NgForm } from '@angular/forms';
import { VmsCardComponent } from '../shared/components/layout-components/vms-card/vms-card.component';
import { TableColumn, VmsTableComponent } from '../shared/components/data-components/vms-table/vms-table.component';
import { ApiService } from '../shared/services/api.service';

import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';


@Component({
  selector: 'app-scheduler-config',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    VmsCardComponent,
    VmsTableComponent,
    VmsPaginationComponent
  ],
  templateUrl: './scheduler-config.component.html',
  styleUrl: './scheduler-config.component.scss'
})
export class SchedulerConfigComponent implements OnInit {

  readonly form = viewChild.required<NgForm>('form');

  model: any;
  scheduler: any = {};



  columns: TableColumn[] = [
    { key: "createdAt", label: "Started At" },
    { key: "finishedIn", label: "Finished In" },
    { key: "orders", label: "No of Orders" },
    { key: "status", label: "Status" }
  ];

  data: any[] = [];
  items: any[] = [];

  paginator = {
    page: 0,
    pageSize: 10,
    total: 100
  };

  isLoading = true;
  activeTabId = 1;

  initdone = false;

  filtermodel = {
    "model": "webhook",
    "filters": {} as any,
    "sortby": "_id",
    "page": 0,
    "pagesize": 10,
    "sortdirection": -1,
    "fields": []
  };

  filters = {
    interval: "",
    status: "",
    name: ""
  };

  private readonly apiService = inject(ApiService);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  ngOnInit(): void {
    this.filterdata();
    this.simpleAccessService.getData("Configurations", "Scheduler Configuration").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
  }

  filterdata(): void {
    this.filtermodel.filters = {};

    // Apply filters
    if (this.filters.status !== "") {
      this.filtermodel.filters["status"] = this.filters.status;
    }
    if (this.filters.interval !== "") {
      this.filtermodel.filters["interval"] = this.filters.interval;
    }
    if (this.filters.name !== "") {
      this.filtermodel.filters["name"] = { $regex: this.filters.name, $options: 'i' };
    }

    this.apiService.post('/base/filter', this.filtermodel).subscribe({
      next: (res: any) => {

        this.initdone = true;
        this.isLoading = false;
        this.items = res.items ?? res.data?.items ?? [];
        this.data = this.items;
        this.paginator.total = res.total ?? res.data?.total ?? 0;
        this.cd.detectChanges();
      },
      error: (err) => {
        console.error('Filter data error:', err);
        this.isLoading = false;
        this.items = [];
        this.data = [];
        this.cd.detectChanges();
      }
    });
  }



  edit(id: number): void { } // NOSONAR


  getTime(created: any, updated: any): string {
    const time = (new Date(updated).getTime() - new Date(created).getTime());
    return (time / 1000) + ' Sec';
  }

  // Handle pagination click event
  onPageClick(pageEvent: any): void {


    // Update paginator based on the event structure
    if (pageEvent.page !== undefined) {
      this.paginator.page = pageEvent.page;
    }

    if (pageEvent.pageSize !== undefined) {
      this.paginator.pageSize = pageEvent.pageSize;
    }

    // Reload data with new pagination
    this.filterdata();
  }



  // Format status for display
  getStatusClass(status: string): string {
    switch (status?.toLowerCase()) {
      case 'running':
        return 'badge badge-success';
      case 'stopped':
        return 'badge badge-danger';
      case 'pending':
        return 'badge badge-warning';
      case 'completed':
        return 'badge badge-info';
      case 'failed':
        return 'badge badge-danger';
      default:
        return 'badge badge-secondary';
    }
  }

  // Format finished time
  formatFinishedTime(finishedIn: any): string {
    if (!finishedIn) return 'N/A';

    if (typeof finishedIn === 'number') {
      if (finishedIn > 1000) {
        return `${(finishedIn / 1000).toFixed(2)}s`;
      }
      return `${finishedIn}ms`;
    }

    return finishedIn.toString();
  }

  // Get action buttons - only Edit now
  getActionButtons(item: any): any[] {
    const buttons = [];

    // Only show Edit button
    buttons.push({ label: 'Edit', action: 'edit', class: 'btn-primary' });

    return buttons;
  }

  onAction(action: string, item: any): void {
    if (action === 'edit') {
      this.edit(item.id ?? item._id);
    } else { // NOSONAR
      // NOSONAR - handle other actions if needed
    }
  }
}

