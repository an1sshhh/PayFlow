// PayFlow design system - every pf- component, grouped like the folders.
// Feature pages import from here:
//   import { PfButtonComponent, PfTableComponent, PfTableColumn } from '../shared/components';
// (The shell imports components by their direct path to keep the initial bundle small.)

// ── Form components ────────────────────────────────────────────────────────
export { PfControlBase } from './forms-components/pf-control.base';
export { PfInputComponent } from './forms-components/pf-input/pf-input.component';
export type { PfInputType, PfInputValue } from './forms-components/pf-input/pf-input.component';
export { PfSelectComponent } from './forms-components/pf-select/pf-select.component';
export type { PfSelectValue } from './forms-components/pf-select/pf-select.component';
export { PfMultiSelectComponent } from './forms-components/pf-multi-select/pf-multi-select.component';
export type { PfMultiSelectValue } from './forms-components/pf-multi-select/pf-multi-select.component';
export { PfCheckboxComponent } from './forms-components/pf-checkbox/pf-checkbox.component';
export { PfSwitchComponent } from './forms-components/pf-switch/pf-switch.component';
export { PfTextAreaComponent } from './forms-components/pf-text-area/pf-text-area.component';
export { PfButtonComponent } from './forms-components/pf-button/pf-button.component';
export type {
  PfButtonSize,
  PfButtonVariant,
} from './forms-components/pf-button/pf-button.component';
export { PfDatePickerComponent } from './forms-components/pf-date-picker/pf-date-picker.component';
export type { PfDatePickerMode } from './forms-components/pf-date-picker/pf-date-picker.component';
export { PfSearchBarComponent } from './forms-components/pf-search-bar/pf-search-bar.component';
export { PfValidationMessageComponent } from './forms-components/pf-validation-message/pf-validation-message.component';
export { PfFieldGroupComponent } from './forms-components/pf-field-group/pf-field-group.component';
export { PfPasswordChecklistComponent } from './forms-components/pf-password-checklist/pf-password-checklist.component';

// ── Data components ────────────────────────────────────────────────────────
export { PfTableComponent } from './data-components/pf-table/pf-table.component';
export {
  PfTableCellDirective,
  PfTableExpandDirective,
} from './data-components/pf-table/pf-table.directives';
export type {
  PfTableCellContext,
  PfTableExpandContext,
} from './data-components/pf-table/pf-table.directives';
export type {
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableColumnType,
} from './data-components/pf-table/pf-table.model';
export { PfChartComponent } from './data-components/pf-chart/pf-chart.component';
export type {
  PfChartSeries,
  PfChartSlice,
  PfChartType,
  PfChartValueFormat,
} from './data-components/pf-chart/pf-chart.model';
export { PfStatsWidgetComponent } from './data-components/pf-stats-widget/pf-stats-widget.component';
export type {
  PfStatFormat,
  PfStatTrend,
} from './data-components/pf-stats-widget/pf-stats-widget.component';
export { PfTimelineComponent } from './data-components/pf-timeline/pf-timeline.component';
export type { PfTimelineItem } from './data-components/pf-timeline/pf-timeline.component';
export { PfListViewComponent } from './data-components/pf-list-view/pf-list-view.component';
export type {
  PfListItem,
  PfListItemType,
} from './data-components/pf-list-view/pf-list-view.component';
export { PfJsonViewerComponent } from './data-components/pf-json-viewer/pf-json-viewer.component';

// ── UI components ──────────────────────────────────────────────────────────
export { PfBadgeComponent } from './ui-components/pf-badge/pf-badge.component';
export {
  BADGE_STYLES,
  badgeLabel,
  resolveBadgeStyle,
} from './ui-components/pf-badge/pf-badge.mapping';
export type { BadgeDomain, BadgeStyle, BadgeTone } from './ui-components/pf-badge/pf-badge.mapping';
export { PfChipComponent } from './ui-components/pf-chip/pf-chip.component';
export { PfEmptyStateComponent } from './ui-components/pf-empty-state/pf-empty-state.component';
export { PfIconComponent, PF_ICON_NAMES } from './ui-components/pf-icon/pf-icon.component';
export type { IconName } from './ui-components/pf-icon/pf-icon.component';
export { PfSpinnerComponent } from './ui-components/pf-spinner/pf-spinner.component';
export { PfTooltipComponent } from './ui-components/pf-tooltip/pf-tooltip.component';
export { PfProgressBarComponent } from './ui-components/pf-progress-bar/pf-progress-bar.component';
export { PfTabsComponent } from './ui-components/pf-tabs/pf-tabs.component';
export type { PfTab } from './ui-components/pf-tabs/pf-tabs.component';
export { PfCopyButtonComponent } from './ui-components/pf-copy-button/pf-copy-button.component';

// ── Layout components ──────────────────────────────────────────────────────
export { PfDrawerComponent } from './layout-components/pf-drawer/pf-drawer.component';
export { PfCardComponent } from './layout-components/pf-card/pf-card.component';
export { PfPageHeaderComponent } from './layout-components/pf-page-header/pf-page-header.component';
export { PfModalComponent } from './layout-components/pf-modal/pf-modal.component';
export type { PfModalSize } from './layout-components/pf-modal/pf-modal.component';

// ── Notification components ────────────────────────────────────────────────
export { PfConfirmationDialogComponent } from './notification-components/pf-confirmation-dialog/pf-confirmation-dialog.component';
export { PfNotificationBannerComponent } from './notification-components/pf-notification-banner/pf-notification-banner.component';
export type { PfBannerTone } from './notification-components/pf-notification-banner/pf-notification-banner.component';
export { PfSnackbarComponent } from './notification-components/pf-snackbar/pf-snackbar.component';
export { PfApiPendingBannerComponent } from './notification-components/pf-api-pending-banner/pf-api-pending-banner.component';

// ── Navigation components ──────────────────────────────────────────────────
export { PfPaginationComponent } from './navigation-components/pf-pagination/pf-pagination.component';
export { PfBreadcrumbComponent } from './navigation-components/pf-breadcrumb/pf-breadcrumb.component';
export type { BreadcrumbItem } from './navigation-components/pf-breadcrumb/pf-breadcrumb.component';
