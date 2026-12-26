import { Component, Input, inject, OnInit, ChangeDetectorRef, input, output } from '@angular/core';

import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsSelectComponent, VmsSelectOption } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';

@Component({
  selector: 'app-edit-merchent-mapping',
  imports: [VmsButtonComponent, VmsSelectComponent],
  templateUrl: './edit-merchent-mapping.component.html',
  styleUrl: './edit-merchent-mapping.component.scss'
})
export class EditMerchentMappingComponent implements OnInit {
  // Use inject() per project preferences
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly addedMerchants = input<VmsSelectOption[]>([]);
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() merchantOptions: VmsSelectOption[] = [];
  readonly selectedMerchantIds = input<string[]>([]);
  readonly removeMerchant = output<number>();
  readonly merchantSelect = output<string[]>();
  readonly addMerchant = output<string[]>();
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess = false;

  ngOnInit() {
    this.simpleAccessService.getData("Reseller Management", "Reseller List").pipe(takeUntil(this.destroy$)).subscribe(data => {
      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
    this.loadMerchantList();
  }

  ngOnChanges() { //NOSONAR
    this.cdr.detectChanges();
  }

  loadMerchantList() {
    this.apiService.get(environment.apiUrl + '/merchant/merchant/getMerchantList').subscribe( // NOSONAR
      (res: unknown) => {
        const data = (res as { data?: { _id: string | number; name: string }[] }).data ?? [];
        this.merchantOptions = data.map((merchant) => ({ id: merchant._id, itemName: merchant.name }));
        this.cdr.detectChanges();
      },
      (err: unknown) => {
        console.error('Error loading merchant list:', err);
      }
    );
  }

  // For single-select binding, derive the selected object from selectedMerchantIds[0]
  get selectedMerchantObj(): VmsSelectOption | null {
    const selectedMerchantIds = this.selectedMerchantIds();
    const id = Array.isArray(selectedMerchantIds) && selectedMerchantIds.length > 0 ? selectedMerchantIds[0] : null;
    if (id == null) return null;
    return this.merchantOptions.find((m: VmsSelectOption) => String(m.id) === String(id)) || null;
  }

  onMerchantSelectionChange(event: VmsSelectOption | VmsSelectOption[] | null) {
    if (Array.isArray(event)) {
      this.merchantSelect.emit(event.map(m => String(m.id)));
    } else if (event) {
      this.merchantSelect.emit([String(event.id)]);
    } else {
      this.merchantSelect.emit([]);
    }
  }

  onAddMerchant() {
    // Emit selectedMerchantIds to parent
    this.addMerchant.emit(this.selectedMerchantIds().map(id => String(id)));
  }
}
