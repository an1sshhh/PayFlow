import {
  Component,
  ChangeDetectorRef,
  ElementRef,
  inject,
  viewChild
} from '@angular/core';


import { TableRow } from '../shared/components/data-components/vms-table/vms-table.component';
import { ApiService } from '../shared/services/api.service';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { FormsModule } from '@angular/forms';
import { VmsPaginationComponent } from "../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { EditEmailComponent } from './components/edit-email-template.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsSpinnerComponent } from '../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';
import { CommonModule } from '@angular/common';

interface FilterModel {
  model: string;
  filters: any;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: number;
  fields: string[];
}

interface tmpFilters { // NOSONAR
  tmp_code: string; // NOSONAR
}

@Component({
  selector: 'app-email-template',
  imports: [CommonModule, VmsModalComponent, VmsInputComponent, FormsModule, VmsPaginationComponent, VmsButtonComponent, EditEmailComponent, VmsToastComponent, VmsSpinnerComponent],
  templateUrl: './email-template.component.html',
  styleUrls: ['./email-template.component.scss']
})


export class EmailComponent {
  items: TableRow[] = [];
  isLoading = false;
  totalRecords: number = 0;
  totalPages: number = 0;
  currentPage = 1;
  selectedIdData: any = null;
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  filtermodel: FilterModel = {
    model: "email_template",
    filters: {},
    sortby: "updatedAt",
    page: 1,
    pagesize: 10,
    sortdirection: -1,
    fields: ["tmp_code", "tmp_desc"]
  }




  filters: tmpFilters = {
    tmp_code: ""
  }
  isEditModalOpen: boolean = false;
  selectedId: string = "";
  isViewModalOpen: boolean = false;
  viewRowData: any = null;
  isViewLoading: boolean = false;

  readonly templateFrame = viewChild<ElementRef<HTMLIFrameElement>>('templateFrame');

  private readonly ApiService = inject(ApiService);
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  /**
   * Renders the email template HTML inside a fully sandboxed iframe.
   *
   * Security: the iframe carries `sandbox=""` (empty value), which denies every
   * capability including script execution, form submission, popups and same-origin
   * access. Any <script> or event handler present in the stored template is inert.
   * Because the content never passes through an Angular template binding, inline
   * styles survive and the preview renders exactly as the recipient would see it,
   * with no need to disable Angular's sanitizer via bypassSecurityTrustHtml.
   */
  private renderTemplatePreview(): void {
    // Defer so the @if block has committed the iframe to the DOM before we touch it.
    setTimeout(() => {
      const iframe = this.templateFrame()?.nativeElement;
      if (!iframe) {
        return;
      }
      iframe.setAttribute('sandbox', '');
      iframe.srcdoc = this.viewRowData?.tmp_template ?? '';
    });
  }

  constructor(
    private readonly cd: ChangeDetectorRef) {
  }

  ngOnInit(): void {  // NOSONAR
    this.isLoading = true;
    this.filterdata();
    this.simpleAccessService.getData("Configurations", "Email Template Configuration").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cd.detectChanges();
    });
  }

  filterdata() {
    this.isLoading = true;
    this.prepareFilters();
    this.fetchData();
  }


  private prepareFilters(): void {
    this.filtermodel.filters = {};
    if (this.filters.tmp_code) {
      this.filtermodel.filters["tmp_code"] = "/" + this.filters.tmp_code + "/";
    }
  }

  private fetchData(): void {
    const API_URL = '/base/filter';

    this.ApiService.post(API_URL, this.filtermodel).subscribe({
      next: (res: any) => {

        this.items = res.data?.items ?? [];
        this.totalRecords = res.pagination?.totalItems ?? 0;
        this.totalPages = res.pagination?.totalPages ?? 0;
        this.currentPage = res.pagination?.currentPage ?? 1;
        this.isLoading = false;
        this.cd.detectChanges();
      },
      error: (err: any) => {
        console.error('Error fetching data:', err);
        this.totalRecords = 0;
        this.totalPages = 0;
        this.currentPage = 1;
        this.isLoading = false;
        this.cd.detectChanges();
      }
    });
  }

  onPageChange(event: { page: number, pageSize: number }) {
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.filterdata();
  }

  onActionClicked(event: any) {

    if (event.option.label === 'Edit') {
      this.selectedId = event.row._id;
      this.selectedIdData = event.row;
      this.isEditModalOpen = true;

    }
  }

  onEditRow(row: TableRow) {
    this.selectedId = row['_id'];
    this.selectedIdData = row;
    this.isEditModalOpen = true;
  }

  onViewRow(row: TableRow) {
    this.viewRowData = null;
    this.isViewModalOpen = true;
    this.isViewLoading = true;

    this.ApiService.post('/base/find/data/byid', {
      id: row['_id'],
      model: 'email_template',
      fields: ['tmp_code', 'tmp_desc', 'subject', 'tmp_template']
    }).subscribe({
      next: (res: any) => {
        this.viewRowData = res.data || res;
        this.isViewLoading = false;
        this.cd.detectChanges();
        this.renderTemplatePreview();
      },
      error: () => {
        this.viewRowData = row;
        this.isViewLoading = false;
        this.cd.detectChanges();
        this.renderTemplatePreview();
      }
    });
  }

  onViewModalClose() {
    this.isViewModalOpen = false;
    this.viewRowData = null;
  }

  onEditModalClose() {
    this.isEditModalOpen = false;
  }


  addNewTmp() {
    this.selectedId = "";
    this.selectedIdData = null;
    this.isEditModalOpen = true;
  }

  onTmpReset() {
    this.filters.tmp_code = "";
    this.filterdata();
  }

  onEditModalSave(event: any) {

    this.isEditModalOpen = false;
    this.resetFilterModel();
    this.filterdata();
    if (event.status === true) {
      this.showSuccessToast(event.message);
    } else {
      this.showErrorToast(event.message);
    }

  }

  resetFilterModel(): void {
    this.filtermodel = {
      model: "email_template",
      filters: {},
      sortby: "updatedAt",
      page: 1,
      pagesize: 10,
      sortdirection: -1,
      fields: ["tmp_code", "tmp_desc"]
    };
  }


  onSaveResult(event: any) {
    if (event.status) {
      this.showSuccessToast(event.message);
    } else {
      this.showErrorToast(event.message);
    }
  }

  // Local toast methods
  private showSuccessToast(message: string): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "success";
      this.showToast = true;
      this.cd.markForCheck();
      this.cd.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "error";
      this.showToast = true;
      this.cd.markForCheck();
      this.cd.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cd.detectChanges();
  }

}


