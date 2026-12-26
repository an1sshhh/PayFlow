import { Component, ChangeDetectorRef, inject, OnInit, input, output } from '@angular/core';

import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsSelectComponent, VmsSelectOption } from '../../shared/components/forms-components/vms-select/vms-select.component';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';

@Component({
  selector: 'app-merchant-mapping',
  imports: [VmsButtonComponent, VmsSelectComponent],
  templateUrl: './merchant-mapping.component.html',
  styleUrl: './merchant-mapping.component.scss'
})
export class MerchantMappingComponent implements OnInit {
  constructor(private readonly cdr: ChangeDetectorRef) { }

  readonly addedMerchants = input<any[]>([]);
  readonly merchantOptions = input<any[]>([]);
  readonly selectedMerchantIds = input<any[]>([]);
  readonly reseller = input<any>();
  readonly removeMerchant = output<number>();
  readonly merchantSelect = output<string[]>();
  readonly addMerchant = output<void>();
  readonly save = output<void>();
  readonly cancelEvent = output<void>();

  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;
  ngOnInit(): void {
    this.simpleAccessService.getData("Reseller Management", "Reseller List").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  // For single-select binding, derive the selected object from selectedMerchantIds[0]
  get selectedMerchantObj(): VmsSelectOption | null {
    const selectedMerchantIds = this.selectedMerchantIds();
    const id = Array.isArray(selectedMerchantIds) && selectedMerchantIds.length > 0 ? selectedMerchantIds[0] : null;
    if (!id) return null;
    return (this.merchantOptions() as VmsSelectOption[]).find((m: VmsSelectOption) => String(m.id) === String(id)) || null;
  }

  onMerchantSelectionChange(event: VmsSelectOption | VmsSelectOption[] | null) {
    if (Array.isArray(event)) {
      this.merchantSelect.emit(event.map(m => m.id));
    } else if (event) {
      this.merchantSelect.emit([event.id]);
    } else {
      this.merchantSelect.emit([]);
    }
  }

  onCancel() {
    // TODO: The 'emit' function requires a mandatory void argument
    this.cancelEvent.emit();
  }
}
