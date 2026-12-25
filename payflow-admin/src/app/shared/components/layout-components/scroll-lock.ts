/**
 * Page scroll lock of pf-modal. Counts open modals so that closing one of two stacked modals does not
 * unlock the page while the other is still open.
 */
let openOverlays = 0;

const LOCK_CLASS = 'pf-scroll-locked';

export function lockPageScroll(document: Document): void {
  openOverlays += 1;
  document.body.classList.add(LOCK_CLASS);
}

export function unlockPageScroll(document: Document): void {
  openOverlays = Math.max(0, openOverlays - 1);
  if (openOverlays === 0) {
    document.body.classList.remove(LOCK_CLASS);
  }
}
