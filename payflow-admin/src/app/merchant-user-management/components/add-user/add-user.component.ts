/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  Component,
  inject,
  OnInit,
  OnChanges,
  SimpleChanges,
  input,
  output
} from "@angular/core";

import { VmsCardComponent } from "../../../shared/components/layout-components/vms-card/vms-card.component";
import { VmsInputComponent } from "../../../shared/components/forms-components/vms-input/vms-input.component";
import { VmsButtonComponent } from "../../../shared/components/forms-components/vms-button/vms-button.component";
import { VmsSelectComponent, VmsSelectOption } from "../../../shared/components/forms-components/vms-select/vms-select.component";
import { TableColumn, TableRow } from "../../../shared/components/data-components/vms-table/vms-table.component";
import { FormGroup, ReactiveFormsModule, FormBuilder, Validators, AbstractControl, ValidationErrors } from "@angular/forms";
import { ApiService } from "../../../shared/services/api.service";
import { VmsSwitchComponent } from "../../../shared/components/forms-components/vms-switch/vms-switch.component";

@Component({
  selector: "app-add-user",
  imports: [
    VmsCardComponent,
    VmsInputComponent,
    VmsButtonComponent,
    VmsSelectComponent,
    ReactiveFormsModule,
    VmsSwitchComponent
],
  templateUrl: "./add-user.component.html",
  styleUrl: "./add-user.component.scss",
})
export class AddUserComponent implements OnInit, OnChanges {
  readonly editMode = input(false);
  readonly userData = input<any>(null);
  readonly userId = input<string | null>(null);
  readonly accessRoles = input<any>(null);
  readonly terminals = input<VmsSelectOption[]>([]);
  readonly merchants = input<VmsSelectOption[]>([]);
  readonly userAdded = output<any>(); //NOSONAR
  readonly cancel = output<any>(); //NOSONAR
  readonly cancelEvent = output<any>(); //NOSONAR
  readonly userError = output<any>(); //NOSONAR

  statusOptions = [
    { id: 1, itemName: "Active" },
    { id: 2, itemName: "Suspended" },
  ];
  accessColumns: TableColumn[] = [
    { key: 'permission', label: 'Permission', type: 'text' },
    { key: 'access', label: 'Access', type: 'text' }
  ];
  accessData: TableRow[] = [];
  selectedAccessRows: Set<string | number> = new Set();
  terminalOptions: VmsSelectOption[] = [];
  merchantOptions: VmsSelectOption[] = [];
  allTerminals: VmsSelectOption[] = []; // Store all terminals before filtering
  roleOptions: VmsSelectOption[] = [
    { id: 'ADMIN', itemName: 'ADMIN' },
    { id: 'USER', itemName: 'USER' }
  ];
  isLocked: boolean = false;

  private readonly apiService = inject(ApiService);
  private readonly fb = inject(FormBuilder);

