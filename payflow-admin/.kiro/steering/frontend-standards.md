---
inclusion: fileMatch
fileMatchPattern: "src/**"
---

# Frontend Development Standards — VMS Admin Panel

## Component Architecture

### File Organization
Every feature lives in its own directory under `src/app/`:
```
src/app/[feature-name]/
├── [feature-name].component.ts        # Main component
├── [feature-name].component.html       # Template
├── [feature-name].component.scss       # Component styles
├── [feature-name].service.ts           # Feature-specific service (if needed)
├── [feature-name].routes.ts            # Feature routes (if child routes needed)
└── [sub-component]/                    # Sub-components (if complex UI)
```

### Component Pattern (Standalone)
All new components MUST be standalone. No NgModules.

```typescript
import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';

@Component({
  selector: 'app-feature-name',
  standalone: true,
  imports: [CommonModule, FormsModule, ReactiveFormsModule],
  templateUrl: './feature-name.component.html',
  styleUrls: ['./feature-name.component.scss']
})
export class FeatureNameComponent {
  // Component logic
}
```

### Routing Pattern (Lazy-Loaded)
All feature routes are lazy-loaded in `src/app/app.routes.ts`:
```typescript
{
  path: 'feature-name',
  canActivate: [AuthGuard, adminPermissionGuard],
  data: { permission: { parentLabel: 'Category', childLabel: 'Feature Name' } },
  loadComponent: () => import('./feature-name/feature-name.component').then(c => c.FeatureNameComponent)
}
```

For features with child routes, export a routes constant:
```typescript
// feature-name.routes.ts
export const FEATURE_NAME_ROUTES: Routes = [...];
```
Then use `loadChildren` in app.routes.ts.

---

## VMS Design System — Reusable Components

### CRITICAL: Always use VMS shared components. Never create custom buttons, inputs, tables, etc.

### Form Components (from `src/app/shared/components/forms-components/`)
| Component | Selector | Use For |
|-----------|----------|---------|
| VmsInputComponent | `<vms-input>` | Text, number, email, password, URL inputs |
| VmsSelectComponent | `<vms-select>` | Dropdowns and select fields |
| VmsCheckboxComponent | `<vms-checkbox>` | Single checkboxes |
| VmsCheckboxGroupComponent | `<vms-checkbox-group>` | Multiple checkbox groups |
| VmsRadioGroupComponent | `<vms-radio-group>` | Radio button groups |
| VmsSwitchComponent | `<vms-switch>` | Toggle switches |
| VmsTextAreaComponent | `<vms-text-area>` | Multi-line text input |
| VmsButtonComponent | `<vms-button>` | All action buttons |
| VmsDatePickerComponent | `<vms-date-picker>` | Date selection |
| VmsDatetimePickerComponent | `<vms-datetime-picker>` | Date + time selection |
| VmsMonthPickerComponent | `<vms-month-picker>` | Month selection |
| VmsFileUploadComponent | `<vms-file-upload>` | File uploads |
| VmsSearchBarComponent | `<vms-search-bar>` | Search with suggestions |
| VmsMultiSelectComponent | `<vms-multi-select>` | Multi-select dropdowns |
| VmsFieldGroupComponent | `<vms-field-group>` | Grouping form fields |
| VmsFormGroupComponent | (styles only) | Form layout wrapper |
| VmsValidationMessageComponent | `<vms-validation-message>` | Validation error display |
| VmsRichTextEditorComponent | `<vms-rich-text-editor>` | WYSIWYG editor |
| VmsRuleTableComponent | `<vms-rule-table>` | Rule configuration tables |

### Data Display Components (from `src/app/shared/components/data-components/`)
| Component | Selector | Use For |
|-----------|----------|---------|
| VmsTableComponent | `<vms-table>` | All data tables with pagination, sorting, expandable rows |
| VmsChartComponent | `<vms-chart>` | Chart visualizations |
| VmsStatsWidgetComponent | `<vms-stats-widget>` | KPI/stats cards |
| VmsActivityFeedComponent | `<vms-activity-feed>` | Activity/event feeds |
| VmsTimelineComponent | `<vms-timeline>` | Timeline displays |
| VmsTreeViewComponent | `<vms-tree-view>` | Hierarchical tree data |
| VmsListViewComponent | `<vms-list-view>` | List displays |

