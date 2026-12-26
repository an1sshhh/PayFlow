import { Component, effect, computed, input, output, ChangeDetectionStrategy } from '@angular/core';


type TrendDirection = 'up' | 'down' | 'neutral';
type WidgetSize = 'small' | 'medium' | 'large';

export interface StatWidgetConfig {
  title: string;
  value: string | number;
  trend?: number;
  icon?: string;
  color?: string;
  subtitle?: string;
  prefix?: string;
  suffix?: string;
  target?: number;
  comparison?: {
    period: string;
    value: number;
  };
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-stats-widget',
  standalone: true,
  imports: [],
  template: `
    <div
      class="vms-stats-widget"
      [class]="getWidgetClasses()"
      [style.--widget-color]="computedColor()"
      (click)="onWidgetClick()"
      [attr.role]="clickable() ? 'button' : null"
      [attr.tabindex]="clickable() ? '0' : null"
      [attr.aria-label]="getAriaLabel()"
      (keydown.enter)="onWidgetClick()"
      (keydown.space)="onWidgetClick()">

      <!-- Header Section -->
      <div class="widget-header">
        <div class="title-section">
          <h3 class="widget-title">{{ title() }}</h3>
          @if (subtitle()) {
            <p class="widget-subtitle">{{ subtitle() }}</p>
          }
        </div>

        @if (icon() || showActions()) {
          <div class="header-actions">
            <!-- Icon -->
            @if (icon()) {
              <div class="widget-icon" [innerHTML]="getIconContent()"></div>
            }
            <!-- Action Menu -->
            @if (showActions()) {
              <div class="action-menu">
                <button
                  class="action-btn"
                  [attr.aria-label]="'Actions for ' + title()"
                  (click)="toggleActions($event)">
                  ⋯
                </button>
                @if (showActionMenu) {
                  <div class="action-dropdown">
                    @for (action of actions(); track trackByAction($index, action)) {
                      <button
                        class="action-item"
                        (click)="onActionClick(action, $event)">
                        {{ action.label }}
                      </button>
                    }
                  </div>
                }
              </div>
            }
          </div>
        }
      </div>

      <!-- Main Value Section -->
      <div class="widget-body">
        <div class="main-value">
          @if (prefix()) {
            <span class="value-prefix">{{ prefix() }}</span>
          }
          <span class="value-number" [class.animate]="animate()">{{ formattedValue() }}</span>
          @if (suffix()) {
            <span class="value-suffix">{{ suffix() }}</span>
          }
        </div>

        <!-- Trend Indicator -->
        @let trendValue = trend();
        @if (trendValue !== null && trendValue !== undefined) {
          <div class="trend-section">
            <div class="trend-indicator" [class]="getTrendClass()">
              <span class="trend-icon">{{ getTrendIcon() }}</span>
              <span class="trend-value">{{ formatTrend(trendValue) }}%</span>
              @if (comparison()) {
                <span class="trend-period">vs {{ comparison()?.period }}</span>
              }
            </div>
          </div>
        }

        <!-- Progress Bar -->
        @let targetValue = target();
        @if (targetValue && showProgress()) {
          <div class="progress-section">
            <div class="progress-bar">
              <div
                class="progress-fill"
                [style.width.%]="getProgressPercentage()"
                [class.animate]="animate()">
              </div>
            </div>
            <div class="progress-labels">
              <span class="progress-current">{{ formattedValue() }}</span>
              <span class="progress-target">{{ formatValue(targetValue) }}</span>
            </div>
          </div>
        }

        <!-- Additional Info -->
        @if (additionalInfo()?.length) {
          <div class="additional-info">
            @for (info of additionalInfo(); track trackByInfo($index, info)) {
              <div
                class="info-item">
                <span class="info-label">{{ info.label }}:</span>
                <span class="info-value">{{ info.value }}</span>
              </div>
            }
          </div>
        }
      </div>

      <!-- Footer Section -->
      @if (showFooter()) {
        <div class="widget-footer">
          @if (lastUpdated()) {
            <div class="last-updated">
              <span class="update-label">Last updated:</span>
              <span class="update-time">{{ formatLastUpdated(lastUpdated()!) }}</span>
            </div>
          }
          @if (showRefresh()) {
            <div class="refresh-section">
              <button
                class="refresh-btn"
                [class.loading]="isRefreshing"
                [disabled]="isRefreshing"
                (click)="onRefresh($event)"
                [attr.aria-label]="'Refresh ' + title()">
                <span class="refresh-icon" [class.spinning]="isRefreshing">↻</span>
              </button>
            </div>
          }
        </div>
      }

      <!-- Loading Overlay -->
      @if (loading()) {
        <div class="loading-overlay">
          <div class="loading-spinner"></div>
        </div>
      }
    </div>
    `,
  styleUrls: ['./vms-stats-widget.component.scss']
})
export class VmsStatsWidgetComponent {
  readonly title = input<string>('');
  readonly value = input<string | number>('');
  readonly trend = input<number | null>(null);
  readonly icon = input<string>('');
  readonly color = input<string>('');
  readonly subtitle = input<string>('');
  readonly prefix = input<string>('');
  readonly suffix = input<string>('');
  readonly target = input<number | null>(null);
  readonly size = input<WidgetSize>('medium');
  readonly animate = input<boolean>(true);
  readonly clickable = input<boolean>(false);
  readonly loading = input<boolean>(false);
  readonly showProgress = input<boolean>(false);
  readonly showActions = input<boolean>(false);
  readonly showFooter = input<boolean>(false);
  readonly showRefresh = input<boolean>(false);
  readonly lastUpdated = input<Date | string | null>(null);
  readonly comparison = input<{ period: string; value: number } | null>(null);
  readonly additionalInfo = input<Array<{ label: string; value: string }>>([]);
  readonly actions = input<Array<{ id: string; label: string; icon?: string }>>([]);

