import {
  ChangeDetectionStrategy,
  Component,
  EmbeddedViewRef,
  OnDestroy,
  OnInit,
  TemplateRef,
  ViewChild,
  ViewContainerRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';
import { PfToastPosition, PfToastStacks } from './toast-stack';

const KINDS = { success: 'Success', error: 'Error', warning: 'Warning', info: 'Information' } as const;

/**
 * A passing message. It emits `closed` after `duration`, and the page then removes it:
 *
 *   @if (showToast) {
 *     <pf-toast [message]="toastMessage" [type]="toastType" (closed)="showToast = false" />
 *   }
 *
 * The toast is drawn in a shared stack at the edge of the window, above dialogs.
 */
@Component({
  selector: 'pf-toast',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfIconComponent],
  template: `
    <ng-template #toast>
      <div
        [class]="'toast is-' + type()"
        [class.is-entering]="entering()"
        [attr.role]="urgent() ? 'alert' : 'status'"
        (animationend)="entering.set(false)"
      >
        <span class="icon"><pf-icon [name]="type()" [size]="18" [label]="kind()" /></span>
        <p class="message">{{ message() }}</p>
        @if (actionText()) {
          <button type="button" class="action" (click)="onActionClick()">{{ actionText() }}</button>
        }
        @if (showCloseButton()) {
          <button type="button" class="close" aria-label="Dismiss" (click)="close()">
            <pf-icon name="close" [size]="16" />
          </button>
        }
      </div>
    </ng-template>
  `,
  styleUrl: './toast.component.scss',
})
export class PfToastComponent implements OnInit, OnDestroy {
  readonly message = input<string>('');
  readonly type = input<'success' | 'error' | 'warning' | 'info'>('info');
  /** Milliseconds, counted from when the toast first appears. */
  readonly duration = input<number>(5000);
  readonly position = input<PfToastPosition>('top-right');
  readonly showCloseButton = input<boolean>(true);
  readonly persistent = input<boolean>(false);
  readonly actionText = input<string>('');

  readonly closed = output<void>();
  readonly actionClick = output<void>();

  @ViewChild('toast', { static: true }) private readonly template!: TemplateRef<unknown>;
  @ViewChild('toast', { static: true, read: ViewContainerRef }) private readonly container!: ViewContainerRef;

  protected readonly entering = signal(true);
  protected readonly urgent = computed(() => this.type() === 'error' || this.type() === 'warning');
  protected readonly kind = computed(() => KINDS[this.type()]);

  private readonly stacks = inject(PfToastStacks);
  private view?: EmbeddedViewRef<unknown>;
  private timer?: ReturnType<typeof setTimeout>;

  constructor() {
    effect(() => {
      const position = this.position();
      untracked(() => {
        this.view ??= this.container.createEmbeddedView(this.template);
        this.stacks.add(position, this.view.rootNodes);
      });
    });
  }

  ngOnInit(): void {
    if (!this.persistent() && this.duration() > 0) {
      this.timer = setTimeout(() => this.close(), this.duration());
    }
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
    // Angular removes only this component's own element, and the toast was moved out of it.
    this.view?.rootNodes.forEach((node: ChildNode) => node.remove());
  }

  close(): void {
    this.closed.emit();
  }

  onActionClick(): void {
    this.actionClick.emit();
  }
}
