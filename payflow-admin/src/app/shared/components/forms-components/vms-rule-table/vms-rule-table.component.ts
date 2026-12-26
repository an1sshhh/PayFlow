import { Component, input, output } from '@angular/core';
import { FormArray, FormGroup, ReactiveFormsModule } from '@angular/forms';

import { VmsSelectComponent, VmsSelectOption } from '../vms-select/vms-select.component';
import { VmsInputComponent } from '../vms-input/vms-input.component';
import { VmsButtonComponent } from '../vms-button/vms-button.component';

export interface VmsRuleTableColumn {
  key: string;
  label: string;
  type: 'select' | 'input';
  selectType?: 'single' | 'multi';
  width?: string; // percentage width, e.g. '20%'
}

@Component({
  selector: 'vms-rule-table',
  templateUrl: './vms-rule-table.component.html',
  styleUrls: ['./vms-rule-table.component.scss'],
  standalone: true,
  imports: [ReactiveFormsModule, VmsSelectComponent, VmsInputComponent, VmsButtonComponent]
})
export class VmsRuleTableComponent {
  
  readonly formArray = input.required<FormArray>();
  readonly columns = input<VmsRuleTableColumn[]>([]);
  readonly dropdownOptions = input<Record<string, VmsSelectOption[]>>({});
  readonly selectType = input<Record<string, 'single' | 'multi'>>({});
  readonly getFilteredOptions = input.required<(rowIndex: number, columnKey: string) => VmsSelectOption[]>();

  readonly dropdownChange = output<{
    rowIndex: number;
    columnKey: string;
    value: unknown;
}>();
  readonly addRow = output<void>();
  readonly removeRow = output<number>();

  get formGroups(): FormGroup[] {
    return this.formArray().controls as FormGroup[];
  }
}