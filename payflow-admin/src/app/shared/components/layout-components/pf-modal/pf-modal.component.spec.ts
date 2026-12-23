import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PfModalComponent } from './pf-modal.component';

describe('PfModalComponent', () => {
  let fixture: ComponentFixture<PfModalComponent>;
  let element: HTMLElement;
  let closedCount = 0;

  beforeEach(() => {
    closedCount = 0;
    fixture = TestBed.createComponent(PfModalComponent);
    fixture.componentRef.setInput('title', 'Edit Webhook');
    fixture.componentRef.setInput('open', true);
    fixture.componentInstance.closed.subscribe(() => (closedCount += 1));
    element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('renders a labelled dialog and locks the page scroll', () => {
    const dialog = element.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-labelledby')).toBe(
      element.querySelector('.pf-modal__title')?.id,
    );
    expect(element.querySelector('.pf-modal__title')?.textContent?.trim()).toBe('Edit Webhook');
    expect(element.querySelector('.pf-modal__panel--medium')).not.toBeNull();
    expect(document.body.classList.contains('pf-scroll-locked')).toBe(true);
  });

  it('closes on Escape and emits closed', () => {
    element
      .querySelector('.pf-modal')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(fixture.componentInstance.open()).toBe(false);
    expect(closedCount).toBe(1);
    expect(element.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.classList.contains('pf-scroll-locked')).toBe(false);
  });

  it('ignores close requests when not closable or busy', () => {
    fixture.componentRef.setInput('closable', false);
    fixture.detectChanges();
    expect(element.querySelector('.pf-modal__close')).toBeNull();
    fixture.componentInstance.close();
    fixture.componentRef.setInput('closable', true);
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    element.querySelector<HTMLElement>('.pf-modal__backdrop')!.click();
    expect(fixture.componentInstance.open()).toBe(true);
    expect(closedCount).toBe(0);
  });
});
