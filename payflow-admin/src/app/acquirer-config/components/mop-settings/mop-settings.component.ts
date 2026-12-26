import { CommonModule } from '@angular/common';
import { Component, Input, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';

@Component({
  selector: 'app-mop-settings',
  imports: [CommonModule, FormsModule, VmsInputComponent],
  templateUrl: './mop-settings.component.html',
  styleUrl: './mop-settings.component.scss'
})
export class MopSettingsComponent implements OnInit {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() customer: any;

  ngOnInit() {
    // Initialize mopcode and mopdesc for wallets
    if (this.customer?.services?.wallets?.methods) {
      Object.keys(this.customer.services.wallets.methods).forEach(key => {
        const method = this.customer.services.wallets.methods[key];
        if (method.mopcode === undefined || method.mopcode === null) {  //NOSONAR
          method.mopcode = '';
        }
        if (method.mopdesc === undefined || method.mopdesc === null) {  //NOSONAR
          method.mopdesc = '';
        }
      });
    }
    // Initialize mopcode and mopdesc for banks
    if (this.customer?.services?.banks?.methods) {
      Object.keys(this.customer.services.banks.methods).forEach(key => {
        const method = this.customer.services.banks.methods[key];
        if (method.mopcode === undefined || method.mopcode === null) { //NOSONAR
          method.mopcode = '';
        }
        if (method.mopdesc === undefined || method.mopdesc === null) { //NOSONAR
          method.mopdesc = '';
        }
      });
    }
  }

  getMethod(obj: any, key: any) {
    if (!obj) return { mopcode: '', mopdesc: '', status: true, pay_type: '' };
    if (!obj[key as string]) {
      obj[key as string] = {
        mopcode: '',
        mopdesc: '',
        status: true,
        pay_type: '',
      };
    }
    return obj[key as string] || { mopcode: '', mopdesc: '', status: true, pay_type: '' };
  }
}
