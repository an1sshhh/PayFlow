import { VmsMonthPickerComponent } from './../../../shared/components/forms-components/vms-month-picker/vms-month-picker.component';
import { Component, OnInit } from '@angular/core';

import { FormsModule, ReactiveFormsModule, FormBuilder, FormGroup, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { UserService, CreateUserRequest } from '../../../shared/services/user.service';
import { VmsSelectComponent } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsTableComponent, TableRow, TableColumn } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';

@Component({
  selector: 'app-create-user',
  standalone: true,
  imports: [FormsModule, ReactiveFormsModule, VmsSelectComponent, VmsTableComponent, VmsInputComponent, VmsButtonComponent, VmsMonthPickerComponent],
  templateUrl: './create-user.component.html',
  styleUrls: ['./create-user.component.scss']
})
export class CreateUserComponent implements OnInit {
  createUserForm: FormGroup;
  programOptions: any[] = [];
  roleOptions: any[] = [];
  isLoading = false;
  minDate = new Date();
  accessSummaryData: TableRow[] = [
    {
      id: '1',
      module: 'Dashboard',
      admin: 'Full Access',
      manager: 'Full Access',
      editor: 'Edit',
      viewer: 'View'
    },
    {
      id: '2',
      module: 'Rule Management',
      admin: 'Full Access',
      manager: 'Create',
      editor: 'Edit, Download',
      viewer: 'View'
    },
    {
      id: '3',
      module: 'Fraud Management',
      admin: 'Full Access',
      manager: 'Download, Create',
      editor: '',
      viewer: 'View'
    },
    {
      id: '4',
      module: 'Currency Conversion',
      admin: 'Full Access',
      manager: '',
      editor: '',
      viewer: 'No Access'
    }
  ];

  accessSummaryColumns: TableColumn[] = [
    { key: 'module', label: 'Module', width: '200px' },
    { key: 'admin', label: 'Admin', width: '150px' },
    { key: 'manager', label: 'Manager', width: '150px' },
    { key: 'editor', label: 'Editor', width: '150px' },
    { key: 'viewer', label: 'Viewer', width: '150px' }
  ];

  constructor(
    private readonly fb: FormBuilder,
    private readonly userService: UserService,
    private readonly router: Router
  ) {
    this.createUserForm = this.fb.group({
      date: ['15/07/2025', [Validators.required]],
      month: ['', [Validators.required]],
      firstName: ['', [Validators.required, Validators.minLength(2)]],
      lastName: ['', [Validators.required, Validators.minLength(2)]],
      email: ['', [Validators.required, Validators.email]],
      program: ['', Validators.required],
      role: ['', Validators.required]
    });
  }

  ngOnInit(): void {
    this.loadPrograms();
    this.loadRoles();
  }

  loadPrograms(): void {
    this.userService.getPrograms().subscribe(programs => {
      this.programOptions = programs;
    });
  }

  loadRoles(): void {
    this.userService.getRoles().subscribe(roles => {
      this.roleOptions = roles;
    });
  }

  onSubmit(): void {
    if (this.createUserForm.valid) {
      this.isLoading = true;
      const userData: CreateUserRequest = this.createUserForm.value;

      this.userService.createUser(userData).subscribe({
        next: (user) => {
          this.isLoading = false;

          this.router.navigate(['/users/list']);
        },
        error: (error) => {
          this.isLoading = false;
          console.error('Error creating user:', error);
        }
      });
    } else {
      this.markFormGroupTouched();
    }
  }

  onCancel(): void {
    this.router.navigate(['/users/list']);
  }

  private markFormGroupTouched(): void {
    Object.keys(this.createUserForm.controls).forEach(key => {
      const control = this.createUserForm.get(key);
      if (control) {
        control.markAsTouched();
      }
    });
  }

  getFormError(fieldName: string): string {
    const control = this.createUserForm.get(fieldName);
    if (control?.errors && control?.touched) {
      if (control.errors['required']) {
        return `${fieldName.charAt(0).toUpperCase() + fieldName.slice(1)} is required`;
      }
      if (control.errors['email']) {
        return 'Please enter a valid email address';
      }
      if (control.errors['minlength']) {
        return `${fieldName.charAt(0).toUpperCase() + fieldName.slice(1)} must be at least ${control.errors['minlength'].requiredLength} characters`;
      }
    }
    return '';
  }

  isFieldInvalid(fieldName: string): boolean {
    const control = this.createUserForm.get(fieldName);
    return !!(control?.errors && control?.touched);
  }

  onLog() {

  }
}
