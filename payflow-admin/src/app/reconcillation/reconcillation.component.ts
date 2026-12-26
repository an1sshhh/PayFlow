
import { Component, OnInit, OnDestroy, ChangeDetectorRef, inject, viewChild } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { VmsDatePickerComponent } from '../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsCheckboxComponent } from '../shared/components/forms-components/vms-checkbox/vms-checkbox.component';
import { ApiService } from '../shared/services/api.service';
import { VmsSelectComponent } from '../shared/components/forms-components/vms-select/vms-select.component';
import { VmsFieldGroupComponent } from '../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { firstValueFrom, Subject, takeUntil } from 'rxjs';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent } from '../shared/components/data-components/vms-table/vms-table.component';
import * as moment from 'moment-timezone';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { ReconcilationAddComponent } from './reconcilation-add/reconcilation-add.component';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';

const timezone = "Asia/Kolkata"

@Component({
  standalone: true,
  selector: 'app-reconcillation',
  imports: [FormsModule, VmsDatePickerComponent, VmsCheckboxComponent, VmsSelectComponent, VmsFieldGroupComponent, VmsButtonComponent, VmsTableComponent, VmsModalComponent, ReconcilationAddComponent],
  providers: [DatePipe],
  templateUrl: './reconcillation.component.html',
  styleUrl: './reconcillation.component.scss'
})
export class ReconcillationComponent implements OnInit, OnDestroy {
  readonly reconcilationAddComponent = viewChild.required<ReconcilationAddComponent>('reconcilationAddRef');

  private readonly ApiService = inject(ApiService);
  private readonly datePipe = inject(DatePipe);
  private readonly cdr = inject(ChangeDetectorRef);
  from_date: any = ""
  to_date: any = ""
  today = new Date();
  maxDate = new Date();
  currentlyChecked: string | undefined;
  merchantRes: any;
  acquirerRes: any;
  merchant_name: any = ''
  acquirer_name: any = ''
  items: Array<any> = [];
  isLoading: boolean = false;
  search_filter = {
    from_date: "",
    to_date: "",
    merchant_name: null,
    acquirer_name: null
  }
  filtermodel: {
    model: string,
    filters: { [key: string]: any },
    sortby: string,
    page: number,
    pagesize: number,
    sortdirection: number,
    fields: any[],
    csv: string
  } = {
      model: "reconcilation",
      filters: {},
      sortby: "createdAt",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      fields: [],
      csv: ""
    }
  ModalOpen: boolean = false;
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;
  private refreshInterval: any; // Store interval reference

  ngOnInit() {
    this.filterdata();
    this.simpleAccessService.getData("Payments", "Reconcillation").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });

    // Call filterdata() every 3000ms (3 seconds)
    this.refreshInterval = setInterval(() => {
      this.filterdata();
    }, 30000);
  }

  ngOnDestroy() {
    // Clear interval when component is destroyed
    if (this.refreshInterval) {
      clearInterval(this.refreshInterval);
    }
    this.destroy$.next();
    this.destroy$.complete();
  }


  filterdata() {
    if (this.search_filter.from_date != "" && this.search_filter.to_date != "") {
      this.filtermodel.filters = { createdAt: { $gte: moment.tz(this.search_filter.from_date, timezone).startOf("day").format("YYYY-MM-DD"), $lte: moment.tz(this.search_filter.to_date, timezone).startOf("day").format("YYYY-MM-DD") } }
    }
    if (this.search_filter.merchant_name) {
      this.filtermodel.filters["recon_name"] = this.search_filter.merchant_name
    }
    if (this.search_filter.acquirer_name) {
      this.filtermodel.filters["recon_name"] = this.search_filter.acquirer_name
    }


    const API_URL = '/base/filter';

    this.ApiService.post(API_URL, this.filtermodel).subscribe({
      next: (response: any) => {

        if (response?.data?.["items"]?.length > 0) {
          this.items = response.data["items"];
        } else {
          this.items = [];
        }
      },
      error: (error: any) => {
        console.error('Error fetching role access:', error);
      }
    });
  }

  onFromDateChange(value: string | Date) {
    // Handle both string and Date values from VMS date picker
    const dateValue = value instanceof Date ? this.datePipe.transform(value, 'yyyy-MM-dd') : value; // NOSONAR
  }

  onToDateChange(value: string | Date) {
    // Handle both string and Date values from VMS date picker
    const dateValue = value instanceof Date ? this.datePipe.transform(value, 'yyyy-MM-dd') : value; // NOSONAR
  }

  async onCheckboxChange(event: boolean, type: string) {
    this.currentlyChecked = event ? type : undefined;
    const API_URL = '/base/list';

    const fetchData = async (model: string, fields: string[], resKey: 'merchantRes' | 'acquirerRes', nameKey: 'merchant_name' | 'acquirer_name', idField: string) => {
      const response = await firstValueFrom(this.ApiService.post(API_URL, { model, fields }));
      this[resKey] = [];
      this[nameKey] = '';
      const items = (response?.data && typeof response.data === 'object' && 'items' in response.data && Array.isArray(response.data.items))
        ? response.data.items
        : []; // NOSONAR
      this[resKey] = items.map(item => ({ id: item[idField], itemName: item.name }));
      this.cdr.detectChanges();
    };

    if (type === "merchant") {
      await fetchData("merchant", ["mid", "name"], "merchantRes", "merchant_name", "mid");
    } else if (type === "acquirer") {
      await fetchData("acquirer", ["code", "name"], "acquirerRes", "acquirer_name", "code");
    }
  }

  search() { } // NOSONAR

  addNew() {
    this.ModalOpen = true;

    // Reset the child component when opening modal
    // Use setTimeout to ensure the component is rendered before calling reset
    setTimeout(() => {
      const reconcilationAddComponent = this.reconcilationAddComponent();
      if (reconcilationAddComponent) {
        reconcilationAddComponent.resetForm();
      }
    }, 0);
  }

  reset() {
    this.search_filter.from_date = this.datePipe.transform(new Date(), 'yyyy-MM-dd') || ''; // NOSONAR
    this.search_filter.to_date = this.datePipe.transform(new Date(), 'yyyy-MM-dd') || ''; // NOSONAR
    this.search_filter.merchant_name = null;
    this.search_filter.acquirer_name = null;
    this.currentlyChecked = undefined;
    this.merchantRes = [];
    this.acquirerRes = [];
    this.filterdata();
    this.cdr.detectChanges();
  }

  onActionClicked(action: any) {

  }

  onModalClose() {
    this.ModalOpen = false;

    // Clear the child component data when modal closes
    const reconcilationAddComponent = this.reconcilationAddComponent();
    if (reconcilationAddComponent) {
      reconcilationAddComponent.resetForm();
    }

    // Force change detection to ensure UI updates
    this.cdr.detectChanges();
  }

}
