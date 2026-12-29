import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PfSidePanelComponent } from './side-panel.component';

@Component({
  imports: [PfSidePanelComponent],
  template: `<button id="opener">Open</button>
    <pf-side-panel title="Transaction" [open]="open" (closed)="asked = asked + 1"><p>Details</p><button slot="footer">Refund</button></pf-side-panel>`,
})
class Page {
  open = false;
  asked = 0;
}

describe('PfSidePanelComponent', () => {
  let fixture: ComponentFixture<Page>;
  const dialog = (): HTMLElement | null => document.querySelector('[role=dialog]');
  const show = (open: boolean): void => {
    fixture.componentInstance.open = open;
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(Page);
    document.body.append(fixture.nativeElement);
    fixture.detectChanges();
    document.querySelector<HTMLElement>('#opener')!.focus();
  });
  afterEach(() => fixture.destroy());

  it('is a named dialog that takes focus and gives it back', () => {
    expect(dialog()).toBeNull();
    show(true);
    const title = document.getElementById(dialog()!.getAttribute('aria-labelledby')!);
    expect(title!.textContent).toBe('Transaction');
    expect(document.activeElement).toBe(dialog());
    expect(dialog()!.querySelector('.foot button')!.textContent).toBe('Refund');
    show(false);
    expect(dialog()).toBeNull();
    expect(document.activeElement!.id).toBe('opener');
  });

  it('only asks to be closed: by button, backdrop and Escape', () => {
    show(true);
    document.querySelector<HTMLElement>('[aria-label=Close]')!.click();
    document.querySelector<HTMLElement>('.scrim')!.click();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(fixture.componentInstance.asked).toBe(3);
    expect(dialog()).not.toBeNull();
  });
});