### UI Components (from `src/app/shared/components/ui-components/`)
| Component | Selector | Use For |
|-----------|----------|---------|
| VmsAvatarComponent | `<vms-avatar>` | User avatars |
| VmsBadgeComponent | `<vms-badge>` | Status/count badges |
| VmsChipComponent | `<vms-chip>` | Tag chips |
| VmsEmptyStateComponent | `<vms-empty-state>` | Empty state messages |
| VmsIconComponent | `<vms-icon>` | SVG icons |
| VmsPopoverComponent | `<vms-popover>` | Popover/dropdown menus |
| VmsProgressBarComponent | `<vms-progress-bar>` | Progress indicators |
| VmsProgressIndicatorComponent | `<vms-progress-indicator>` | Step progress |
| VmsSpinnerComponent | `<vms-spinner>` | Loading spinners |
| VmsTooltipComponent | `<vms-tooltip>` | Hover tooltips |
| VmsStepWizardComponent | `<vms-step-wizard>` | Multi-step wizards |

### Layout Components
| Component | Selector | Use For |
|-----------|----------|---------|
| VmsDrawerComponent | `<vms-drawer>` | Side drawers/panels |
| VmsKanbanBoardComponent | `<vms-kanban-board>` | Kanban boards |

### Notification Components
| Component | Selector | Use For |
|-----------|----------|---------|
| VmsConfirmationDialogComponent | `<vms-confirmation-dialog>` | Confirm actions |
| VmsNotificationBannerComponent | `<vms-notification-banner>` | Page-level banners |
| VmsSnackbarComponent | `<vms-snackbar>` | Toast messages |

---

## VMS Table Usage Pattern

```typescript
import { VmsTableComponent, TableColumn, TableRow } from 'src/app/shared/components/data-components/vms-table/vms-table.component';

// Define columns
columns: TableColumn[] = [
  { key: 'name', label: 'Name', type: 'text' },
  { key: 'status', label: 'Status', type: 'badge', badgeMapping: { colors: { 'active': 'active', 'inactive': 'inactive' } } },
  { key: 'createdAt', label: 'Created', type: 'date', filterFormat: 'dd/MM/yyyy' },
  { key: 'actions', label: 'Actions', type: 'action' }
];

// Define action options
options: ActionOption[] = [
  { label: 'View', route: '/feature/:id', binding: ['id'] },
  { label: 'Edit', icon: 'edit' }
];
```

```html
<vms-table
  [columns]="columns"
  [data]="tableData"
  [options]="options"
  [loading]="isLoading"
  [expandable]="true"
  [expanded_columns]="expandedColumns"
  emptyMessage="No records found"
  (actionClicked)="onAction($event)"
  (rowSelected)="onRowSelect($event)">
</vms-table>
```

---

## Theming & CSS Variables

### MANDATORY: Use CSS custom properties. Never hardcode colors.

```scss
// ✅ CORRECT
.header { color: var(--font_color_title); }
.card { border: 1px solid var(--card_border_color); }
.btn-primary { background: var(--color_primary); }

// ❌ WRONG
.header { color: #0D1B2A; }
.card { border: 1px solid #E3E3E3; }
.btn-primary { background: #1A5FBE; }
```

### Color Palette (CSS Variables)
| Variable | Value | Usage |
|----------|-------|-------|
| `--color_primary` | #1A5FBE | Primary actions, links, active states |
| `--color_primary_dark` | #14488F | Hover states, dark variant |
| `--color_primary_navy` | #0D1B2A | Headings, sidebar, dark backgrounds |
| `--color_accent_green` | #3CB371 | Success states, positive indicators |
| `--color_secondary` | #ffffff | White backgrounds |
| `--color_light_background` | #EAF1FB | Light blue backgrounds, cards |
| `--font_color_primary` | #1A5FBE | Primary text links |
| `--font_color_secondary` | #505050 | Body/paragraph text |
| `--font_color_tertiary` | #0D1B2A | Dark emphasis text |
| `--input_border_color` | #A9A9A9 | Input borders (normal) |
| `--card_border_color` | #E3E3E3 | Card/container borders |

### Typography
| Variable | Value | Usage |
|----------|-------|-------|
| `--font_family` | 'Inter', sans-serif | ALL text |
| `--font_size_header` | 32px | Page titles |
| `--font_size_18` | 18px | Section headings |
| `--font_size_16` | 16px | Sub-headings |
| `--font_size_14` | 14px | Body text, labels, buttons |
| `--font_size_12` | 12px | Captions, helper text |
| `--font_weight_400` | 400 | Normal text |
| `--font_weight_500` | 500 | Medium emphasis |
| `--font_weight_600` | 600 | Bold/headings |

### Spacing System
Use consistent spacing multiples of 4px:
```scss
$spacing-xs: 4px;
$spacing-sm: 8px;
$spacing-md: 16px;
$spacing-lg: 24px;
$spacing-xl: 32px;
$spacing-2xl: 48px;
```

---

## Mobile Responsiveness (PWA-Like)

