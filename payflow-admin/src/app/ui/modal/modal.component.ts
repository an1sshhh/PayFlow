import {
  ChangeDetectionStrategy,
  Component,
  Input,
  TemplateRef,
  ViewChild,
  ViewContainerRef,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { _IdGenerator } from '@angular/cdk/a11y';
import { PfIconComponent } from '../icon/icon.component';
import { PfSpinnerComponent } from '../spinner/spinner.component';
import { dialogLayer } from './dialog-layer';

/**
 *   <pf-modal [isOpen]="isOpen" title="Edit user" size="medium" (close)="isOpen = false">
 *     <app-edit-user />
 *     <pf-button slot="footer" label="Save" size="medium" (onClick)="save()" />
 *   </pf-modal>
 *
 * Each `slot="footer"` element must be a direct child. When the buttons live inside a child
 * component, wrap them there in <pf-modal-actions> to pin them the same way.
 */
@Component({
  selector: 'pf-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfIconComponent, PfSpinnerComponent],
  templateUrl: './modal.component.html',
  styleUrl: './modal.component.scss',
  // `title` is an input here. Left on the element it would also be a hover tooltip.
  host: { '[attr.title]': 'null' },
})
export class PfModalComponent {
  private readonly _visible = signal(false);
  private readonly _isOpen = signal(false);

  /** Either `visible` or `isOpen` opens the modal. Closing it sets both back to false here. */
  @Input()
  get visible(): boolean {
    return this._visible();
  }
  set visible(value: boolean) {
    this._visible.set(!!value);
  }

  @Input()
  get isOpen(): boolean {
    return this._isOpen();
  }
  set isOpen(value: boolean) {
    this._isOpen.set(!!value);
  }

  readonly title = input<string>('');
  readonly size = input<'small' | 'medium' | 'large' | 'fullscreen'>('medium');
  /** Shows the close button. Escape closes the modal either way. */
  readonly closable = input<boolean>(true);
  /** Whether a click outside the panel closes the modal. */
  readonly backdrop = input<boolean>(true);
  readonly centered = input<boolean>(true);
  readonly loading = input<boolean>(false);

  readonly visibleChange = output<boolean>(); //NOSONAR
  readonly isOpenChange = output<boolean>(); //NOSONAR
  // eslint-disable-next-line @angular-eslint/no-output-native -- the name every page binds
  readonly close = output<void>(); //NOSONAR
  readonly backdropClick = output<void>(); //NOSONAR

  @ViewChild('dialog', { static: true }) private readonly template!: TemplateRef<unknown>;
  @ViewChild('dialog', { static: true, read: ViewContainerRef }) private readonly container!: ViewContainerRef;

  protected readonly titleId = inject(_IdGenerator).getId('pf-modal-title-');
  private readonly open = computed(() => this._visible() || this._isOpen());
  private pressedInside = false;

  constructor() {
    dialogLayer({
      open: this.open,
      template: () => this.template,
      container: () => this.container,
      escape: () => this.onClose(),
    });
  }

  get isModalVisible(): boolean {
    return this.open();
  }

  protected onPress(event: Event): void {
    this.pressedInside = event.target !== event.currentTarget;
  }

  onBackdropClick(event: Event): void {
    // Selecting text and letting go outside the panel is not a click on the backdrop.
    const dragged = this.pressedInside;
    this.pressedInside = false;
    if (event.target !== event.currentTarget || dragged || !this.backdrop()) return;
    this.backdropClick.emit();
    this.onClose();
  }

  onClose(): void {
    this.visible = false;
    this.isOpen = false;
    this.visibleChange.emit(false);
    this.isOpenChange.emit(false);
    this.close.emit();
  }
}
