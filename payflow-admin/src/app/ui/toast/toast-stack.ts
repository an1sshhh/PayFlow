import { DOCUMENT } from '@angular/common';
import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  ComponentRef,
  EnvironmentInjector,
  Injectable,
  OnDestroy,
  createComponent,
  inject,
} from '@angular/core';

export type PfToastPosition =
  | 'top-right'
  | 'top-left'
  | 'bottom-right'
  | 'bottom-left'
  | 'top-center'
  | 'bottom-center';

/** One corner of the window. Holds the toasts of every page and component that uses that corner. */
@Component({
  selector: 'pf-toast-stack',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '',
  styleUrl: './toast-stack.scss',
  host: { popover: 'manual' },
})
export class PfToastStackComponent {}

/** Pages each render their own pf-toast. This brings them together so they stack and never overlap. */
@Injectable({ providedIn: 'root' })
export class PfToastStacks implements OnDestroy {
  private readonly document = inject(DOCUMENT);
  private readonly app = inject(ApplicationRef);
  private readonly environmentInjector = inject(EnvironmentInjector);
  private readonly stacks = new Map<PfToastPosition, ComponentRef<PfToastStackComponent>>();

  add(position: PfToastPosition, nodes: Node[]): void {
    let stack = this.stacks.get(position);
    if (!stack) {
      stack = createComponent(PfToastStackComponent, { environmentInjector: this.environmentInjector });
      stack.location.nativeElement.dataset['position'] = position;
      this.app.attachView(stack.hostView);
      this.stacks.set(position, stack);
    }
    const host: HTMLElement = stack.location.nativeElement;
    if (!host.isConnected) this.document.body.appendChild(host);
    host.append(...nodes);
    this.raise(host);
  }

  ngOnDestroy(): void {
    this.stacks.forEach(stack => stack.destroy());
    this.stacks.clear();
  }

  /** Puts the stack above any dialog opened since. Without the top layer its z-index does that. */
  private raise(host: HTMLElement): void {
    if (typeof host.showPopover !== 'function') return;
    if (host.matches(':popover-open')) {
      if (host.contains(this.document.activeElement)) return; // hiding it would drop the focus
      host.hidePopover();
    }
    host.showPopover();
  }
}
