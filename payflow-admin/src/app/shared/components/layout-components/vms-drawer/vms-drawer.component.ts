import { Component, Input, OnInit, OnDestroy, input, output, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';

export type DrawerPosition = 'left' | 'right' | 'top' | 'bottom';
export type DrawerSize = 'sm' | 'md' | 'lg' | 'xl' | 'full';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-drawer',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-drawer.component.html',
  styleUrls: ['./vms-drawer.component.scss']
})
export class VmsDrawerComponent implements OnInit, OnDestroy {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (two-way [(visible)] binding: close()/open() set this directly and emit visibleChange.)
  @Input() visible: boolean = false;
  readonly position = input<DrawerPosition>('right');
  readonly size = input<DrawerSize>('md');
  readonly title = input<string>('');
  readonly showHeader = input<boolean>(true);
  readonly showCloseButton = input<boolean>(true);
  readonly showBackdrop = input<boolean>(true);
  readonly closeOnBackdrop = input<boolean>(true);
  readonly closeOnEscape = input<boolean>(true);
  readonly showFooter = input<boolean>(false);
  readonly customClass = input<string>('');

  readonly visibleChange = output<boolean>();
  readonly beforeClose = output<void>();
  readonly afterClose = output<void>();
  readonly beforeOpen = output<void>();
  readonly afterOpen = output<void>();

  private keydownListener?: (event: KeyboardEvent) => void;
  private readonly cdr = inject(ChangeDetectorRef);

  ngOnInit(): void {
    if (this.closeOnEscape()) {
      this.keydownListener = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && this.visible) {
          this.close();
          this.cdr.markForCheck();
        }
      };
      document.addEventListener('keydown', this.keydownListener);
    }
  }

  ngOnDestroy(): void {
    if (this.keydownListener) {
      document.removeEventListener('keydown', this.keydownListener);
    }
  }

  onBackdropClick(event: Event): void {
    if (!this.closeOnBackdrop()) return;
    
    const target = event.target as HTMLElement;
    if (target.classList.contains('drawer-backdrop')) {
      this.close();
    }
  }

  close(): void {
    this.beforeClose.emit();
    this.visible = false;
    this.visibleChange.emit(false);
    setTimeout(() => {
      this.afterClose.emit();
    }, 300); // Animation duration
  }

  open(): void {
    this.beforeOpen.emit();
    this.visible = true;
    this.visibleChange.emit(true);
    setTimeout(() => {
      this.afterOpen.emit();
    }, 300); // Animation duration
  }

  getDrawerClasses(): string {
    const classes = [
      'vms-drawer',
      `drawer-${this.position()}`,
      `drawer-${this.size()}`,
      this.customClass()
    ].filter(Boolean);

    if (this.visible) {
      classes.push('drawer-open');
    }

    return classes.join(' ');
  }

  getSizeClass(): string {
    const sizeMap = {
      'sm': '320px',
      'md': '480px',
      'lg': '640px',
      'xl': '800px',
      'full': '100%'
    };
    return sizeMap[this.size()] || sizeMap.md;
  }
}
