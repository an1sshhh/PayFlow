import { BreakpointObserver } from '@angular/cdk/layout';
import { Overlay, OverlayRef } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { DOCUMENT, Injectable, OnDestroy, TemplateRef, ViewContainerRef, inject, signal } from '@angular/core';
import { Subscription, skip } from 'rxjs';

const PHONE = '(max-width: 767.98px)';
const MARGIN = 8;

export interface PfPopupOptions {
  /** At least as wide as the control it belongs to. */
  matchWidth?: boolean;
  /** Pixels. A longer panel scrolls. The viewport limits it in any case. */
  maxHeight?: number;
  /** Pressed outside, or the screen changed size class. The popup is already closed. */
  dismissed: () => void;
}

/**
 * One floating panel per control: attached to the control and kept inside the viewport,
 * or a bottom sheet on phones. Provide it in the component that uses it.
 */
@Injectable()
export class PfPopup implements OnDestroy {
  private readonly overlay = inject(Overlay);
  private readonly container = inject(ViewContainerRef);
  private readonly breakpoints = inject(BreakpointObserver);
  private readonly document = inject(DOCUMENT);

  readonly isOpen = signal(false);
  readonly isSheet = signal(false);

  private ref: OverlayRef | null = null;
  private subscriptions = new Subscription();

  open(origin: HTMLElement, template: TemplateRef<unknown>, options: PfPopupOptions): void {
    if (this.ref) return;
    const sheet = this.breakpoints.isMatched(PHONE);
    this.isSheet.set(sheet);
    const ref = (this.ref = sheet ? this.createSheet() : this.createAnchored(origin, options));
    this.isOpen.set(true);

    // Pages listen for clicks on the document to close things; clicks in here are not theirs.
    // Listened to natively, because picking an option removes the template mid-click.
    ref.overlayElement.addEventListener('click', event => event.stopPropagation());
    ref.attach(new TemplatePortal(template, this.container)).detectChanges();
    if (!sheet) {
      // Filtering the content must not make the panel jump in width.
      const width = ref.overlayElement.offsetWidth;
      if (width) ref.updateSize({ width });
      ref.updatePosition();
    }

    const dismiss = () => {
      this.close();
      options.dismissed();
    };
    this.subscriptions = ref.backdropClick().subscribe(dismiss);
    this.subscriptions.add(
      // A press on the control itself is left to the control, which toggles.
      ref.outsidePointerEvents().subscribe(event => !sheet && !origin.contains(event.target as Node) && dismiss()),
    );
    this.subscriptions.add(this.breakpoints.observe(PHONE).pipe(skip(1)).subscribe(dismiss));
    this.document.addEventListener('scroll', this.followOrigin, true);
  }

  close(): void {
    if (!this.ref) return;
    this.document.removeEventListener('scroll', this.followOrigin, true);
    this.subscriptions.unsubscribe();
    this.ref.dispose();
    this.ref = null;
    this.isOpen.set(false);
  }

  /** Call when the control itself changes size. */
  reposition(): void {
    if (!this.isSheet()) this.ref?.updatePosition();
  }

  contains(target: EventTarget | null): boolean {
    return !!this.ref?.overlayElement.contains(target as Node | null);
  }

  ngOnDestroy(): void {
    this.close();
  }

  // Pages scroll inside a layout panel, and element scrolls do not bubble.
  private readonly followOrigin = (event: Event): void => {
    if (!this.contains(event.target)) this.reposition();
  };

  private createSheet(): OverlayRef {
    return this.overlay.create({
      positionStrategy: this.overlay.position().global().bottom('0').left('0'),
      scrollStrategy: this.overlay.scrollStrategies.block(),
      hasBackdrop: true,
      width: '100%',
      maxHeight: '85dvh',
    });
  }

  private createAnchored(origin: HTMLElement, { matchWidth, maxHeight }: PfPopupOptions): OverlayRef {
    return this.overlay.create({
      positionStrategy: this.overlay
        .position()
        .flexibleConnectedTo(origin)
        .withPositions([
          { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 4 },
          { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 4 },
          { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -4 },
          { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -4 },
        ])
        .withViewportMargin(MARGIN)
        .withPush(true),
      scrollStrategy: this.overlay.scrollStrategies.reposition(),
      maxHeight,
      minWidth: matchWidth ? origin.offsetWidth : undefined,
      maxWidth: `calc(100vw - ${MARGIN * 2}px)`,
    });
  }
}