### Breakpoints
```scss
// Mobile-first approach
$breakpoint-sm: 576px;
$breakpoint-md: 768px;
$breakpoint-lg: 992px;
$breakpoint-xl: 1200px;

@mixin mobile { @media (max-width: #{$breakpoint-md - 1px}) { @content; } }
@mixin tablet { @media (min-width: $breakpoint-md) and (max-width: #{$breakpoint-lg - 1px}) { @content; } }
@mixin desktop { @media (min-width: $breakpoint-lg) { @content; } }
```

### Responsive Rules
1. **Tables**: On mobile, use horizontal scroll or switch to card layout
2. **Forms**: Stack fields vertically on mobile (full width)
3. **Sidebar**: Collapse to hamburger menu on mobile
4. **Cards/Grid**: Use CSS Grid with auto-fit for responsive grids
5. **Font sizes**: Use relative units (rem) that scale
6. **Touch targets**: Minimum 44x44px for all clickable elements
7. **Padding**: Reduce page padding on mobile (16px vs 32px desktop)

```scss
// Example responsive page layout
.page-container {
  padding: var(--spacing-xl);
  
  @include mobile {
    padding: var(--spacing-md);
  }
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: var(--spacing-md);
  
  @include mobile {
    grid-template-columns: 1fr;
  }
}
```

---

## HTTP Service Pattern

### Use `ApiService` for ALL API calls (from `src/app/shared/services/api.service.ts`)

```typescript
import { ApiService } from 'src/app/shared/services/api.service';

@Injectable({ providedIn: 'root' })
export class FeatureService {
  constructor(private readonly api: ApiService) {}

  getItems() {
    return this.api.get<ItemType[]>('feature/items');
  }

  createItem(data: CreateItemDto) {
    return this.api.post<ItemType>('feature/create', data);
  }

  updateItem(id: string, data: UpdateItemDto) {
    return this.api.put<ItemType>(`feature/update/${id}`, data);
  }

  deleteItem(id: string) {
    return this.api.delete<void>(`feature/delete/${id}`);
  }
}
```

### API Response Interface
```typescript
interface ApiResponse<T> {
  status: boolean;
  message: string;
  data: T;
  error: null | { code: number; type: string; details: string };
  pagination?: { currentPage: number; limit: number; totalPages: number; totalItems: number };
}
```

---

## Form Handling (Reactive Forms)

```typescript
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';

export class FeatureComponent {
  form: FormGroup;

  constructor(private readonly fb: FormBuilder) {
    this.form = this.fb.group({
      name: ['', [Validators.required, Validators.minLength(3)]],
      email: ['', [Validators.required, Validators.email]],
      status: ['active', Validators.required]
    });
  }

  onSubmit() {
    if (this.form.valid) {
      // submit
    }
  }
}
```

---

## Page Layout Standard

Every feature page follows this structure:
```html
<!-- Page Header -->
<div class="page-header">
  <h2>Page Title</h2>
  <div class="page-actions">
    <vms-button label="Add New" (clicked)="openCreate()"></vms-button>
  </div>
</div>

<!-- Filters Section (if applicable) -->
<div class="filters-section">
  <vms-input placeholder="Search..." (valueChange)="onSearch($event)"></vms-input>
  <vms-select [options]="statusOptions" (valueChange)="onFilter($event)"></vms-select>
</div>

<!-- Data Table -->
<vms-table [columns]="columns" [data]="data" [loading]="loading"></vms-table>

<!-- Pagination -->
<div class="pagination-wrapper">
  <!-- pagination controls -->
</div>
```

---

## Shared Services

| Service | Location | Purpose |
|---------|----------|---------|
| ApiService | `shared/services/api.service.ts` | HTTP calls with loading state |
| AuthService | `shared/services/auth.service.ts` | Authentication & token management |
| EncryptionService | `shared/services/encryption.service.ts` | AES-GCM + RSA encryption |
| StorageService | `shared/services/storage.service.ts` | localStorage/sessionStorage |
| ToasterService | `shared/services/toaster.service.ts` | Toast notifications |
| DialogService | `shared/services/dialog.service.ts` | Modal dialogs |
| UserService | `shared/services/user.service.ts` | Current user state |

---

## DO NOT

- ❌ Create custom input/button/table components — use VMS shared components
- ❌ Hardcode colors — use CSS variables
- ❌ Use `any` type — properly type everything
- ❌ Use NgModules — standalone components only
- ❌ Inline large templates — use templateUrl
- ❌ Put business logic in components — extract to services
- ❌ Import directly from `@angular/material` — use VMS wrappers
- ❌ Use `px` for font sizes — use the CSS variables
- ❌ Skip loading states — every API call shows a spinner/skeleton
- ❌ Ignore mobile — every page must be responsive
