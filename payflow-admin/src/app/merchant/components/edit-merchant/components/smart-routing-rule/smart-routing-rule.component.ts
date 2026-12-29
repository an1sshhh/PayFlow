/* eslint-disable @typescript-eslint/no-explicit-any */
import { DatePipe } from '@angular/common';
import { Component, inject, OnInit, ChangeDetectorRef, input } from '@angular/core';

import { EditSmartRoutingRuleComponent, isRuleStatusActive } from './components/edit-smart-routing-rule/edit-smart-routing-rule.component';
import { ApiService } from '../../../../../shared/services/api.service';
import { SimpleAccessService } from '../../../../../shared/services/simpleaccess.service';
import { sectionEdits } from '../../merchant-edits';
import { Subject, takeUntil } from 'rxjs';
import { PfButtonComponent, PfModalComponent, PfSectionComponent, PfToastComponent } from '../../../../../ui/layout';
import { PfSearchBarComponent, PfSwitchComponent } from '../../../../../ui/forms';
import { PfBadgeComponent, PfEmptyStateComponent, PfSpinnerComponent, type TableRow } from '../../../../../ui';
import { SettingRowComponent } from '../developers/setting-row.component';
import { ruleInWords } from './routing-words';


interface Acquirer {
  id: string;
  itemName: string;
}

@Component({
  selector: 'app-smart-routing-rule',
  imports: [
    DatePipe,
    EditSmartRoutingRuleComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfEmptyStateComponent,
    PfModalComponent,
    PfSearchBarComponent,
    PfSectionComponent,
    PfSpinnerComponent,
    PfSwitchComponent,
    PfToastComponent,
    SettingRowComponent,
  ],
  templateUrl: './smart-routing-rule.component.html',
  styleUrl: './smart-routing-rule.component.scss'
})
export class SmartRoutingRuleComponent implements OnInit {
  readonly merchantId = input('');
  id: string | null = null;
  private readonly ApiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  isEditModalOpen = false;
  selectedRuleId: any | null = null; // NOSONAR
  isLoading = false;

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';


  tableData: TableRow[] = [];
  searchTerm: string = '';


  acquirerList: Acquirer[] = [];
  selectedMrtId: any | null = null; // NOSONAR
  pageTitle: any = '';
  optionLabel = '';
  originalResponse: any = null;
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;
  postPay: boolean = false;

  /** Only the post-pay switch waits for Save. Rules are saved from their own dialog. */
  readonly edits = sectionEdits({
    id: 'routing',
    read: () => ({ postPay: this.postPay }),
    write: value => Object.assign(this, value),
    place: 'payments/routing',
    load: () => this.fetchTableDataWithFilter(),
    save: () => this.save(),
  });

