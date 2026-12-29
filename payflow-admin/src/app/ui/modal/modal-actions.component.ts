import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * The button row of a form shown in a modal, for when the buttons belong to the form component and
 * cannot use the modal's footer slot. Put it last. It stays in view while the form scrolls.
 */
@Component({
  selector: 'pf-modal-actions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<div class="bar"><ng-content /></div>',
  styles: `
    @use '../../../styles/tokens' as pf;

    $row: calc(var(--pf-control-height) + 2 * var(--pf-space-3) + 1px);

    // The dialog around it says whether the row sticks to the scrolling content or, where the dialog
    // fills a phone screen, is fixed to the bottom edge. This element then keeps its place free.
    :host {
      position: sticky;
      // Sticky offsets are measured from inside the padding of the modal body.
      bottom: calc(-1 * var(--pf-modal-pad, 0px));
      z-index: 2;
      display: block;
      margin: var(--pf-space-6) calc(-1 * var(--pf-modal-pad, 0px)) calc(-1 * var(--pf-modal-pad, 0px));

      @include pf.phone {
        min-height: $row;
      }
    }

    .bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: flex-end;
      gap: var(--pf-space-2);
      padding: var(--pf-space-3) var(--pf-modal-pad, 0px);
      background: var(--pf-surface);
      border-top: 1px solid var(--pf-border);

      @include pf.phone {
        position: var(--pf-modal-actions-position, static);
        right: 0;
        bottom: 0;
        left: 0;
        display: grid;
        grid-auto-columns: minmax(0, 1fr);
        grid-auto-flow: column;
        padding-bottom: max(var(--pf-space-3), env(safe-area-inset-bottom));
      }
    }
  `,
})
export class PfModalActionsComponent {}
