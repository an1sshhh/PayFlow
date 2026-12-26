import { ChangeDetectorRef, Component, inject, OnInit } from "@angular/core";
import { VmsCardComponent } from "../shared/components/layout-components/vms-card/vms-card.component";
import { VmsButtonComponent } from "../shared/components/forms-components/vms-button/vms-button.component";
import { VmsInputComponent } from "../shared/components/forms-components/vms-input/vms-input.component";
import {
  FormBuilder,
  FormGroup,
  FormsModule,
  ReactiveFormsModule,
} from "@angular/forms";
import { ApiService } from "../shared/services/api.service";
import { VmsToastComponent } from "../shared/components/notification-components/vms-toast/vms-toast.component";

import { Subject, takeUntil } from "rxjs";
import { SimpleAccessService } from "../shared/services/simpleaccess.service";

@Component({
  selector: "app-smtp-configuration",
  imports: [
    VmsCardComponent,
    VmsButtonComponent,
    VmsInputComponent,
    ReactiveFormsModule,
    FormsModule,
    VmsToastComponent
],
  templateUrl: "./smtp-configuration.component.html",
  styleUrl: "./smtp-configuration.component.scss",
})
export class SmtpConfigurationComponent implements OnInit {
  formdata: FormGroup;
  private readonly fb = inject(FormBuilder);
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';
  filtermodel = {
    model: "smtp_config",
    filters: {},
    sortby: "_id",
    page: 0,
    fields: [],
  };
  constructor() {
    this.formdata = this.fb.group({
      Server: [""],
      PORT: [""],
      User: [""],
      Password: [""],
      from_email: [""],
      Bcc: [""],
    });
  }

  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  ngOnInit(): void {
    this.filterData();
    this.simpleAccessService.getData("Configurations", "SMTP Configuration").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  filterData() {
    this.apiService.post("/base/filter", this.filtermodel).subscribe({
      next: (res: any) => {

        this.formdata.patchValue({
          Server: res.data.items[0]?.Server,
          PORT: res.data.items[0]?.PORT,
          User: res.data.items[0]?.User,
          Password: res.data.items[0]?.Password,
          from_email: res.data.items[0]?.from_email,
          Bcc: res.data.items[0]?.Bcc,
        });


        this.cdr.detectChanges();
      },
      error: (err: any) => {

        this.cdr.detectChanges();
      },
    });
  }

  save() {
    if (this.formdata.valid) {

      this.apiService.post("/base/smtp/config", this.formdata.value).subscribe({
        next: (res: any) => {
          if (res.status == true) { // NOSONAR

            this.cdr.detectChanges();
            this.showSuccessToast('SMTP Configuration saved successfully!');
          }
        },
        error: (err: any) => {

          this.cdr.detectChanges();
        },
      });
    } else {

      this.showErrorToast('Please fill all required fields correctly.');
      this.cdr.detectChanges();
    }
  }


  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.detectChanges();
  }
  onToastClosed(): void {
    this.showToast = false;
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;

    // Force change detection
    this.cdr.detectChanges();
  }

}


