import {
  Component,
  OnInit,
  OnDestroy,
  OnChanges,
  SimpleChanges,
  ChangeDetectorRef,
  inject,
  input,
  output
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil, of } from 'rxjs';
import { catchError, finalize } from 'rxjs/operators';

import {
  PfButtonComponent, PfDescriptionItem, PfDescriptionListComponent, PfInputComponent, PfModalActionsComponent, PfSpinnerComponent, PfSwitchComponent,
  PfToastComponent,
} from '../../../ui';

// Services
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

interface CardTokenDetails {
  _id: string;
  mask_card_details: string;
  is_blocked: boolean;
  created_at: Date | string | null; // NOSONAR
  updated_at: Date | string | null; // NOSONAR
  updated_by: string;
}

@Component({
  selector: 'app-edit-card-token',
  standalone: true,
  imports: [
    FormsModule, PfButtonComponent, PfDescriptionListComponent, PfInputComponent, PfModalActionsComponent, PfSpinnerComponent, PfSwitchComponent,
    PfToastComponent,
  ],
  providers: [DatePipe],
  templateUrl: './edit-card-token.component.html',
  styleUrl: './edit-card-token.component.scss'
})
export class EditCardTokenComponent implements OnInit, OnChanges, OnDestroy {
  readonly id = input<string>('');
  readonly isEdit = input<boolean>(true);
  readonly cardTokenData = input<any>(null);
  readonly tokenUpdated = output<any>();
  readonly closeModal = output<void>();
  readonly saveResult = output<any>();

  // Services
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);
  private readonly destroy$ = new Subject<void>();

  // Environment
  API_URL = environment.apiUrl;

  // Component state
  isLoading = false;
  isSaving = false;

  // Form data
  cardtokenData: CardTokenDetails = {
    _id: '',
    mask_card_details: '',
    is_blocked: false,
    created_at: null,
    updated_at: null,
    updated_by: ''
  };

  // Form validation
  formErrors: any = {};

  // Toast properties
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  ngOnInit(): void {
    this.loadCardTokenDetails();
  }

  ngOnChanges(changes: SimpleChanges): void {
    // Reload data when id or cardTokenData inputs change
    if ((changes['id'] || changes['cardTokenData']) && !changes['id']?.firstChange) {
      this.loadCardTokenDetails();
    }
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadCardTokenDetails(): void {
    const id = this.id();
    if (!id) {
      // New card token
      this.isLoading = false;
      this.cardtokenData = {
        _id: '',
        mask_card_details: '',
        is_blocked: false,
        created_at: null,
        updated_at: null,
        updated_by: ''
      };
    } else {
      // Edit existing card token
      this.isLoading = true;

      const cardTokenData = this.cardTokenData();
      if (cardTokenData) {
        // Use passed data
        this.cardtokenData = { ...cardTokenData };
        this.isLoading = false;
      } else {
        // Fetch from API
        const filterModel = {
          model: "mst_card_token_details",
          filters: { _id: id },
          sortby: "_id",
          page: 0,
          pagesize: 1,
          sortdirection: -1,
          fields: ["_id", "mask_card_details", "is_blocked", "created_at", "updated_at", "updated_by"]
        };

        this.apiService.post(`${this.API_URL}/base/filter`, filterModel)
          .pipe(
            takeUntil(this.destroy$),
            catchError((error) => {
              console.error('Error loading card token details:', error);
              this.showErrorToast('Failed to load card token details');
              this.isLoading = false;
              return of(null);
            })
          )
          .subscribe((response: any) => {
            if (response?.status && response.data?.items?.length > 0) {
              this.cardtokenData = response.data.items[0];
            }
            this.isLoading = false;
            this.cdr.detectChanges();
          });
      }
    }
  }

  get facts(): PfDescriptionItem[] {
    const { _id, created_at, updated_by } = this.cardtokenData;
    return [
      { label: 'ID', value: _id, wide: true },
      ...(created_at ? [{ label: 'Created at', value: this.datePipe.transform(created_at, 'dd MMM yyyy, HH:mm:ss') }] : []),
      ...(updated_by ? [{ label: 'Updated by', value: updated_by }] : []),
    ];
  }

  validateForm(): boolean {
    this.formErrors = {};
    let isValid = true;

    if (!this.cardtokenData.mask_card_details || this.cardtokenData.mask_card_details.trim() === '') {
      this.formErrors.mask_card_details = 'Card data is required';
      isValid = false;
    }

    return isValid;
  }

  save(): void {
    if (!this.validateForm()) {
      return;
    }

    this.isSaving = true;

    const updateData = {
      model: 'mst_card_token_details',
      data: {
        ...this.cardtokenData,
        updated_at: new Date().toISOString()
      }
    };

    this.apiService.post(`${this.API_URL}/user_management/create`, updateData)
      .pipe(
        takeUntil(this.destroy$),
        finalize(() => {
          this.isSaving = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (response: any) => {
          if (response?.status !== false) {
            this.saveResult.emit({ status: true, message: 'Card token updated successfully' });
            this.tokenUpdated.emit(response);
          } else {
            const errorMessage = response?.message || 'Failed to save card token';
            this.saveResult.emit({ status: false, message: errorMessage });
            this.showErrorToast(errorMessage);
            console.error('Failed to save card token:', response);
          }
        },
        error: (error: any) => {
          const errorMessage = error.error?.message || 'Error saving card token';
          this.showErrorToast(errorMessage);
          console.error('Error saving card token:', error);
        }
      });
  }

  cancel(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.closeModal.emit();
  }

  onToggleChange(value: boolean): void {
    this.cardtokenData.is_blocked = value;
  }

  getLocalDateTimeString(date: Date | string | null): string {
    if (!date) return '';

    const dateObj = typeof date === 'string' ? new Date(date) : date;
    const off = dateObj.getTimezoneOffset();
    const local = new Date(dateObj.getTime() - off * 60 * 1000);
    return local.toISOString().slice(0, 16); // YYYY-MM-DDTHH:mm
  }

  onDateTimeChange(value: string): void {
    if (value) {
      this.cardtokenData.updated_at = new Date(value).toISOString();
    }
  }

  // Toast methods
  private showSuccessToast(message: string): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "success";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "error";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }
}


