import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Input,
  TemplateRef,
  ViewChild,
  ViewContainerRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { _IdGenerator } from '@angular/cdk/a11y';
import { PfButtonComponent } from '../button/button.component';
import { PfIconComponent } from '../icon/icon.component';
import { dialogLayer } from '../modal/dialog-layer';

export interface ConfirmationConfig {
  title?: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  type?: 'info' | 'warning' | 'error' | 'success';
  showIcon?: boolean;
  preventClose?: boolean;
}

const DEFAULTS: Required<ConfirmationConfig> = {
  title: 'Confirm action',
  message: 'Are you sure you want to proceed?',
  confirmText: 'Confirm',
  cancelText: 'Cancel',
  type: 'info',
  showIcon: true,
  preventClose: false,
};

/**
 *   <pf-confirmation-dialog [(visible)]="showDelete" [config]="deleteConfig" [loading]="deleting"
 *     (confirm)="onDeleteConfirmed()" (cancel)="onDeleteCancelled()" />
 *
 * Confirm does not close the dialog; the page does that when its work is done. Escape and a click
 * outside only change `visible`; `cancel` is emitted by the Cancel button alone.
 */
@Component({
  selector: 'pf-confirmation-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfButtonComponent, PfIconComponent],
  templateUrl: './confirmation-dialog.component.html',
  styleUrl: './confirmation-dialog.component.scss',
})
export class PfConfirmationDialogComponent {
  private readonly _visible = signal(false);
  private readonly _config = signal<ConfirmationConfig>({ ...DEFAULTS });

  @Input()
  get visible(): boolean {
    return this._visible();
  }
  set visible(value: boolean) {
    this._visible.set(!!value);
  }

  /** Missing entries use the defaults. */
  @Input()
  get config(): ConfirmationConfig {
    return this._config();
  }
  set config(value: ConfirmationConfig) {
    this._config.set({ ...DEFAULTS, ...value });
  }

  readonly loading = input<boolean>(false);

  readonly visibleChange = output<boolean>();
  readonly confirm = output<void>();
  // eslint-disable-next-line @angular-eslint/no-output-native -- the name every page binds
  readonly cancel = output<void>();

  @ViewChild('dialog', { static: true }) private readonly template!: TemplateRef<unknown>;
  @ViewChild('dialog', { static: true, read: ViewContainerRef }) private readonly container!: ViewContainerRef;
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');

  protected readonly id = inject(_IdGenerator).getId('pf-confirm-');
  protected readonly risky = computed(() => this._config().type === 'warning' || this._config().type === 'error');
  private pressedInside = false;

  constructor() {
    dialogLayer({
      open: this._visible,
      template: () => this.template,
      container: () => this.container,
      escape: () => this.dismiss(),
    });
    // Both buttons are disabled while loading. Keep focus in the dialog instead of losing it.
    effect(() => {
      if (this.loading()) this.panel()?.nativeElement.focus({ preventScroll: true });
    });
  }

  onConfirm(): void {
    this.confirm.emit();
  }

  onCancel(): void {
    this.cancel.emit();
    this.close();
  }

  close(): void {
    this.visible = false;
    this.visibleChange.emit(false);
  }

  protected onPress(event: Event): void {
    this.pressedInside = event.target !== event.currentTarget;
  }

  protected onBackdropClick(event: Event): void {
    const dragged = this.pressedInside;
    this.pressedInside = false;
    if (event.target === event.currentTarget && !dragged) this.dismiss();
  }

  private dismiss(): void {
    if (!this._config().preventClose) this.close();
  }
}
