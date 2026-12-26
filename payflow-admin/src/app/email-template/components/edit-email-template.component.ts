import { Component, inject, ChangeDetectorRef, OnChanges, SimpleChanges, OnDestroy, input, output } from '@angular/core';

import { VmsInputComponent } from '../../shared/components/forms-components/vms-input/vms-input.component';
import { FormsModule } from '@angular/forms';
import { VmsTextAreaComponent } from '../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { ApiService } from '../../shared/services/api.service';
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { VmsSpinnerComponent } from '../../shared/components/ui-components/vms-spinner/vms-spinner.component';


@Component({
  selector: 'app-edit-email-template',
  imports: [VmsInputComponent, FormsModule, VmsTextAreaComponent, VmsButtonComponent, VmsSpinnerComponent],
  templateUrl: './edit-email-template.component.html',
  styleUrls: ['./edit-email-template.component.scss'],
  standalone: true
})

export class EditEmailComponent implements OnChanges, OnDestroy {
  template: any = {
    tmp_code: '',
    tmp_desc: '',
    subject: '',
    tmp_template: ''
  };

  private originalTemplate: any = null;

  readonly onCancel = output<void>(); //NOSONAR
  readonly onSave = output<any>(); //NOSONAR
  readonly modalClose = output<void>(); //NOSONAR
  readonly saveResult = output<any>(); //NOSONAR

  readonly selectedIdData = input<any>(null);
  readonly selectedId = input<string>("");
  disableTmpCode: boolean = false;
  private readonly ApiService = inject(ApiService);
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  isLoading: boolean = false;
  constructor(private readonly cd: ChangeDetectorRef) { }

  ngOnDestroy(): void { //NOSONAR
    // Clean up subscriptions if any
  }


  ngOnChanges(changes: SimpleChanges): void {
    this.template = {
      tmp_code: '',
      tmp_desc: '',
      subject: '',
      tmp_template: ''
    };

    // Reset original template as well
    this.originalTemplate = null;

    if (changes['selectedIdData']) {
      const currentValue = changes['selectedIdData'].currentValue;

      if (currentValue?._id) {
        // Edit mode: load existing template
        this.disableTmpCode = true;
        this.loadTemplateData(currentValue._id);
      } else {
        // Add mode: ensure form is clean
        this.disableTmpCode = false;
        this.isLoading = false;
      }
    }

    this.simpleAccessService.getData("Configurations", "Email Template Configuration").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cd.detectChanges();
    });
  }

  loadTemplateData(data: any) {
    this.isLoading = true;
    const API_URL = '/base/find/data/byid';
    this.ApiService.post(API_URL, { id: data, model: "email_template", fields: ["tmp_code", "tmp_desc", "subject", "tmp_template"] }).subscribe({
      next: (response: any) => {
        const responseData = response.data || response;
        // Store original data
        this.originalTemplate = { ...responseData };
        this.template = { ...responseData };
        this.isLoading = false;
        this.cd.detectChanges();
      },
      error: (error) => {
        this.isLoading = false;
        console.error("Error loading template data:", error);
      }
    });
  }

  onTemplateCancel() {
    if (this.originalTemplate) {
      this.template = { ...this.originalTemplate };
    }
    // TODO: The 'emit' function requires a mandatory void argument
    this.onCancel.emit();
    this.cd.detectChanges();
  }

  onTemplateSave() {
    this.isLoading = true;
    const API_URL = '/base/create';
    this.ApiService.post(API_URL, { model: "email_template", data: this.template }).subscribe({
      next: (response: any) => {
        // Update original template after successful save
        this.originalTemplate = { ...this.template };
        this.onSave.emit({ status: true, message: 'Template saved successfully' });
        this.isLoading = false;
        this.saveResult.emit(response);
        // TODO: The 'emit' function requires a mandatory void argument
        this.modalClose.emit();
        this.cd.detectChanges();
      },
      error: (error: any) => {
        this.isLoading = false;
        console.error('Error add email_template:', error);
        this.saveResult.emit({ status: false, message: 'Error saving template' });
        // TODO: The 'emit' function requires a mandatory void argument
        this.modalClose.emit();
        this.cd.detectChanges();
      }
    });
  }

  onTestEmail() {
    // Implementation here
  }
}