  // Password validation requirements for PCI DSS compliance
  passwordRequirements = {
    minLength: { met: false, label: 'At least 12 characters long', pattern: /.{12,}/ },
    uppercase: { met: false, label: 'At least one uppercase letter (A-Z)', pattern: /[A-Z]/ },
    lowercase: { met: false, label: 'At least one lowercase letter (a-z)', pattern: /[a-z]/ },
    number: { met: false, label: 'At least one number (0-9)', pattern: /[0-9]/ }, // NOSONAR
    specialChar: { met: false, label: 'At least one special character (!@#$%^&*)', pattern: /[!@#$%^&*(),.?":{}|<>_\-+=[\]\\\/~`]/ }, // NOSONAR
    noSpaces: { met: false, label: 'No spaces allowed', pattern: /^\S+$/ }
  };

  static passwordValidator(control: AbstractControl): ValidationErrors | null {
    const value = control.value;
    if (!value) {
      return null;
    }

    const errors: ValidationErrors = {};

    // Minimum length: 12 characters
    if (value.length < 12) {
      errors['minLength'] = { requiredLength: 12, actualLength: value.length };
    }

    // Must contain lowercase letter
    if (!/[a-z]/.test(value)) {
      errors['lowercase'] = true;
    }

    // Must contain uppercase letter
    if (!/[A-Z]/.test(value)) {
      errors['uppercase'] = true;
    }

    // Must contain number
    if (!/[0-9]/.test(value)) { // NOSONAR
      errors['number'] = true;
    }

    // Must contain special character
    if (!/[!@#$%^&*(),.?":{}|<>_\-+=[\]\\//~`]/.test(value)) { // NOSONAR
      errors['specialChar'] = true;
    }

    // No spaces allowed
    if (/\s/.test(value)) {
      errors['noSpaces'] = true;
    }

    return Object.keys(errors).length > 0 ? errors : null;
  }

  static nameValidator(control: AbstractControl): ValidationErrors | null {
    const value = control.value;
    if (!value) {
      return null; // Let required validator handle empty values
    }

    const errors: ValidationErrors = {};

    // Only letters and spaces allowed
    if (!/^[a-zA-Z0-9\s\-_]+$/.test(value)) {
      errors['pattern'] = true;
    }

    // Minimum length: 2 characters
    if (value.length < 2) {
      errors['minLength'] = { requiredLength: 2, actualLength: value.length };
    }

    // Maximum length: 50 characters
    if (value.length > 50) {
      errors['maxLength'] = { requiredLength: 50, actualLength: value.length };
    }

    return Object.keys(errors).length > 0 ? errors : null;
  }

  static phoneValidator(control: AbstractControl): ValidationErrors | null {
    const value = control.value;
    if (!value) {
      return null; // Phone is optional
    }

    const errors: ValidationErrors = {};

    // Remove any non-digit characters for validation
    const digitsOnly = value.replace(/\D/g, '');

    // Must be 10 digits for Indian phone numbers
    if (digitsOnly.length !== 10) {
      errors['phoneLength'] = { requiredLength: 10, actualLength: digitsOnly.length };
    }

    // Must start with 6, 7, 8, or 9 for Indian mobile numbers
    if (!/^[6-9]/.test(digitsOnly)) {
      errors['phonePattern'] = true;
    }

    return Object.keys(errors).length > 0 ? errors : null;
  }

  addUserForm: FormGroup = this.fb.group({
    name: ["", [
      Validators.required,
      AddUserComponent.nameValidator
    ]],
    last_name: ["", [
      Validators.required,
      AddUserComponent.nameValidator
    ]],
    email: ["", [
      Validators.required,
      Validators.email,
      Validators.pattern(/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/)
    ]],
    password: [""],
    phone_no: ["", [AddUserComponent.phoneValidator]],
    status: [null, Validators.required],
    role: [{ id: 'USER', itemName: 'USER' }],
    terminal: [null],
    merchant: [null, Validators.required],
    locked: [false],

  });

  ngOnInit(): void {
    this.isLocked = false; // Ensure locked is false on init
    this.initializeAccessData();
    this.updatePasswordValidation();

    // Initialize form with default values
    this.resetForm();

    this.terminalOptions = this.terminals();
    this.merchantOptions = this.merchants();
    this.allTerminals = this.terminals();

    // Listen to merchant changes to filter terminals and disable terminal control accordingly
    this.addUserForm.get('merchant')?.valueChanges.subscribe((selectedMerchant) => {
      this.onMerchantChange(selectedMerchant);

      // Determine if a single merchant is selected (support object or array)
      let singleMerchantSelected = false;
      if (Array.isArray(selectedMerchant)) {
        singleMerchantSelected = selectedMerchant.length === 1;
      } else if (selectedMerchant !== null && selectedMerchant !== undefined && typeof selectedMerchant === 'object') {
        singleMerchantSelected = !!(selectedMerchant.id || selectedMerchant._id);
      } else if (selectedMerchant !== null && selectedMerchant !== undefined) {
        // primitive value (including 0) -> treat as single selected
        singleMerchantSelected = true;
      }

      const terminalControl = this.addUserForm.get('terminal');
      if (singleMerchantSelected) {
        terminalControl?.enable();
      } else {
        // multiple or none -> disable and clear terminal selection
        terminalControl?.disable();
        this.addUserForm.get('terminal')?.setValue(null);
      }
    });

    // Subscribe to password field changes to update requirements
    this.addUserForm.get('password')?.valueChanges.subscribe(value => {
      this.updatePasswordRequirements(value || '');
    });
  }


  ngOnChanges(changes: SimpleChanges): void {
    this.handleMerchantsChange(changes['merchants']);
    this.handleTerminalsChange(changes['terminals']);
    this.handleAccessRolesChange(changes['accessRoles']);
    this.handleUserDataChange(changes['userData']);
    this.handleEditModeChange(changes['editMode']);
    this.loadUserIfNeeded();
  }

  private handleMerchantsChange(change: any): void {
    if (!change) return;

    this.merchantOptions = this.merchants();
    if (this.userData() && this.editMode()) {
      this.ensureMerchantBinding();
    }
  }

  private transformRoleField(formValue: any): void {
    if (formValue.role) {
      // If role is an object from VmsSelect
      if (typeof formValue.role === 'object') {
        formValue.role = formValue.role.itemName; // or .id if backend expects that
      }
    }
  }

  private handleTerminalsChange(change: any): void {
    if (!change) return;

    this.allTerminals = this.terminals();
    this.terminalOptions = this.terminals();
    if (this.userData() && this.editMode()) {
      this.ensureTerminalBinding();
    }
  }

  private handleAccessRolesChange(change: any): void {
    if (change) {
      this.initializeAccessData();
    }
  }

  onLockSwitchChange(event: any) {
    this.isLocked = event;
    this.addUserForm.get('locked')?.setValue(event);


    // Disable locked control when false
    const lockedControl = this.addUserForm.get('locked');
    if (lockedControl) {
      if (!this.isLocked) {
        lockedControl.disable();
      } else {
        lockedControl.enable();
      }
    }
  }
  private handleUserDataChange(change: any): void {
    if (!change) return;

    if (change.currentValue === null) {
      this.resetForm();
      this.initializeAccessData();
    } else {
      this.bindUserDataToForm(change.currentValue);
    }
  }

  private handleEditModeChange(change: any): void {
    if (!change) return;

    if (!change.currentValue && change.previousValue) {
      this.resetForm();
      this.initializeAccessData();
      this.isLocked = false; // Reset locked state when switching to add mode
    }
    this.updatePasswordValidation();
  }

  private loadUserIfNeeded(): void {
    const userId = this.userId();
    if (this.editMode() && userId && !this.userData()) {
      this.loadUserById(userId);
    }
  }

  updatePasswordValidation(): void {
    const passwordControl = this.addUserForm.get('password');
    const lockedControl = this.addUserForm.get('locked');

    if (passwordControl) {
      if (this.editMode()) {
        // In edit mode, remove password field completely
        passwordControl.setValidators([]);
        passwordControl.setValue('');
        passwordControl.disable();
      } else {
        // In add mode, password is required and must meet all criteria
        passwordControl.setValidators([
          Validators.required,
          AddUserComponent.passwordValidator
        ]);
        passwordControl.enable();
      }
      passwordControl.updateValueAndValidity();
    }

    // Disable locked switch when locked is false
    if (lockedControl) {
      if (!this.isLocked) {
        lockedControl.disable();
      } else {
        lockedControl.enable();
      }
    }
  }

  /**
   * Handle merchant selection change and filter terminals accordingly
   */
  onMerchantChange(selectedMerchant: any): void {
    // Support merchant being an array (multi-select), a single object, or primitive id
    if (selectedMerchant === null || selectedMerchant === undefined) {
      this.terminalOptions = [];
      this.addUserForm.get('terminal')?.setValue(null);
      this.addUserForm.get('terminal')?.disable();
      return;
    }

    let merchantId: string | number | null = null;
    if (Array.isArray(selectedMerchant)) {
      if (selectedMerchant.length === 1) {
        merchantId = selectedMerchant[0]?.id ?? selectedMerchant[0]?._id ?? selectedMerchant[0];
      } else {
        // Multiple merchants selected -> disable terminal and clear options
        this.terminalOptions = [];
        this.addUserForm.get('terminal')?.setValue(null);
        this.addUserForm.get('terminal')?.disable();
        return;
      }
    } else if (selectedMerchant !== null && selectedMerchant !== undefined && typeof selectedMerchant === 'object') {
      merchantId = selectedMerchant.id ?? selectedMerchant._id ?? null;
    } else {
      // primitive (string/number) - accept 0 as valid id
      merchantId = selectedMerchant;
    }

    if (merchantId === null || merchantId === undefined) {
      this.terminalOptions = [];
      this.addUserForm.get('terminal')?.setValue(null);
      this.addUserForm.get('terminal')?.disable();
      return;
    }

    // Single merchant -> enable terminal and load terminals for that merchant
    this.addUserForm.get('terminal')?.enable();
    this.loadTerminalsForMerchant(String(merchantId));
  }

  /**
   * Load terminals filtered by merchant ID
   */
  private loadTerminalsForMerchant(merchantId: string): void {
    const filterModel = {
      model: "terminals",
      filters: {
        merchant: merchantId // Filter by merchant
      },
      sortby: "createdAt",
      page: 0,
      pagesize: 100,
      sortdirection: -1,
      fields: ["name", "_id", "merchant"]
    };

    const rid = localStorage.getItem('rid');
    if (rid) {
      (filterModel as any).xuser = { rid: rid };
    }

    // Tokens are now in httpOnly cookies - no need to retrieve or set headers manually

    this.apiService.post("/base/filter", filterModel).subscribe({
      next: (result: any) => {
        // support multiple response shapes: { items:[...] } or { status:true, items:[...] } or plain array
        const items = result?.items ?? result?.data?.items ?? (Array.isArray(result) ? result : []);
        const terminalsArray = Array.isArray(items) ? items : [];
        this.terminalOptions = terminalsArray.map((terminal: any) => ({
          id: terminal._id || terminal.id,
          itemName: terminal.name || terminal.itemName
        })) || [];

        // Reset terminal selection when merchant changes
        // But keep existing terminals if in edit mode and they belong to selected merchant
        if (!this.editMode()) {
          this.addUserForm.get('terminal')?.setValue(null);
        } else {
          // In edit mode, validate if current terminals belong to new merchant
          const currentTerminals = this.addUserForm.get('terminal')?.value;
          if (currentTerminals && Array.isArray(currentTerminals)) {
            const validTerminalIds = this.terminalOptions.map(t => t.id);
            const filteredTerminals = currentTerminals.filter((t: any) =>
              validTerminalIds.includes(t.id)
            );
            this.addUserForm.get('terminal')?.setValue(filteredTerminals.length > 0 ? filteredTerminals : null);
          }
        }
      },
      error: (err) => {
        console.error('Error loading terminals for merchant:', err);
        this.terminalOptions = [];
        this.addUserForm.get('terminal')?.setValue(null);
      }
    });
  }


  // Method to update password requirements based on current value
  updatePasswordRequirements(password: string): void {
    this.passwordRequirements.minLength.met = this.passwordRequirements.minLength.pattern.test(password);
    this.passwordRequirements.uppercase.met = this.passwordRequirements.uppercase.pattern.test(password);
    this.passwordRequirements.lowercase.met = this.passwordRequirements.lowercase.pattern.test(password);
    this.passwordRequirements.number.met = this.passwordRequirements.number.pattern.test(password);
    this.passwordRequirements.specialChar.met = this.passwordRequirements.specialChar.pattern.test(password);
    this.passwordRequirements.noSpaces.met = this.passwordRequirements.noSpaces.pattern.test(password);
  }

  // Check if all password requirements are met
  allPasswordRequirementsMet(): boolean {
    return Object.values(this.passwordRequirements).every(req => req.met);
  }

  // Helper method to get validation error messages
  getErrorMessage(controlName: string): string {
    const control = this.addUserForm.get(controlName);
    if (!control?.errors || !control?.touched) {
      return '';
    }

    const errors = control.errors;

    if (errors['required']) {
      return `${this.getFieldDisplayName(controlName)} is required`;
    }

    return this.getFieldSpecificError(controlName, errors);
  }

  private getFieldSpecificError(controlName: string, errors: ValidationErrors): string {
    switch (controlName) {
      case 'password':
        return this.getPasswordError(errors);
      case 'name':
      case 'last_name':
        return this.getNameError(errors);
      case 'email':
        return this.getEmailError(errors);
      case 'phone_no':
        return this.getPhoneError(errors);
      default:
        return '';
    }
  }

  private getPasswordError(errors: ValidationErrors): string {
    if (errors['minLength']) {
      return 'Password must be at least 12 characters long';
    }
    if (errors['lowercase']) {
      return 'Password must contain at least one lowercase letter';
    }
    if (errors['uppercase']) {
      return 'Password must contain at least one uppercase letter';
    }
    if (errors['number']) {
      return 'Password must contain at least one number';
    }
    if (errors['specialChar']) {
      return 'Password must contain at least one special character';
    }
    if (errors['noSpaces']) {
      return 'Password must not contain spaces';
    }
    return '';
  }

  private getNameError(errors: ValidationErrors): string {
    if (errors['pattern']) {
      return 'Only letters and spaces are allowed';
    }
    if (errors['minLength']) {
      return 'Must be at least 2 characters long';
    }
    if (errors['maxLength']) {
      return 'Must not exceed 50 characters';
    }
    return '';
  }

  private getEmailError(errors: ValidationErrors): string {
    if (errors['email'] || errors['pattern']) {
      return 'Please enter a valid email address';
    }
    return '';
  }

  private getPhoneError(errors: ValidationErrors): string {
    if (errors['phoneLength']) {
      return 'Phone number must be exactly 10 digits';
    }
    if (errors['phonePattern']) {
      return 'Phone number must start with 6, 7, 8, or 9';
    }
    return '';
  }

  private getFieldDisplayName(controlName: string): string {
    const fieldNames: { [key: string]: string } = {
      'name': 'First Name',
      'last_name': 'Last Name',
      'email': 'Email',
      'password': 'Password',// NOSONAR 
      'phone_no': 'Phone Number',
      'status': 'Status',
      'terminal': 'Terminal',
      'merchant': 'Merchant'
    };
    return fieldNames[controlName] || controlName;
  }

  // Check if form field has error
  hasError(controlName: string): boolean {
    const control = this.addUserForm.get(controlName);
    return !!(control && control.errors && control.touched); // NOSONAR
  }

  initializeAccessData(): void {
    const accessRoles = this.accessRoles();
    if (!accessRoles || !Array.isArray(accessRoles)) {
      return;
    }

    this.accessData = [];
    let rowIndex = 1;

    accessRoles.forEach((role: any) => {
      // Add main menu item
      this.accessData.push({
        id: rowIndex++,
        permission: role.title,
        access: 'Disabled',
        permissionKey: role.id,
        isEnabled: false,
        isMainMenu: true
      });

      // Add submenu items if they exist
      if (role.submenu && Array.isArray(role.submenu)) {
        role.submenu.forEach((submenu: any) => {
          this.accessData.push({
            id: rowIndex++,
            permission: `${role.title} > ${submenu.title}`,
            access: 'Disabled',
            permissionKey: submenu.id,
            isEnabled: false,
            isMainMenu: false,
            parentKey: role.id
          });
        });
      }
    });
  }

  bindUserDataToForm(userData: any): void {
    if (!userData) return;
    // Handle locked status - default to false if null/undefined
    this.isLocked = userData.locked === true ? true : false;

    // Process merchant data first
    let processedMerchant: any = null;
    if (userData.rid !== undefined && userData.rid !== null) {
      if (Array.isArray(userData.rid)) {
        // Map array of rid to merchantOptions objects (or unknown placeholders)
        processedMerchant = userData.rid.map((ridVal: any) => {
          const match = this.merchantOptions.find(option => option.id === ridVal);
          return match || { id: ridVal, itemName: `Unknown Merchant (${ridVal})` };
        });
      } else {
        // Single rid value (primitive or string)
        const matchingMerchant = this.merchantOptions.find(option => option.id === userData.rid);
        const singleMerchantObj = matchingMerchant ?? { id: userData.rid, itemName: `Unknown Merchant (${userData.rid})` };
        // always make merchant an array for the select component
        processedMerchant = [singleMerchantObj];
      }
    }

    console.log('Processed merchant data:', processedMerchant);

    // Patch form values (excluding password and terminal in edit mode initially)
    const formData: any = {
      name: userData.name || "",
      last_name: userData.last_name || "",
      email: userData.email || "",
      phone_no: userData.phone_no || "",
      status: userData.status === true || userData.status === "Active"
        ? { id: 1, itemName: "Active" }
        : { id: 2, itemName: "Suspended" },
      terminal: null, // Will be set after loading merchant terminals (if single)
      merchant: processedMerchant ?? [],
      role: userData.role ? { id: userData.role, itemName: userData.role } : { id: 'USER', itemName: 'USER' },
      locked: this.isLocked
    };

    this.addUserForm.patchValue(formData);

    // Bind access permissions from userData to the accessData array
    if (userData.access && typeof userData.access === 'object') {
      this.bindAccessPermissions(userData.access);
    }

    // Load terminals for the selected merchant, then process terminal data
    if (processedMerchant && Array.isArray(processedMerchant)) {
      if (processedMerchant.length === 1) {
        const singleId = processedMerchant[0].id;
        this.addUserForm.get('terminal')?.enable();
        this.loadTerminalsForMerchant(String(singleId));
      } else {
        // multiple merchants -> disable terminal and clear options
        this.terminalOptions = [];
        this.addUserForm.get('terminal')?.setValue(null);
        this.addUserForm.get('terminal')?.disable();
      }
    }
  }

  /**
   * Bind access permissions from user data to the accessData table
   */
  private bindAccessPermissions(access: any): void {
    this.selectedAccessRows.clear();

    this.accessData.forEach(item => {
      const permissionKey = item['permissionKey'] as string;

      // Check if this permission exists in the user's access object and is enabled
      if (access[permissionKey] === true) {
        item['isEnabled'] = true;
        item['access'] = 'Enabled';
        this.selectedAccessRows.add(item.id);
      } else {
        item['isEnabled'] = false;
        item['access'] = 'Disabled';
      }
    });
  }

  formatPermissionName(key: string): string {
    return key.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  }

  onAccessChange(row: TableRow, event: Event): void {
    const target = event.target as HTMLInputElement;
    const checked = target.checked;

    const index = this.accessData.findIndex(item => item.id === row.id);
    if (index !== -1) {
      this.accessData[index]['isEnabled'] = checked;
      this.accessData[index]['access'] = checked ? 'Enabled' : 'Disabled';

      // Update selected rows set
      if (checked) {
        this.selectedAccessRows.add(row.id);
      } else {
        this.selectedAccessRows.delete(row.id);
      }
    }
  }

  onAllAccessChange(event: Event): void {
    const target = event.target as HTMLInputElement;
    const checked = target.checked;

    this.selectedAccessRows.clear();
    this.accessData.forEach(item => {
      item['isEnabled'] = checked;
      item['access'] = checked ? 'Enabled' : 'Disabled';
      if (checked) {
        this.selectedAccessRows.add(item.id);
      }
    });
  }

  isAccessRowSelected(rowId: string | number): boolean {
    return this.selectedAccessRows.has(rowId);
  }

  isAllAccessSelected(): boolean {
    return this.accessData.length > 0 && this.accessData.every(row => this.selectedAccessRows.has(row.id));
  }

  onSave(event: Event) {
    event.preventDefault();
    this.onSubmit();
  }

  onSubmit() {
    this.markAllFieldsAsTouched();

    if (this.addUserForm.valid) {
      const formValue = this.prepareFormData();
      this.submitUserData(formValue);
    } else {
      this.handleInvalidForm();
    }
  }

  private markAllFieldsAsTouched(): void {
    Object.keys(this.addUserForm.controls).forEach(key => {
      this.addUserForm.get(key)?.markAsTouched();
    });
  }

  private prepareFormData(): any {
    const formValue = { ...this.addUserForm.value };

    this.handleEditModeData(formValue);
    this.transformFormFields(formValue);
    this.transformAccessData(formValue);
    this.transformRoleField(formValue);

    // Ensure locked value is included (even if control is disabled)
    formValue.locked = this.isLocked;

    return formValue;
  }

  private handleEditModeData(formValue: any): void {
    const userData = this.userData();
    const userId = this.userId();
    if (this.editMode() && (userId || userData?._id)) {
      formValue._id = userId || userData._id; // NOSONAR
      delete formValue.password;
    }
  }

  private transformFormFields(formValue: any): void {
    formValue.status = formValue.status?.id === 1;
    this.transformMerchantField(formValue);
    this.transformTerminalField(formValue);
  }

  private transformMerchantField(formValue: any): void {
    if (!formValue.merchant && !formValue.rid) return;

    // If merchant is an array (multi-select), map to array of ids
    if (Array.isArray(formValue.merchant)) {
      formValue.rid = formValue.merchant
        .map((m: any) => m?.id ?? m?._id ?? m)
        .filter((v: any) => v !== undefined && v !== null);
    } else if (typeof formValue.merchant === 'object') {
      // Single merchant object -> put id into array
      const id = formValue.merchant.id ?? formValue.merchant._id ?? null;
      formValue.rid = id !== null ? [id] : [];
    } else {
      // Primitive value (string/id) -> single-element array
      formValue.rid = [formValue.merchant];
    }

    // remove merchant field so backend reads rid array
    delete formValue.merchant;
  }

  private transformTerminalField(formValue: any): void {
    if (!formValue.terminal) return;

    if (Array.isArray(formValue.terminal)) {
      formValue.terminal = formValue.terminal.map((t: any) => ({
        _id: t.id || t._id,
        name: t.itemName || t.name
      }));

    } else {
      formValue.terminal = [{
        _id: formValue.terminal.id || formValue.terminal._id,
        name: formValue.terminal.itemName || formValue.terminal.name
      }];
    }
  }

  private transformAccessData(formValue: any): void {
    // Build hierarchical access structure with routes and order for merchant panel sidebar rendering.
    // Structure: { parentPageId: { enabled, label, route, icon, order, children: { childPageId: { enabled, label, route, icon, order } } } }
    const hierarchical: Record<string, any> = {};
    const flat: Record<string, boolean> = {};

    // Build a lookup from accessRoles to get route/label/icon/order info
    const roleInfoMap: Record<string, { title: string; page: string; icon?: string; order?: number }> = {};
    const parentChildMap: Record<string, { title: string; page: string; icon?: string; order?: number; submenu: any[] }> = {};

    const accessRoles = this.accessRoles();
    if (accessRoles && Array.isArray(accessRoles)) {
      accessRoles.forEach((role: any, parentIdx: number) => {
        roleInfoMap[role.id] = { title: role.title, page: role.page || '', icon: role.icon || '', order: role.order ?? parentIdx };
        parentChildMap[role.id] = { title: role.title, page: role.page || '', icon: role.icon || '', order: role.order ?? parentIdx, submenu: role.submenu || [] };
        if (role.submenu && Array.isArray(role.submenu)) {
          role.submenu.forEach((sub: any, childIdx: number) => {
            roleInfoMap[sub.id] = { title: sub.title, page: sub.page || '', icon: sub.icon || '', order: sub.order ?? childIdx };
          });
        }
      });
    }

    this.accessData.forEach(item => {
      const key = item['permissionKey'] as string;
      const enabled = item['isEnabled'] as boolean;
      flat[key] = enabled;

      if (item['isMainMenu']) {
        // Top-level / parent item
        const info = roleInfoMap[key] || { title: key, page: '', icon: '', order: 0 };
        if (!hierarchical[key]) {
          hierarchical[key] = { enabled, label: info.title, route: info.page, icon: info.icon || '', order: info.order ?? 0, children: {} };
        } else {
          hierarchical[key].enabled = enabled;
          hierarchical[key].label = info.title;
          hierarchical[key].route = info.page;
          hierarchical[key].icon = info.icon || '';
          hierarchical[key].order = info.order ?? 0;
        }
      } else if (item['parentKey']) {
        // Child item
        const parentKey = item['parentKey'] as string;
        const info = roleInfoMap[key] || { title: key, page: '', icon: '', order: 0 };
        if (!hierarchical[parentKey]) {
          const parentInfo = roleInfoMap[parentKey] || { title: parentKey, page: '', icon: '', order: 0 };
          hierarchical[parentKey] = { enabled: false, label: parentInfo.title, route: parentInfo.page, icon: parentInfo.icon || '', order: parentInfo.order ?? 0, children: {} };
        }
        hierarchical[parentKey].children[key] = { enabled, label: info.title, route: info.page, icon: info.icon || '', order: info.order ?? 0 };
      }
    });

    // Store both formats
    formValue.access = flat;
    formValue.access_hierarchy = hierarchical;
  }

  private submitUserData(formValue: any): void {

    const rid = localStorage.getItem('rid');
    const payload = {
      model: "merchant_login",
      data: formValue,
      xuser: rid ? { rid: rid } : undefined
    };

    // Tokens are now in httpOnly cookies - no need to retrieve or set headers manually

    this.apiService.post("/base/usercreate", payload).subscribe({
      next: (res: any) => this.handleSubmitSuccess(res),
      error: (error) => this.handleSubmitError(error)
    });
  }


  private handleSubmitSuccess(res: any): void {
    if (res.status !== false) {
      const successMessage = this.editMode() ? 'User updated successfully!' : 'User added successfully!';
      this.userAdded.emit(successMessage);
      if (!this.editMode()) {
        this.resetForm();
      }
    } else {
      const errorMessage = this.getApiErrorMessage(res.message);
      console.error('API Error:', errorMessage);
      this.userError.emit(errorMessage);
    }
  }

  private getApiErrorMessage(message: string): string {
    if (message === 'Email already exist.') {
      return "A user with this email already exists";
    }
    if (message === 'Name must be unique.') {
      return "A user with this name already exists";
    }
    return message || "Failed to save user";
  }

  private handleSubmitError(error: any): void {
    console.error("Error saving user:", error);
    const errorMessage = this.extractErrorMessage(error);
    this.userError.emit(errorMessage);
  }

  private extractErrorMessage(error: any): string {
    if (error?.error?.details) {
      return error.error.details;
    }
    if (error?.error?.message) {
      return error.error.message;
    }
    if (error.message) {
      return error.message;
    }
    return "An unexpected error occurred while saving the user";
  }

  private handleInvalidForm(): void {
    console.warn("Form is invalid");
    const firstErrorField = Object.keys(this.addUserForm.controls).find(key =>
      this.addUserForm.get(key)?.errors
    );
    if (firstErrorField) {
      console.error(`Validation error in ${firstErrorField}:`, this.getErrorMessage(firstErrorField));
    }
  }

  resetForm(): void {
    // Clear all form values first
    this.addUserForm.reset({
      name: null,
      last_name: null,
      email: null,
      password: null,
      phone_no: null,
      status: null,
      role: { id: 'USER', itemName: 'USER' },
      terminal: null,
      merchant: [],
      locked: false,
    });

    this.selectedAccessRows.clear();

    // Mark all fields as untouched and pristine
    Object.keys(this.addUserForm.controls).forEach(key => {
      const control = this.addUserForm.get(key);
      control?.markAsUntouched();
      control?.markAsPristine();
      control?.setValue(null);
    });

    // Enable password field for add mode
    const passwordControl = this.addUserForm.get('password');
    if (passwordControl) {
      passwordControl.enable();
      passwordControl.setValue('');
    }

    // Reset access data to default disabled state
    this.accessData.forEach(item => {
      item['isEnabled'] = false;
      item['access'] = 'Disabled';
    });

    // Reset password requirements
    this.updatePasswordRequirements('');

    // Update password validation for add mode
    this.updatePasswordValidation();
  }

  loadUserById(id: string) {
    this.apiService
      .get("/user_management/user_management/byid/" + id)
      .subscribe({
        next: (res: any) => {
          this.bindUserDataToForm(res);
        },
        error: (err) => {
          console.error("Failed to load user data", err);
        },
      });
  }

  // Helper method to ensure terminal binding works correctly
  private ensureTerminalBinding(): void {
    const userData = this.userData();
    if (userData && this.terminalOptions.length > 0 && this.editMode()) {
      // Process terminals again with available options
      let processedTerminals: any[] = [];
      if (userData.terminal && Array.isArray(userData.terminal)) {
        processedTerminals = userData.terminal
          .filter((t: any) => t && (typeof t === 'string' || (typeof t === 'object' && (t._id || t.id))))
          .map((t: any) => {
            if (typeof t === 'string') {
              const matchingTerminal = this.terminalOptions.find(option => option.id === t);
              return {
                id: t,
                itemName: matchingTerminal ? matchingTerminal.itemName : `Unknown Terminal (${t})`
              };
            } else {
              return {
                id: t._id || t.id,
                itemName: t.name || t.itemName || 'Unknown Terminal'
              };
            }
          });
      }

      this.addUserForm.patchValue({ terminal: processedTerminals });
    }
  }

  // Helper method to ensure merchant binding works correctly
  private ensureMerchantBinding(): void {
    const userData = this.userData();
    if (userData && this.merchantOptions.length > 0 && this.editMode()) {
      let processedMerchant = null;
      if (userData.rid) {
        const matchingMerchant = this.merchantOptions.find(option => option.id === this.userData().rid);
        if (matchingMerchant) {
          processedMerchant = matchingMerchant;
        } else {
          processedMerchant = {
            id: userData.rid,
            itemName: `Unknown Merchant (${userData.rid})`
          };
        }
      }

      this.addUserForm.patchValue({ merchant: processedMerchant });
    }
  }
}



