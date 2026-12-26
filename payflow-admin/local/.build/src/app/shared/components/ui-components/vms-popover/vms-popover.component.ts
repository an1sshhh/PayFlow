import { Component, Input, ElementRef, OnInit, OnDestroy, ViewChild, input, output, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';

export type PopoverPosition = 'top' | 'bottom' | 'left' | 'right' | 'top-start' | 'top-end' | 'bottom-start' | 'bottom-end' | 'left-start' | 'left-end' | 'right-start' | 'right-end';
export type PopoverTrigger = 'click' | 'hover' | 'focus' | 'manual';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-popover',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-popover.component.html',
  styleUrls: ['./vms-popover.component.scss']
})
export class VmsPopoverComponent implements OnInit, OnDestroy {
  @ViewChild('popoverContent') popoverContent!: ElementRef<HTMLDivElement>;

  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (two-way [(visible)] binding: openPopover()/closePopover() set this directly and emit visibleChange.)
  @Input() visible: boolean = false;
  readonly position = input<PopoverPosition>('bottom');
  readonly trigger = input<PopoverTrigger>('click');
  readonly title = input<string>('');
  readonly content = input<string>('');
  readonly showArrow = input<boolean>(true);
  readonly disabled = input<boolean>(false);
  readonly hideDelay = input<number>(100);
  readonly showDelay = input<number>(0);
  readonly offset = input<number>(8);
  readonly customClass = input<string>('');
  readonly maxWidth = input<string>('300px');

  readonly visibleChange = output<boolean>();
  readonly show = output<void>();
  readonly hide = output<void>();

  private hideTimeout?: number;
  private showTimeout?: number;
  private clickOutsideListener?: (event: Event) => void;
  private readonly cdr = inject(ChangeDetectorRef);

  ngOnInit(): void {
    if (this.trigger() === 'click') {
      this.setupClickOutsideListener();
    }
  }

  ngOnDestroy(): void {
    this.clearTimeouts();
    this.removeClickOutsideListener();
  }

  onTriggerClick(event: Event): void {
    if (this.disabled() || this.trigger() !== 'click') return;

    event.stopPropagation();
    this.toggle();
  }

  onTriggerMouseEnter(): void {
    if (this.disabled() || this.trigger() !== 'hover') return;

    this.clearHideTimeout();
    this.showWithDelay();
  }

  onTriggerMouseLeave(): void {
    if (this.disabled() || this.trigger() !== 'hover') return;

    this.clearShowTimeout();
    this.hideWithDelay();
  }

  onTriggerFocus(): void {
    if (this.disabled() || this.trigger() !== 'focus') return;

    this.openPopover();
  }

  onTriggerBlur(): void {
    if (this.disabled() || this.trigger() !== 'focus') return;

    this.closePopover();
  }

  onPopoverMouseEnter(): void {
    if (this.trigger() === 'hover') {
      this.clearHideTimeout();
    }
  }

  onPopoverMouseLeave(): void {
    if (this.trigger() === 'hover') {
      this.hideWithDelay();
    }
  }

  toggle(): void {
    if (this.visible) {
      this.closePopover();
    } else {
      this.openPopover();
    }
  }

  openPopover(): void { // NOSONAR
    if (this.disabled() || this.visible) return;

    this.visible = true;
    this.visibleChange.emit(true);
    this.show.emit();
  }

  closePopover(): void { // NOSONAR
    if (!this.visible) return;

    this.visible = false;
    this.visibleChange.emit(false);
    this.hide.emit();
  }

  private showWithDelay(): void {
    this.showTimeout = window.setTimeout(() => {
      this.openPopover();
      this.cdr.markForCheck();
    }, this.showDelay());
  }

  private hideWithDelay(): void {
    this.hideTimeout = window.setTimeout(() => {
      this.closePopover();
      this.cdr.markForCheck();
    }, this.hideDelay());
  }

  private clearShowTimeout(): void {
    if (this.showTimeout) {
      window.clearTimeout(this.showTimeout);
      this.showTimeout = undefined;
    }
  }

  private clearHideTimeout(): void {
    if (this.hideTimeout) {
      window.clearTimeout(this.hideTimeout);
      this.hideTimeout = undefined;
    }
  }

  private clearTimeouts(): void {
    this.clearShowTimeout();
    this.clearHideTimeout();
  }

  private setupClickOutsideListener(): void {
    this.clickOutsideListener = (event: Event) => {
      if (this.visible && this.popoverContent && !this.popoverContent.nativeElement.contains(event.target as Node)) {
        this.closePopover();
        this.cdr.markForCheck();
      }
    };
    document.addEventListener('click', this.clickOutsideListener);
  }

  private removeClickOutsideListener(): void {
    if (this.clickOutsideListener) {
      document.removeEventListener('click', this.clickOutsideListener);
      this.clickOutsideListener = undefined;
    }
  }

  getPopoverClasses(): string {
    const classes = [
      'vms-popover',
      `popover-${this.position()}`,
      this.customClass()
    ].filter(Boolean);

    if (this.visible) {
      classes.push('popover-visible');
    }

    return classes.join(' ');
  }

  getArrowClasses(): string {
    return `popover-arrow popover-arrow-${this.position()}`;
  }
}
