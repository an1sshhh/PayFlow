import {
  Component,
  inject,
  OnInit,
  OnChanges,
  SimpleChanges,
  ChangeDetectorRef,
  input,
  output
} from "@angular/core";

import { PfButtonComponent, PfIconComponent, PfInputComponent, PfModalActionsComponent, PfSelectComponent, PfSpinnerComponent, PfSwitchComponent } from '../../../ui';
import { FormGroup, FormBuilder, Validators, ReactiveFormsModule } from "@angular/forms";
import { ApiService } from "../../../shared/services/api.service";

@Component({
  selector: "app-add-user",
  imports: [PfButtonComponent, PfIconComponent, PfInputComponent, PfModalActionsComponent, PfSelectComponent, PfSpinnerComponent, PfSwitchComponent, ReactiveFormsModule],
  templateUrl: "./add-user.component.html",
  styleUrl: "./add-user.component.scss",
})
export class AddUserComponent implements OnInit, OnChanges {
  readonly editMode = input(false);
  readonly userData = input<any>(null);
  readonly userId = input<string | null>(null);
  readonly userAdded = output<any>(); //NOSONAR
  readonly cancel = output<void>(); //NOSONAR

  statusOptions = [
    { id: 1, itemName: "Active" },
    { id: 2, itemName: "Suspended" },
  ];
  rolesOptions: any[] = [];
  isLoading = false;
  isLocked = false;
  private readonly apiService = inject(ApiService);
  private readonly fb = inject(FormBuilder);
  private readonly cdr = inject(ChangeDetectorRef);

  addUserForm: FormGroup = this.fb.group({
    name: ["", Validators.required],
    email: ["", [Validators.required, Validators.email]],
    phone_no: [
      "",
      [
        Validators.minLength(10),
        Validators.maxLength(10),
        Validators.pattern(/^[0-9]+$/), // NOSONAR
      ],
    ],
    role: [null, Validators.required],
    status: [null, Validators.required],
    password: [
      "",
      [
        Validators.required,
        Validators.minLength(12), // NOSONAR - Changed to 12
        Validators.pattern( //NOSONAR
          /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/  // NOSONAR
        ),
      ],
    ],
  });

  ngOnInit(): void {
    this.isLoading = true;
    if (!this.editMode() && !this.userId()) {
      this.resetFormForCreateMode();
      this.isLoading = false; // No loading needed for create mode initially
    }
    this.loadRoles();
  }

  ngOnChanges(changes: SimpleChanges): void {
    const userId = this.userId();
    if (changes["userId"]) {
      const userId = this.userId();
      if (userId) {
        this.isLoading = true;
        this.loadUserById(userId);
      } else {
        this.resetFormForCreateMode();
        this.isLoading = false;
      }
    }
    const editMode = this.editMode();
    if (changes["editMode"]) {
      if (editMode) {
        // In edit mode, remove password validation and make role optional
        this.addUserForm.get("password")?.clearValidators(); // NOSONAR
        this.addUserForm.get("password")?.updateValueAndValidity();
        this.addUserForm.get("role")?.clearValidators();
        this.addUserForm.get("role")?.updateValueAndValidity();
      } else {
        // In create mode, reset form and add password validation and make role required
        this.resetFormForCreateMode();
        this.isLoading = false; // No loading needed for create mode
      }
    }

    if (editMode && userId) {
      this.isLoading = true;
      this.loadUserById(userId);
    }
  }

  loadRoles() {
    this.apiService
      .post("/base/list", {
        model: "role",
        fields: ["name", "_id"],
      })
      .subscribe({
        next: (res: any) => {
          this.rolesOptions = res.data.items.map((role: any) => ({
            id: role._id,
            itemName: role.name,
          }));
          // Only set loading to false if not in edit mode (roles loading should not block edit mode loading)
          if (!this.editMode()) {
            this.isLoading = false;
          }
        },
        error: (error) => {
          console.error("Error fetching roles:", error);
          if (!this.editMode()) {
            this.isLoading = false;
          }
        },
      });
  }

