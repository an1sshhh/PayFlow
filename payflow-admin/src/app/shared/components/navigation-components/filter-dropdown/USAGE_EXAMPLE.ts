// Updated Example usage of FilterDropdownNewComponent with ControlValueAccessor

// In your component.ts file:
import { Component, OnInit } from '@angular/core';
import { FormControl, FormGroup, FormBuilder, Validators } from '@angular/forms';

@Component({
  selector: 'app-example',
  template: `
    <div>
      <h2>Filter Dropdown Examples with ControlValueAccessor</h2>
      
      <!-- Using formControlName (Recommended) -->
      <form [formGroup]="myForm">
        <div class="form-group">
          <filter-dropdown
            formControlName="selectedCountry"
            label="Select Country"
            [data]="countries"
            [isMulti]="false"
            [enableSearch]="true"
            (onApply)="onCountryApply($event)">
          </filter-dropdown>
        </div>
        
        <div class="form-group">
          <filter-dropdown
            formControlName="selectedCities"
            label="Select Cities"
            [data]="cities"
            [isMulti]="true"
            [enableSearch]="true"
            (onApply)="onCitiesApply($event)">
          </filter-dropdown>
        </div>
        
        <div class="form-group">
          <filter-dropdown
            formControlName="selectedCategories"
            label="Select Categories"
            [data]="categories"
            [isMulti]="true"
            [enableSearch]="false"
            customClass="custom-dropdown"
            (onApply)="onCategoriesApply($event)">
          </filter-dropdown>
        </div>
        
        <div class="form-actions">
          <button type="button" (click)="patchFormValues()">Patch Form Values</button>
          <button type="button" (click)="resetForm()">Reset Form</button>
          <button type="button" (click)="disableForm()">Disable Form</button>
          <button type="button" (click)="enableForm()">Enable Form</button>
        </div>
      </form>
      
      <!-- Using standalone FormControl -->
      <div class="standalone-example">
        <h3>Standalone FormControl Example</h3>
        <filter-dropdown
          [control]="standaloneControl"
          label="Standalone Dropdown"
          [data]="countries"
          [isMulti]="false"
          [enableSearch]="true"
          (onApply)="onStandaloneApply($event)">
        </filter-dropdown>
      </div>
      
      <!-- Display Form Values -->
      <div class="form-values">
        <h3>Form Values:</h3>
        <pre>{{ myForm.value | json }}</pre>
        
        <h3>Form Status:</h3>
        <p>Valid: {{ myForm.valid }}</p>
        <p>Dirty: {{ myForm.dirty }}</p>
        <p>Touched: {{ myForm.touched }}</p>
        
        <h3>Standalone Control Value:</h3>
        <p>{{ standaloneControl.value | json }}</p>
      </div>
    </div>
  `
})
export class ExampleComponent implements OnInit {
  myForm: FormGroup;
  standaloneControl = new FormControl(null);

  countries = [
    { id: 1, itemName: 'United States' },
    { id: 2, itemName: 'Canada' },
    { id: 3, itemName: 'United Kingdom' },
    { id: 4, itemName: 'Germany' },
    { id: 5, itemName: 'France' }
  ];

  cities = [
    { id: 1, itemName: 'New York' },
    { id: 2, itemName: 'Los Angeles' },
    { id: 3, itemName: 'Chicago' },
    { id: 4, itemName: 'Houston' },
    { id: 5, itemName: 'Phoenix' }
  ];

  categories = [
    { id: 1, itemName: 'Technology' },
    { id: 2, itemName: 'Healthcare' },
    { id: 3, itemName: 'Finance' },
    { id: 4, itemName: 'Education' },
    { id: 5, itemName: 'Retail' }
  ];

  constructor(private fb: FormBuilder) { // NOSONAR
    this.myForm = this.fb.group({
      selectedCountry: [null, Validators.required],
      selectedCities: [[]],
      selectedCategories: [[]]
    });
  }

  ngOnInit() {
    // Set initial values using patchValue
    this.myForm.patchValue({
      selectedCountry: { id: 1, itemName: 'United States' },
      selectedCities: [{ id: 1, itemName: 'New York' }, { id: 3, itemName: 'Chicago' }]
    });

    // Set standalone control value
    this.standaloneControl.setValue({ id: 2, itemName: 'Canada' });

    // Listen to form changes
    this.myForm.valueChanges.subscribe(values => {
      console.log('Form values changed:', values);
    });
  }

  onCountryApply(selectedValue: any) {
    console.log('Country applied:', selectedValue);
  }

  onCitiesApply(selectedValues: any[]) {
    console.log('Cities applied:', selectedValues);
  }

  onCategoriesApply(selectedValues: any[]) {
    console.log('Categories applied:', selectedValues);
  }

  onStandaloneApply(selectedValue: any) {
    console.log('Standalone applied:', selectedValue);
  }

  patchFormValues() {
    // Demonstrates programmatic form value updates
    this.myForm.patchValue({
      selectedCountry: 3,
      selectedCities: [2, 4, 5],
      selectedCategories: [1, 3, 5]
    });
  }

  resetForm() {
    this.myForm.reset();
  }

  disableForm() {
    this.myForm.disable();
  }

  enableForm() {
    this.myForm.enable();
  }
}

// Key Benefits of ControlValueAccessor Implementation:

// 1. **Seamless Form Integration**: 
//    - Works with formControlName, formControl, and ngModel
//    - Automatic two-way data binding
//    - Integrates with Angular's form validation system

// 2. **Reactive Form Support**:
//    - Supports patchValue(), setValue(), reset()
//    - Responds to enable()/disable() calls
//    - Tracks form state (dirty, touched, valid, etc.)

// 3. **Template-Driven Forms**:
//    - Can be used with ngModel for template-driven forms
//    - Supports validation and error handling

// 4. **Programmatic Control**:
//    - Parent component can update values programmatically
//    - Component automatically reflects changes
//    - Maintains synchronization between form and component

// 5. **Accessibility**:
//    - Proper focus management
//    - Disabled state handling
//    - Form validation integration

// Usage Examples:

// Reactive Forms:
// <filter-dropdown formControlName="myField" [data]="data" ...></filter-dropdown>

// Template-Driven Forms:
// <filter-dropdown [(ngModel)]="selectedValue" [data]="data" ...></filter-dropdown>

// Standalone FormControl:
// <filter-dropdown [control]="myControl" [data]="data" ...></filter-dropdown>

// Form Validation:

