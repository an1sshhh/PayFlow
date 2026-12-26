// VMS Components - Organized by Category

// =============================================================================
// 📦 Layout Components
// =============================================================================
export { VmsDrawerComponent } from './layout-components/vms-drawer/vms-drawer.component';
export { VmsKanbanBoardComponent } from './layout-components/vms-kanban-board/vms-kanban-board.component';

// =============================================================================
// 📋 Form Components  
// =============================================================================
export { VmsDateFilterComponent } from './navigation-components/vms-date-filter/vms-date-filter.component';
export { VmsDatetimePickerComponent } from './form-components/vms-datetime-picker/vms-datetime-picker.component';
export { VmsFileUploadComponent } from './form-components/vms-file-upload/vms-file-upload.component';
export { VmsMultiSelectComponent } from './form-components/vms-multi-select/vms-multi-select.component';
export { VmsSearchBarComponent } from './form-components/vms-search-bar/vms-search-bar.component';

// =============================================================================
// 🧩 UI Components
// =============================================================================
export { VmsPopoverComponent } from './ui-components/vms-popover/vms-popover.component';

// =============================================================================
// 📊 Data Display Components
// =============================================================================
export { VmsActivityFeedComponent } from './data-display-components/vms-activity-feed/vms-activity-feed.component';
export { VmsChartComponent } from './data-display-components/vms-chart/vms-chart.component';
export { VmsStatsWidgetComponent } from './data-display-components/vms-stats-widget/vms-stats-widget.component';

// =============================================================================
// ⚠️ Feedback & Notification Components
// =============================================================================
export { VmsConfirmationDialogComponent } from './feedback-notification-components/vms-confirmation-dialog/vms-confirmation-dialog.component';
export { VmsNotificationBannerComponent } from './feedback-notification-components/vms-notification-banner/vms-notification-banner.component';
export { VmsSnackbarComponent } from './feedback-notification-components/vms-snackbar/vms-snackbar.component';

// =============================================================================
// Type Exports
// =============================================================================
export type { ActivityItem } from './data-display-components/vms-activity-feed/vms-activity-feed.component';
export type { ConfirmationConfig } from './feedback-notification-components/vms-confirmation-dialog/vms-confirmation-dialog.component';
export type { SearchSuggestion } from './form-components/vms-search-bar/vms-search-bar.component';
export type { ChartData } from './data-display-components/vms-chart/vms-chart.component';
export type { StatWidgetConfig } from './data-display-components/vms-stats-widget/vms-stats-widget.component';
export type { KanbanColumn, KanbanCard } from './layout-components/vms-kanban-board/vms-kanban-board.component';

// =============================================================================
// NOTE: Additional components exist but need to be verified for proper exports
// Many components were moved from their original locations and may need
// their export statements to be updated before they can be included here.
// =============================================================================