  onSave(event: Event) {
    event.preventDefault();

    // Mark all fields as touched to show validation errors
    this.markFormGroupTouched();

    if (this.addUserForm.valid) {
      const formValue = { ...this.addUserForm.value };

      // Handle edit mode - exclude password if not provided
      const userId = this.userId();
      if (this.editMode() && userId) {
        formValue._id = userId;
        // Remove password from payload if in edit mode (password should not be updated)
        delete formValue.password;

        // Add locked status - inverted from isLocked (if isLocked is true, locked should be false after unlock)
        formValue.isLocked = this.isLocked;
      } else {
        // For new users, ensure password is provided
        if (!formValue.password || formValue.password.trim() === "") { // NOSONAR
          console.warn("Password is required for new users");
          this.userAdded.emit({
            status: false,
            message: "Password is required",
          });
          return; // NOSONAR
        }
      }

      // Convert status to boolean
      formValue.status = formValue.status?.id === 1;

      // Handle role - extract ID if it's an object
      formValue.role = formValue.role?.id || formValue.role;

      const payload = {
        model: "user_management",
        data: formValue,
      };

      const endpoint = "/user_management/create";

      this.apiService.post(endpoint, payload).subscribe({
        next: (res: any) => {
          // Check if the response indicates a failure
          if (res.status === false) {
            console.error("User save failed:", res);
            this.userAdded.emit({
              status: false,
              message: res.message || `Failed to ${this.editMode() ? "update" : "create"} user`,
            });
            return;
          }

          const editMode = this.editMode();
          this.userAdded.emit({
            status: true,
            message: `User ${editMode ? "updated" : "created"} successfully`,
          });
          if (!editMode) {
            this.addUserForm.reset();
          }
        },
        error: (error) => {
          console.error("Error saving user:", error);
          const errorMessage =
            error?.error?.message ||
            `Failed to ${this.editMode() ? "update" : "create"} user`;
          this.userAdded.emit({
            status: false,
            message: errorMessage,
          });
        },
      });
    } else {
      console.warn("Form is invalid");
      // Get specific validation errors
      const errors = this.getFormValidationErrors();
      const errorMessage =
        errors.length > 0
          ? errors[0]
          : "Please fill in all required fields correctly";
      this.userAdded.emit({
        status: false,
        message: errorMessage,
      });
    }
  }

  // Helper method to mark all fields as touched
  private markFormGroupTouched(): void {
    Object.keys(this.addUserForm.controls).forEach((key) => {
      const control = this.addUserForm.get(key);
      control?.markAsTouched();
    });
  }

  // Helper method to get specific validation errors
  private getFormValidationErrors(): string[] {
    return Object.keys(this.addUserForm.controls)
      .map((key) => this.collectErrorsForControl(key))
      .reduce((acc, cur) => acc.concat(cur), []);
  }

  private collectErrorsForControl(key: string): string[] {
    const control = this.addUserForm.get(key);
    if (!control || !control.invalid || !control.touched) return [];

    const errors = control.errors || {};

    const handlers: Record<string, (e: any) => string[]> = {
      name: (e) => (e.required ? ["Name is required"] : []),
      email: (e) => {
        const msgs: string[] = [];
        if (e.required) msgs.push("Email is required");
        if (e.email) msgs.push("Please enter a valid email address");
        return msgs;
      },
      phone_no: (e) => {
        const msgs: string[] = [];
        if (e.minlength || e.maxlength)
          msgs.push("Phone number must be exactly 10 digits");
        if (e.pattern) msgs.push("Phone number must contain only digits");
        return msgs;
      },
      role: (e) => (e.required ? ["Please select a role"] : []),
      status: (e) => (e.required ? ["Please select a status"] : []),
      password: (e) => {
        const msgs: string[] = [];
        if (e.required) msgs.push("Password is required");
        if (e.minlength)
          msgs.push("Password must be at least 12 characters long");
        if (e.pattern)
          msgs.push(
            "Password must contain uppercase, lowercase, number and special character"
          );
        return msgs;
      },
    };

    return handlers[key] ? handlers[key](errors) : [];
  }

  /** What is wrong with a field, once the person has touched it. */
  errorOf(key: string): string {
    const control = this.addUserForm.get(key);
    if (!control?.invalid || !(control.dirty || control.touched)) return "";
    const errors = control.errors ?? {};
    const messages: Record<string, Record<string, string>> = {
      name: { required: "Name is required" },
      email: { required: "Email is required", email: "Please enter a valid email address" },
      phone_no: {
        minlength: "Phone number must be at least 10 digits",
        maxlength: "Phone number cannot exceed 10 digits",
        pattern: "Please enter a valid phone number (digits only)",
      },
      role: { required: "Please select a role" },
      status: { required: "Please select a status" },
    };
    return Object.entries(messages[key] ?? {}).filter(([error]) => errors[error]).map(([, text]) => text).join(". ");
  }

  get showPasswordRules(): boolean {
    const control = this.addUserForm.get("password");
    return !!(control?.dirty || control?.touched);
  }

  get passwordRules(): { label: string; met: boolean }[] {
    return [
      { label: "At least 12 characters", met: this.isPasswordLengthValid() },
      { label: "One uppercase letter", met: this.hasUppercase() },
      { label: "One lowercase letter", met: this.hasLowercase() },
      { label: "One number", met: this.hasNumber() },
      { label: "One special character (@$!%*?&)", met: this.hasSpecialCharacter() },
      { label: "No common patterns (admin, password, qwerty, etc.)", met: this.hasNoDisallowedPatterns() },
      { label: "No sequential characters (123456, abcdef)", met: this.hasNoSequentialCharacters() },
      { label: "No keyboard patterns (qwerty, asdfgh)", met: this.hasNoKeyboardPatterns() },
    ];
  }

