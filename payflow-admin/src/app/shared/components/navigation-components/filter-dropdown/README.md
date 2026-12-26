# Filter Dropdown New Component

A comprehensive Angular dropdown component with single/multi-select capabilities, search functionality, and full Angular Reactive Forms integration using ControlValueAccessor.

## Features

- ✅ **Single/Multi Selection**: Toggle between single and multi-select modes
- ✅ **Search Functionality**: Built-in search to filter items
- ✅ **ControlValueAccessor**: Full integration with Angular forms (formControlName, ngModel)
- ✅ **Reactive Forms Integration**: Full FormControl binding and synchronization
- ✅ **Select All**: Automatic "Select All" option for multi-select mode
- ✅ **Apply/Reset Actions**: User-controlled selection application
- ✅ **Custom Styling**: Support for custom CSS classes
- ✅ **Event Handling**: Emits selected values only on Apply action
- ✅ **Form Validation**: Integrates with Angular's form validation system
- ✅ **Disabled State**: Supports enable/disable functionality
- ✅ **Accessibility**: Focus management and keyboard navigation
- ✅ **Responsive Design**: Mobile-friendly layout

## Properties

### Inputs

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| `data` | `DropdownItem[]` | `[]` | Array of objects with `Id` and `itemName` properties |
| `label` | `string` | `''` | Label text displayed above the dropdown |
| `customClass` | `string` | `''` | Optional custom CSS class for styling |
| `isMulti` | `boolean` | `false` | Enable multi-select mode with checkboxes |
| `enableSearch` | `boolean` | `false` | Show search input for filtering items |
| `control` | `FormControl` | `new FormControl()` | Optional FormControl (use for standalone controls) |

### Outputs

| Property | Type | Description |
|----------|------|-------------|
| `onApply` | `EventEmitter<any>` | Emits selected value(s) when Apply button is clicked |

### Data Format

```typescript
interface DropdownItem {
  id: number;
  itemName: string | number;
}
```

## Usage Examples

### Reactive Forms (Recommended)

```html
<form [formGroup]="myForm">
  <filter-dropdown
    formControlName="selectedCountry"
    label="Select Country"
    [data]="countries"
    [isMulti]="false"
    [enableSearch]="true"
    (onApply)="onCountrySelect($event)">
  </filter-dropdown>
  
  <filter-dropdown
    formControlName="selectedCities"
    label="Select Cities"
    [data]="cities"
    [isMulti]="true"
    [enableSearch]="true"
    (onApply)="onCitiesSelect($event)">
  </filter-dropdown>
</form>
```

### Template-Driven Forms

```html
<filter-dropdown
  [(ngModel)]="selectedValue"
  name="myDropdown"
  label="Select Item"
  [data]="items"
  [isMulti]="false"
  [enableSearch]="true"
  (onApply)="onItemSelect($event)">
</filter-dropdown>
```

### Standalone FormControl

```html
<filter-dropdown
  [control]="myControl"
  label="Select Categories"
  [data]="categories"
  [isMulti]="true"
  [enableSearch]="false"
  (onApply)="onCategoriesSelect($event)">
</filter-dropdown>
```

### Component TypeScript

```typescript
import { Component, OnInit } from '@angular/core';
import { FormControl, FormGroup, FormBuilder, Validators } from '@angular/forms';

@Component({
  selector: 'app-example',
  templateUrl: './example.component.html'
})
export class ExampleComponent implements OnInit {
  myForm: FormGroup;
  myControl = new FormControl(null);
  
  countries = [
    { id: 1, itemName: 'United States' },
    { id: 2, itemName: 'Canada' },
    { id: 3, itemName: 'United Kingdom' }
  ];
  
  cities = [
    { id: 1, itemName: 'New York' },
    { id: 2, itemName: 'Los Angeles' },
    { id: 3, itemName: 'Chicago' }
  ];
  
  constructor(private fb: FormBuilder) {
    this.myForm = this.fb.group({
      selectedCountry: [null, Validators.required],
      selectedCities: [[]]
    });
  }
  
  ngOnInit() {
    // Set initial values using patchValue
    this.myForm.patchValue({
      selectedCountry: 1,
      selectedCities: [1, 3]
    });
    
    // Set standalone control value
    this.myControl.setValue(2);
  }
  
  onCountrySelect(selectedValue: number) {
    console.log('Country selected:', selectedValue);
  }
  
  onCitiesSelect(selectedValues: number[]) {
    console.log('Cities selected:', selectedValues);
  }
  
  // Programmatic form manipulation
  patchFormValues() {
    this.myForm.patchValue({
      selectedCountry: 3,
      selectedCities: [2, 4, 5]
    });
  }
  
  resetForm() {
    this.myForm.reset();
  }
  
  disableForm() {
    this.myForm.disable(); // Component will automatically handle disabled state
  }
  
  enableForm() {
    this.myForm.enable();
  }
}
```

## ControlValueAccessor Benefits

### 1. **Seamless Form Integration**
- Works with `formControlName`, `formControl`, and `ngModel`
- Automatic two-way data binding
- Integrates with Angular's form validation system

### 2. **Reactive Form Support**
- Supports `patchValue()`, `setValue()`, `reset()`
- Responds to `enable()`/`disable()` calls
- Tracks form state (dirty, touched, valid, etc.)

### 3. **Programmatic Control**
- Parent component can update values programmatically
- Component automatically reflects changes
- Maintains synchronization between form and component

### 4. **Form Validation**
```typescript
this.myForm = this.fb.group({
  selectedItems: [[], [Validators.required, Validators.minLength(1)]]
});
```

## Behavior

### Single Select Mode (`isMulti: false`)
- Displays radio buttons for each item
- Only one item can be selected at a time
- Returns a single value (number or null)

### Multi Select Mode (`isMulti: true`)
- Displays checkboxes for each item
- Multiple items can be selected
- Shows "Select All" option at the top
- Returns an array of selected IDs

### Search Functionality (`enableSearch: true`)
- Shows a search input at the top of the dropdown
- Filters items based on `itemName` property
- Case-insensitive search
- Resets when dropdown is closed

### Form Integration
- Automatically syncs with Angular forms
- Updates form value only when Apply is clicked
- Reflects form changes from parent component
- Supports form validation and dirty state tracking
- Handles disabled state automatically

## Styling

The component uses plain CSS and can be customized using the `customClass` property:

```html
<filter-dropdown
  formControlName="myField"
  [customClass]="'my-custom-dropdown'"
  ...>
</filter-dropdown>
```

```css
.my-custom-dropdown .dropdown-toggle {
  border-color: #28a745;
}

.my-custom-dropdown .btn-apply {
  background-color: #28a745;
}
```

## Form Examples

### With Validation
```typescript
this.myForm = this.fb.group({
  requiredField: [null, Validators.required],
  multiField: [[], [Validators.required, Validators.minLength(2)]]
});
```

### Template with Error Handling
```html
<filter-dropdown
  formControlName="requiredField"
  [data]="data"
  label="Required Field"
  [isMulti]="false">
</filter-dropdown>
<div *ngIf="myForm.get('requiredField')?.invalid && myForm.get('requiredField')?.touched">
  <small class="text-danger">This field is required</small>
</div>
```

## Dependencies

- Angular 12+ (Reactive Forms)
- No external dependencies required
- Uses Angular Common Module features

## Browser Support

- Chrome 60+
- Firefox 55+
- Safari 12+
- Edge 79+

## License

This component is part of the VS-CC-Panel project.