  ngOnInit(): void {
    this.fetchTableDataWithFilter();
    this.getAcquirers();
    this.simpleAccessService.getData("Merchant Management", "Merchant List").pipe(takeUntil(this.destroy$)).subscribe(data => {
      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
  }


  fetchTableData(): void {
    this.isLoading = true;
    const apiUrl = '/merchant/routingrules/byid/';
    this.ApiService.get(apiUrl + this.merchantId()).subscribe({
      next: (res: any) => {
        this.tableData = res.data.rules.map((rule: any, index: any) => ({
          id: res.data._id,
          name: rule.name,
          createdon: rule.createdon,
          status: isRuleStatusActive(rule.status) ? 'Active' : 'Suspended',
          rules: rule,
          index: index,
          response: res.data
        }));
        this.originalResponse = res.data;
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        console.error('Error fetching routing rules:', err);
        this.isLoading = false;
      }
    });
  }

  fetchTableDataWithFilter(): void {
    this.isLoading = true;
    this.edits.keep();

    // Get merchant data using the backend API
    const payload = {
      model: "merchant",
      pagesize: 100,
      page: 1,
      filters: {
        _id: this.merchantId()
      }
    };

    this.ApiService.post('/base/filter', payload).subscribe({
      next: (res: any) => {
        if (res.status && (res.data?.items.length > 0) || res.items.length > 0) {
          const merchantData = res.data ? res.data.items[0] : res.items[0];
          this.originalResponse = merchantData;
          this.postPay = merchantData.postPay ?? false;
          this.edits.loaded();

          if (merchantData.rules && merchantData.rules.length > 0) {
            // Filter rules on frontend based on search term
            let filteredRules = merchantData.rules;

            if (this.searchTerm.trim()) {
              const searchTermLower = this.searchTerm.trim().toLowerCase();
              filteredRules = merchantData.rules.filter((rule: any) =>
                rule.name && rule.name.toLowerCase().includes(searchTermLower) // NOSONAR
              );
            }

            this.tableData = filteredRules.map((rule: any, index: any) => {
              // Find the original index in the full rules array for delete operations
              const originalIndex = merchantData.rules.findIndex((r: any) => r === rule);

              return {
                id: merchantData._id,
                name: rule.name,
                createdon: rule.createdon,
                status: isRuleStatusActive(rule.status) ? 'Active' : 'Suspended',
                rules: rule,
                index: originalIndex, // Use original index for proper delete operations
                response: merchantData
              };
            });
          } else {
            this.tableData = [];
          }
        } else {
          this.tableData = [];
          this.originalResponse = null;
          this.edits.notLoaded();
        }

        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        console.error('Error fetching routing rules with filter:', err);
        this.edits.notLoaded();
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  // ---- A rule in words ----

  protected conditionsOf(row: TableRow): string {
    return ruleInWords(row['rules']?.query);
  }

  protected acquirerOf(row: TableRow): string {
    const known = this.acquirerList.find(acquirer => acquirer.id === row['rules']?.acquirer);
    return known?.itemName ?? (this.acquirerList.length ? 'an unknown acquirer' : 'its acquirer');
  }

  /** The payment server only follows a rule to an acquirer that is active for this merchant. */
  protected hasNoEffect(row: TableRow): boolean {
    const acquirers: any[] = this.originalResponse?.acquirers;
    if (row['status'] !== 'Active' || !Array.isArray(acquirers)) return false;
    return !acquirers.some(acq => acq?.status && (acq.name?.id ?? acq.name?._id ?? acq.name) === row['rules']?.acquirer);
  }

  onSearchChange(): void {
    // Debounce search to avoid too many API calls
    setTimeout(() => {
      this.fetchTableDataWithFilter();
    }, 300);
  }

  onEditRule(event: { row: TableRow; action: string, option: any }): void {

    this.selectedRuleId = null;
    if (event.option.label === 'Delete') {

      this.deleteRule(event.row);
    }
    if (event.option.label === 'Edit' || event.option.label === 'View') {
      this.selectedRuleId = event.row;
      this.isEditModalOpen = true;
      this.pageTitle = this.editAccess ? 'Edit routing rule' : 'View routing rule'
      this.optionLabel = this.editAccess ? 'Edit' : 'View';
      this.originalResponse = this.originalResponse || { rules: [] };
    }

  }


  deleteRule(row: TableRow): void {
    this.isLoading = true;
    const editRuleIndex = row['index'] || 0;
    // Remove the rule from a copy: the loaded list is only replaced once the
    // delete succeeds and the list is refetched.
    const savedRules = row['response']?.rules;
    const rules = Array.isArray(savedRules) ? [...savedRules] : [];
    if (rules.length > editRuleIndex) {
      rules.splice(editRuleIndex, 1);
    }

    const requestPayload = {
      "_id": this.merchantId(),
      "value": "routing",
      "rules": rules,
      "change_acquirer": [{ "name": "", "priority": 0 }]
    };
    this.callRuleApi(requestPayload, 'delete');
  }

  addRule(): void {
    this.selectedMrtId = this.merchantId();
    this.selectedRuleId = null;
    this.isEditModalOpen = true;
    this.pageTitle = 'Add routing rule';
    this.optionLabel = 'Add';
    this.originalResponse = this.originalResponse || { rules: [] };
    this.cdr.detectChanges();
  }

  onSaveModal(event: any): void {
    this.isLoading = true;
    this.callRuleApi(event, 'save');
    this.isEditModalOpen = false;
    this.selectedRuleId = null;
  }

  private callRuleApi(payload: any, action: 'save' | 'delete' = 'save') {
    const API_URL = "/base/create";
    const requestBody: any = {
      "model": "merchant",
      "data": payload
    };
    // Signal the backend that this is a delete so the activity log records
    // the activity type as "Delete" instead of the default "Update".
    if (action === 'delete') {
      requestBody.action = 'Delete';
    }
    this.ApiService.post(API_URL, requestBody).subscribe({
      next: (res: any) => {
        this.fetchTableDataWithFilter(); // Use the filtering method to refresh data
        this.isLoading = false;
        this.cdr.detectChanges();
        if (action === 'delete') {
          this.showSuccessToast('Rule deleted successfully.');
        } else {
          this.showSuccessToast('Rule saved successfully.');
        }
      },
      error: (err) => {
        console.error('Error saving rule:', err);
        this.isLoading = false;
        this.cdr.detectChanges();
        if (action === 'delete') {
          this.showErrorToast('Failed to delete rule.');
        } else {
          this.showErrorToast('Failed to save rule.');
        }
      }
    });
  }

  onPostPayChange(value: boolean): void {
    this.postPay = value;
  }

  save(): void {
    this.isLoading = true;
    this.edits.sending();

    const API_URL = '/base/create';
    this.ApiService.post(API_URL, {
      model: 'merchant',
      data: {
        _id: this.merchantId(),
        postPay: this.postPay
      }
    }).subscribe({
      next: () => {
        if (this.originalResponse) {
          this.originalResponse.postPay = this.postPay;
        }
        this.isLoading = false;
        this.showSuccessToast('Post-pay rule saved successfully.');
        this.edits.saved();
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error saving Post Pay Rule:', err);
        this.isLoading = false;
        this.showErrorToast('Failed to save post-pay rule.');
        this.edits.failed('Failed to save post-pay rule.');
        this.cdr.detectChanges();
      }
    });
  }

  onCloseModal(): void {
    this.isEditModalOpen = false;
    this.selectedRuleId = null;
  }

  getAcquirers() {
    this.isLoading = true;
    const API_URL = '/base/list';
    this.ApiService.post(API_URL, {
      "model": "acquirer",
      "fields": ["code", "name", "credential", "type", "pay_type"]
    }).subscribe({
      next: (res: any) => {

        if (res.status && res.data) {
          const acquirerOptions: { id: string; itemName: string }[] = [];
          for (const acquirer of res.data.items) {
            acquirerOptions.push({ id: acquirer._id, itemName: acquirer.name });
          }
          this.acquirerList = acquirerOptions;

        } else {
          console.error('Failed to fetch acquirers:', res.message);

        }
        this.isLoading = false;
      },
      error: (err) => {
        console.error('Error fetching acquirers:', err);
        this.isLoading = false;
      }
    });
  }

  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
  }

  onToastClosed(): void {
    this.showToast = false;
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
  }


}