  // Password validation helper methods
  isPasswordLengthValid(): boolean {
    const password = this.addUserForm.get("password")?.value || "";
    return password.length >= 12;
  }

  hasUppercase(): boolean {
    const password = this.addUserForm.get("password")?.value || "";
    return /[A-Z]/.test(password);
  }

  hasLowercase(): boolean {
    const password = this.addUserForm.get("password")?.value || "";
    return /[a-z]/.test(password);
  }

  hasNumber(): boolean {
    const password = this.addUserForm.get("password")?.value || "";
    return /\d/.test(password);
  }

  hasSpecialCharacter(): boolean {
    const password = this.addUserForm.get("password")?.value || "";
    return /[@$!%*?&]/.test(password);
  }

  hasNoDisallowedPatterns(): boolean {
    const password = this.addUserForm.get("password")?.value || "";
    const disallowedPatterns = [
      'admin', 'password', 'qwerty', 'letmein', 'welcome', 'monkey',
      'abc123', '123456', '123456789', '12345678', 'qwerty123',
      'admin123', 'admin@123', 'qwerty@123'
    ];
    return !disallowedPatterns.some(pattern =>
      password.toLowerCase().includes(pattern)
    );
  }

  hasNoSequentialCharacters(): boolean {
    const password = this.addUserForm.get("password")?.value || "";
    const sequentialRegex = /(0123456|123456|234567|345678|456789|567890|abcdef|qwerty|asdfgh)/i;
    return !sequentialRegex.test(password);
  }

  hasNoKeyboardPatterns(): boolean {
    const password = this.addUserForm.get("password")?.value || "";
    const keyboardPattern = /(qwerty|asdfgh|zxcvbn)[0-9]{0,6}/i;
    return !keyboardPattern.test(password);
  }

  getPasswordValue(): string {
    return this.addUserForm.get("password")?.value || "";
  }

  onLockSwitchChange(isLocked: boolean): void {
    // Only allow switching off (unlocking), not switching on (locking)
    if (!isLocked) {
      this.isLocked = false;
      // Here you can add API call to unlock the account if needed
    }
  }

  loadUserById(id: string) {
    this.apiService
      .get("/user_management/user_management/byid/" + id)
      .subscribe({
        next: (res: any) => {
          this.isLoading = false;
          const user = res;

          // Capture isLocked status from API response
          this.isLocked = user.isLocked || false;

          this.addUserForm.patchValue({
            name: user.name,
            email: user.email,
            phone_no: user.phone_no || "",
            role: user.role || null,
            status:
              user.status === true || user.status === "Active" // NOSONAR
                ? { id: 1, itemName: "Active" }
                : { id: 2, itemName: "Suspended" },
            // Don't set password value in edit mode
            password: "",
          });

          // Clear password validators and disable password field for edit mode
          const passwordControl = this.addUserForm.get("password");
          if (passwordControl) {
            passwordControl.clearValidators();
            passwordControl.updateValueAndValidity();
            passwordControl.setValue(""); // Clear any existing value
          }

          this.cdr.detectChanges();
        },
        error: (err) => {
          console.error("Failed to load user data", err);
          this.isLoading = false;
        },
      });
  }

  resetForm(): void {
    this.resetFormForCreateMode();
  }

  resetFormForCreateMode(): void {
    this.addUserForm.reset();
    this.isLoading = false;
    this.isLocked = false;

    // Reset form to initial state with default values
    this.addUserForm.patchValue({
      name: "",
      email: "",
      phone_no: "",
      role: null,
      status: null,
      password: "",
    });

    // Re-apply password validation for create mode
    const passwordControl = this.addUserForm.get("password");
    if (passwordControl) {
      passwordControl.setValidators([
        Validators.required,
        Validators.minLength(12),
        Validators.pattern(
          /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/
        ),
      ]);
    }

    // Re-apply role validation
    const roleControl = this.addUserForm.get("role");
    if (roleControl) {
      roleControl.setValidators([Validators.required]);
    }

    // Mark all fields as untouched and pristine to prevent initial error display
    Object.keys(this.addUserForm.controls).forEach((key) => {
      const control = this.addUserForm.get(key);
      control?.markAsUntouched();
      control?.markAsPristine();
      control?.setErrors(null); // Clear any existing errors
    });

    // Reset the entire form state
    this.addUserForm.markAsUntouched();
    this.addUserForm.markAsPristine();

    // Update validity WITHOUT triggering error display
    Object.keys(this.addUserForm.controls).forEach((key) => {
      const control = this.addUserForm.get(key);
      control?.updateValueAndValidity({ emitEvent: false });
    });

    this.cdr.detectChanges();
  }
}
