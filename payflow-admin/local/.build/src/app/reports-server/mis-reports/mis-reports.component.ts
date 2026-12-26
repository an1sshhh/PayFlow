import { Component, OnInit, inject, ChangeDetectorRef, HostListener, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { VmsSelectComponent, VmsSelectOption } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsDatePickerComponent } from '../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsToastComponent } from '../../shared/components/notification-components/vms-toast/vms-toast.component';

import { ReportsApiService } from '../services/reports-api.service';
import { MisConfigService } from '../../mis-config/mis-config.service';
import { MisConfig } from '../../mis-config/mis-config.model';

@Component({
  selector: 'app-mis-reports',
  standalone: true,
  imports: [FormsModule, VmsSelectComponent, VmsDatePickerComponent, VmsButtonComponent, VmsToastComponent],
  templateUrl: './mis-reports.component.html',
  styleUrls: ['./mis-reports.component.scss']
})
export class MisReportsComponent implements OnInit {
  private readonly reportsApiService = inject(ReportsApiService);
  private readonly misConfigService = inject(MisConfigService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly fromDatePicker = viewChild<VmsDatePickerComponent>('fromDatePicker');
  readonly toDatePicker = viewChild<VmsDatePickerComponent>('toDatePicker');

  isLoadingConfigs = false;
  isGenerating = false;

  misConfigOptions: VmsSelectOption[] = [];
  selectedMisConfig: VmsSelectOption | null = null;

  fromDate = '';
  toDate = '';
  maxDate = new Date();

  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  ngOnInit(): void {
    this.loadMisConfigs();
  }

  private loadMisConfigs(): void {
    this.isLoadingConfigs = true;
    this.misConfigService.list(1, 100, { status: true }, 'title', 1).subscribe({
      next: (response) => {
        this.isLoadingConfigs = false;
        const items: MisConfig[] = response?.data || [];
        this.misConfigOptions = items
          .filter((c) => !!c._id)
          .map((c) => ({ id: c._id as string, itemName: `${c.title} (${c.fileType})` }));
        this.cdr.markForCheck();
      },
      error: () => {
        this.isLoadingConfigs = false;
        this.notify('Failed to load MIS Configurations', 'error');
        this.cdr.markForCheck();
      }
    });
  }

  onMisConfigChange(value: unknown): void {
    const opt = value && typeof value === 'object' ? (value as VmsSelectOption) : null;
    this.selectedMisConfig = opt;
  }

  onFromDateChange(value: string): void {
    this.fromDate = value;
  }

  onToDateChange(value: string): void {
    this.toDate = value;
  }

  get canGenerate(): boolean {
    return !!this.selectedMisConfig?.id && !this.isGenerating;
  }

  generate(): void {
    if (!this.selectedMisConfig?.id) {
      this.notify('Please select an MIS Configuration', 'warning');
      return;
    }

    this.isGenerating = true;
    this.reportsApiService
      .generateMisReport(String(this.selectedMisConfig.id), this.fromDate || undefined, this.toDate || undefined)
      .subscribe({
        next: (response) => {
          this.isGenerating = false;
          this.downloadBlob(response);
          this.notify('MIS Report generated successfully', 'success');
          this.cdr.markForCheck();
        },
        error: async (err) => {
          this.isGenerating = false;
          const message = await this.extractErrorMessage(err);
          this.notify(message || 'Failed to generate MIS Report', 'error');
          this.cdr.markForCheck();
        }
      });
  }

  private downloadBlob(response: { body: Blob | null; headers: { get(name: string): string | null } }): void {
    if (!response.body) return;
    const disposition = response.headers.get('Content-Disposition') || '';
    const match = /filename="?([^"]+)"?/i.exec(disposition);
    const filename = match?.[1] || 'mis-report.csv';

    const url = window.URL.createObjectURL(response.body);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
  }

  private async extractErrorMessage(err: unknown): Promise<string> {
    const httpErr = err as { error?: Blob | { message?: string } };
    if (httpErr?.error instanceof Blob) {
      try {
        const text = await httpErr.error.text();
        const parsed = JSON.parse(text);
        return parsed?.message || '';
      } catch {
        return '';
      }
    }
    return (httpErr?.error as { message?: string })?.message || '';
  }

  private notify(message: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.showToast = false;
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;
      this.cdr.markForCheck();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const clickedInsideDatePicker = !!target.closest('vms-date-picker');
    if (!clickedInsideDatePicker) {
      this.closeDatePickers();
    }
  }

  private closeDatePickers(): void {
    const fromDatePicker = this.fromDatePicker();
    if (fromDatePicker) fromDatePicker.dropdownVisible = false;
    const toDatePicker = this.toDatePicker();
    if (toDatePicker) toDatePicker.dropdownVisible = false;
  }
}