  readonly widgetClick = output<void>();
  readonly actionClick = output<{ actionId: string; widget: any }>();
  readonly refresh = output<void>();

  // Component state
  showActionMenu: boolean = false;
  isRefreshing: boolean = false;

  readonly formattedValue = computed(() => this.formatValue(this.value()));

  readonly computedColor = computed(() => {
    const color = this.color();
    if (color) return color;
    const trend = this.trend();
    if (trend !== null && trend !== undefined) {
      return trend >= 0 ? '#10b981' : '#395d85';
    }
    return '#1A5FBE';
  });

  constructor() {
    effect(() => {
      if (!this.loading()) {
        this.isRefreshing = false;
      }
    });
  }

  formatValue(value: string | number): string {
    if (typeof value === 'string') return value;
    
    if (typeof value === 'number') {
      // Format large numbers with K, M, B suffixes
      if (value >= 1000000000) {
        return (value / 1000000000).toFixed(1) + 'B';
      }
      if (value >= 1000000) {
        return (value / 1000000).toFixed(1) + 'M';
      }
      if (value >= 1000) {
        return (value / 1000).toFixed(1) + 'K';
      }
      return value.toLocaleString();
    }
    
    return String(value);
  }

  formatTrend(trend: number): string {
    return Math.abs(trend).toFixed(1);
  }

  formatLastUpdated(date: Date | string): string {
    const dateObj = date instanceof Date ? date : new Date(date);
    const now = new Date();
    const diffMs = now.getTime() - dateObj.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    
    return dateObj.toLocaleDateString();
  }

  // UI State Methods
  getWidgetClasses(): string {
    const classes = [`size-${this.size()}`];

    if (this.clickable()) classes.push('clickable');
    if (this.loading()) classes.push('loading');
    if (this.trend() !== null) classes.push(`trend-${this.getTrendDirection()}`);

    return classes.join(' ');
  }

  getTrendClass(): string {
    const direction = this.getTrendDirection();
    return `trend-${direction}`;
  }

  getTrendDirection(): TrendDirection {
    const trend = this.trend();
    if (trend === null || trend === undefined) return 'neutral';
    if (trend > 0) return 'up';
    if (trend < 0) return 'down';
    return 'neutral';
  }

  getTrendIcon(): string {
    const direction = this.getTrendDirection();
    switch (direction) {
      case 'up': return '▲';
      case 'down': return '▼';
      default: return '−';
    }
  }

  getProgressPercentage(): number {
    const target = this.target();
    const value = this.value();
    if (!target || typeof value !== 'number') return 0;
    return Math.min(100, (value / target) * 100);
  }

  getIconContent(): string {
    // Handle different icon formats
    const icon = this.icon();
    if (icon.startsWith('<')) {
      return icon; // SVG or HTML
    }
    if (icon.includes('fa-') || icon.includes('icon-')) {
      return `<i class="${icon}"></i>`; // Font icon classes
    }
    return icon; // Emoji or text
  }

  getAriaLabel(): string {
    let label = `${this.title()}: ${this.formattedValue()}`;

    const trend = this.trend();
    if (trend !== null && trend !== undefined) {
      const direction = this.getTrendDirection();
      label += `, trend ${direction} ${Math.abs(trend)}%`;
    }

    if (this.subtitle()) {
      label += `, ${this.subtitle()}`;
    }

    return label;
  }

  // Event Handlers
  onWidgetClick(): void {
    if (this.clickable() && !this.loading()) {
      this.widgetClick.emit();
    }
  }

  onActionClick(action: any, event: Event): void {
    event.stopPropagation();
    this.actionClick.emit({
      actionId: action.id,
      widget: {
        title: this.title(),
        value: this.value(),
        trend: this.trend()
      }
    });
    this.showActionMenu = false;
  }

  onRefresh(event: Event): void {
    event.stopPropagation();
    this.isRefreshing = true;
    this.refresh.emit();
  }

  toggleActions(event: Event): void {
    event.stopPropagation();
    this.showActionMenu = !this.showActionMenu;
  }

  // Track By Functions
  trackByAction(index: number, action: any): string {
    return action.id;
  }

  trackByInfo(index: number, info: any): string {
    return info.label;
  }
}
