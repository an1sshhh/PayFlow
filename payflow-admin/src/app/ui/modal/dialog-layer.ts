import { FocusTrap, FocusTrapFactory } from '@angular/cdk/a11y';
import { hasModifierKey } from '@angular/cdk/keycodes';
import { OverlayRef, PositionStrategy, createBlockScrollStrategy, createOverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import {
  DOCUMENT,
  DestroyRef,
  ElementRef,
  Injector,
  Signal,
  TemplateRef,
  ViewContainerRef,
  effect,
  inject,
  untracked,
} from '@angular/core';

export interface DialogLayerOptions {
  open: Signal<boolean>;
  /** Must hold exactly one element marked `data-dialog-panel` with tabindex -1. */
  template: () => TemplateRef<unknown>;
  container: () => ViewContainerRef;
  escape: () => void;
}

/**
 * Shows a template as a modal layer while `open` is true. Call it in a constructor.
 *
 * It is a CDK overlay, but its element stays inside the component that opened it and is lifted by
 * the browser's top layer. Page styles, forms and native events therefore reach the content as if it
 * were in the page, and no parent can clip it or cover it. Menus and dialogs opened later go on top,
 * and Escape goes to whichever is topmost.
 */
export function dialogLayer(options: DialogLayerOptions): void {
  const injector = inject(Injector);
  const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  const traps = inject(FocusTrapFactory);
  const document = inject(DOCUMENT);

  let overlay: OverlayRef | null = null;
  let trap: FocusTrap | null = null;
  let opener: HTMLElement | null = null;
  let keyIsDown = false;

  const trackKey = (event: Event) => (keyIsDown = event.type === 'keydown');
  const listen = (on: boolean) => {
    const method = on ? 'addEventListener' : 'removeEventListener';
    document[method]('keydown', trackKey, true);
    document[method]('keyup', trackKey, true);
  };

  const inPlace: PositionStrategy = {
    attach: () => undefined,
    apply: () => undefined,
    dispose: () => undefined,
    getPopoverInsertionPoint: () => ({ type: 'parent', element: host }),
  };

  function create(): OverlayRef {
    const ref = createOverlayRef(injector, {
      positionStrategy: inPlace,
      scrollStrategy: createBlockScrollStrategy(injector),
    });
    ref.keydownEvents().subscribe(event => {
      // An open menu inside the dialog marks the Escape it used.
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || hasModifierKey(event)) return;
      event.preventDefault();
      options.escape();
    });
    return ref;
  }

  function show(): void {
    if (overlay?.hasAttached()) return;
    opener = document.activeElement as HTMLElement | null;
    keyIsDown = false;
    listen(true);

    overlay ??= create();
    overlay.attach(new TemplatePortal(options.template(), options.container()));
    // Browsers without the top layer: same place in the page, held up by the z-index of the pane.
    if (!overlay.hostElement.hasAttribute('popover')) host.appendChild(overlay.hostElement);

    const panel = overlay.overlayElement.querySelector<HTMLElement>('[data-dialog-panel]')!;
    trap = traps.create(panel);
    // Focus starts on the dialog, not on a control. If Enter opened it, the same key press would
    // otherwise go on to activate whichever button received focus.
    const first = panel.querySelector<HTMLElement>('[cdkFocusInitial], [autofocus]');
    (first ?? panel).focus({ preventScroll: true });
  }

  function hide(): void {
    if (!overlay?.hasAttached()) return;
    trap?.destroy();
    trap = null;
    listen(false);
    overlay.detach();
    returnFocus();
  }

  function returnFocus(): void {
    const target = opener;
    opener = null;
    const focus = () => {
      const active = document.activeElement;
      const nobodyHasIt = !active || active === document.body || !active.isConnected;
      if (nobodyHasIt && target?.isConnected) target.focus({ preventScroll: true });
    };
    if (!keyIsDown) return focus();
    // Closed with a key that is still held: wait for it to come up, or Enter on "Cancel" would
    // land on the button that opened the dialog and open it again.
    const window = document.defaultView!;
    const done = () => {
      document.removeEventListener('keyup', done, true);
      window.removeEventListener('blur', done);
      focus();
    };
    document.addEventListener('keyup', done, true);
    window.addEventListener('blur', done);
  }

  effect(() => {
    const open = options.open();
    untracked(() => (open ? show() : hide()));
  });

  inject(DestroyRef).onDestroy(() => {
    hide();
    overlay?.dispose();
  });
}
