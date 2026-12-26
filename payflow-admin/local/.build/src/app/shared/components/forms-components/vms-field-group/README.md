# VmsFieldGroup Component

A styled wrapper component that combines two inline form components (typically a country code dropdown and phone number input) to appear as a single unified input field.

## Features

- ✅ Accepts optional label and error message
- ✅ Projects exactly two child components using `<ng-content>`
- ✅ Creates unified border with rounded corners
- ✅ Adds vertical divider between components
- ✅ Proper alignment and responsive design
- ✅ Error state styling with red border and message
- ✅ Removes styling conflicts from nested components

## Usage

### Basic Phone Number Field
```html
<vms-field-group label="Mobile Number" width="350px">
  <vms-select 
    [options]="countryOptions"
    [value]="'+91'"
    placeholder="Code"
    [searchable]="false"
    style="width: 120px;">
  </vms-select>
  <vms-input 
    placeholder="Enter Your Mobile Number"
    type="tel">
  </vms-input>
</vms-field-group>
```

### With Error State
```html
<vms-field-group 
  label="Mobile Number" 
  errorMessage="Please enter a valid mobile number"
  width="350px">
  <vms-select 
    [options]="countryOptions"
    [value]="'+91'"
    placeholder="Code"
    [searchable]="false"
    style="width: 120px;">
  </vms-select>
  <vms-input 
    placeholder="Enter Your Mobile Number"
    type="tel">
  </vms-input>
</vms-field-group>
```

### Email with Domain Selection
```html
<vms-field-group label="Email Address" width="400px">
  <vms-input 
    placeholder="username"
    type="text">
  </vms-input>
  <vms-select 
    [options]="domainOptions"
    [value]="'@gmail.com'"
    placeholder="Domain"
    [searchable]="false"
    style="width: 160px;">
  </vms-select>
</vms-field-group>
```

### Custom Width
```html
<vms-field-group label="Phone Number" width="500px">
  <vms-select 
    [options]="countryOptions"
    [value]="'+1'"
    placeholder="Country Code"
    [searchable]="false"
    style="width: 150px;">
  </vms-select>
  <vms-input 
    placeholder="Enter Your Phone Number Here"
    type="tel">
  </vms-input>
</vms-field-group>
```

## API

### Inputs

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| `label` | `string` | `undefined` | Optional label displayed above the field group |
| `errorMessage` | `string` | `undefined` | Optional error message displayed below the field group. Also applies error styling to border |
| `width` | `string` | `'350px'` | Width of the field group container. Accepts any valid CSS width value |

### Content Projection

The component expects exactly two child components to be projected:
- First child: Typically a dropdown/select (fixed width)
- Second child: Typically an input field (flexible width)

## Styling

The component automatically:
- Removes borders from nested components
- Creates a unified border around both components
- Adds a vertical divider between components
- Applies error styling when `errorMessage` is provided
- Handles focus states properly
- Responsive design for mobile devices

## Notes

- The component uses `::ng-deep` to override nested component styles
- Error messages from nested components are hidden to avoid duplication
- The first component should have a fixed width for best results
- Mobile responsive: stacks components vertically on small screens