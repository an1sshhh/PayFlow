import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Subject, takeUntil, of } from 'rxjs';
import { catchError } from 'rxjs/operators';

import { PfInputComponent } from '../../../../ui/forms';
import { PfIconComponent } from '../../../../ui/icon/icon.component';
import { PfButtonComponent, PfEmptyStateComponent, PfModalComponent } from '../../../../ui/layout';

// Services
import { ApiService } from '../../../../shared/services/api.service';
import { ToasterService } from '../../../../shared/services/toaster.service';
import { environment } from '../../../../../environments/environment';

interface ProrationItem {
  share_name: string;
  profit: string;
  sub_set_proration: SubProrationItem[];
}

interface SubProrationItem {
  sub_share_name: string;
  sub_profit: string;
}

@Component({
  selector: 'app-profit-and-loss-summary',
  standalone: true,
  imports: [FormsModule, PfButtonComponent, PfEmptyStateComponent, PfIconComponent, PfInputComponent, PfModalComponent],
  templateUrl: './profit-and-loss-summary.component.html',
  styleUrl: './profit-and-loss-summary.component.scss'
})
export class ProfitAndLossSummaryComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly toasterService = inject(ToasterService);

  isLoading = false;
  isVisible = false;
  API_URL = environment.apiUrl;

  pro_id = '';
  set_proration: ProrationItem[] = [{
    share_name: "",
    profit: "",
    sub_set_proration: [{
      sub_share_name: "",
      sub_profit: ""
    }]
  }];

  ngOnInit(): void {
    this.loadProration();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // Modal visibility change handler
  onVisibilityChange(visible: boolean): void {
    this.isVisible = visible;
  }

  // Show modal
  show(): void {
    this.isVisible = true;
    this.loadProration();
  }

  // Close modal
  closeModal(): void {
    this.isVisible = false;
  }

  // Load proration data
  loadProration(): void {
    this.isLoading = true;

    this.apiService.get(`${this.API_URL}/base/getpro/info/proration`)
      .pipe(
        takeUntil(this.destroy$),
        catchError((error) => {
          console.error('Error loading proration:', error);
          return of({ items: { data: this.set_proration } });
        })
      )
      .subscribe({
        next: (response: any) => {

          this.set_proration = response.items?.data || this.set_proration;
          this.pro_id = response.items?._id || '';
          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: (error) => {
          console.error('Error loading proration:', error);
          this.isLoading = false;
        }
      });
  }

  // Add new proration row
  add_new(): void {
    this.set_proration.unshift({
      share_name: "",
      profit: "",
      sub_set_proration: []
    });
  }

  // Add new sub proration row
  sub_add_new(index: number): void {
    this.set_proration[index].sub_set_proration.unshift({
      sub_share_name: "",
      sub_profit: ""
    });
  }

  // Remove proration row
  removeRow(index: number): void {
    this.set_proration.splice(index, 1);
  }

  // Remove sub proration row
  removeSubRow(index1: number, index2: number): void {
    this.set_proration[index1].sub_set_proration.splice(index2, 1);
  }

  // Save proration
  save(): void {
    this.isLoading = true;
    this.cdr.detectChanges(); // Force change detection

    const payload: { data: ProrationItem[]; type: string; _id?: string } = {
      data: this.set_proration,
      type: 'proration'
    };

    // Add _id if updating existing record
    if (this.pro_id) {
      payload._id = this.pro_id;
    }

    this.apiService.post(`${this.API_URL}/base/createProration/proration`, payload)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: any) => {

          if (response.status) {
            // Show success toaster
            this.toasterService.showSuccess(
              response.message || 'Proration saved successfully'
            );

            // Update pro_id if it's a new record
            if (response.data?._id) {
              this.pro_id = response.data._id;
            }

            // Close modal after a brief delay
            setTimeout(() => {
              this.isLoading = false;
              this.closeModal();
              this.cdr.detectChanges();
            }, 300);
          } else {
            // Handle error response
            this.toasterService.showError(
              response.message || 'Failed to save proration'
            );
            this.isLoading = false;
            this.cdr.detectChanges();
          }
        },
        error: (error) => {
          console.error('Error saving proration:', error);
          this.toasterService.showError(
            error?.error?.message || 'Failed to save proration'
          );
          this.isLoading = false;
          this.cdr.detectChanges();
        }
      });
  }

  // Cancel and close modal
  cancel(): void {
    this.closeModal();
  }
}
