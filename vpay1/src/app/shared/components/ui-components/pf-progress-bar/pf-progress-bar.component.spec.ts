import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PfProgressBarComponent } from './pf-progress-bar.component';

describe('PfProgressBarComponent', () => {
  let fixture: ComponentFixture<PfProgressBarComponent>;
  let element: HTMLElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(PfProgressBarComponent);
    element = fixture.nativeElement as HTMLElement;
  });

  it('shows a visible label and uses it as the accessible name', () => {
    fixture.componentRef.setInput('value', 40);
    fixture.componentRef.setInput('label', 'Quota used');
    fixture.detectChanges();

    expect(element.querySelector('.pf-progress__label')?.textContent?.trim()).toBe('Quota used');
    expect(element.querySelector('[role="progressbar"]')?.getAttribute('aria-label')).toBe(
      'Quota used',
    );
  });

  it('names the bar with ariaLabel without printing any text (table cells)', () => {
    fixture.componentRef.setInput('value', 91.3);
    fixture.componentRef.setInput('ariaLabel', 'Success rate of Razorpay');
    fixture.detectChanges();

    expect(element.querySelector('.pf-progress__header')).toBeNull();
    expect(element.textContent?.trim()).toBe('');
    const bar = element.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute('aria-label')).toBe('Success rate of Razorpay');
    expect(bar?.getAttribute('aria-valuetext')).toBe('91.3%');
  });
});
