/**
 * Page scroll lock shared by pf-modal and pf-drawer. Counts open overlays so that closing one
 * (a modal opened from a drawer, or two stacked modals) does not unlock the page while another
 * is still open.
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
