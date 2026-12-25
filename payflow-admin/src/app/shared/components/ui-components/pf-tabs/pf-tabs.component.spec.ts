import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PfTab, PfTabsComponent } from './pf-tabs.component';

@Component({
  standalone: true,
  imports: [PfTabsComponent],
  template: `
    <pf-tabs [tabs]="tabs" activeTab="acquirers">
      <button pfTabsActions type="button" class="test-booking">Test booking</button>
    </pf-tabs>
  `,
})
class ActionsHostComponent {
  readonly tabs: PfTab[] = [
    { id: 'acquirers', label: 'Acquirers' },
    { id: 'qr', label: 'QR mapping' },
  ];
}

describe('PfTabsComponent', () => {
  let fixture: ComponentFixture<PfTabsComponent>;
  let element: HTMLElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(PfTabsComponent);
    fixture.componentRef.setInput('tabs', [
      { id: 'personal', label: 'Personal Information' },
      { id: 'password', label: 'Change Password' },
    ]);
    fixture.componentRef.setInput('activeTab', 'personal');
    element = fixture.nativeElement as HTMLElement;
  });

  it('is horizontal by default and moves with the left / right arrows', () => {
    fixture.detectChanges();
    const list = element.querySelector('[role="tablist"]') as HTMLElement;
    expect(list.getAttribute('aria-orientation')).toBe('horizontal');
    expect(list.classList.contains('pf-tabs--vertical')).toBe(false);

    const first = element.querySelector('#pf-tab-personal') as HTMLButtonElement;
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    expect(fixture.componentInstance.activeTab()).toBe('personal');
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(fixture.componentInstance.activeTab()).toBe('password');
  });

  it('stacks the tabs when vertical and moves with the up / down arrows', () => {
    fixture.componentRef.setInput('orientation', 'vertical');
    fixture.detectChanges();
    const list = element.querySelector('[role="tablist"]') as HTMLElement;
    expect(list.getAttribute('aria-orientation')).toBe('vertical');
    expect(list.classList.contains('pf-tabs--vertical')).toBe(true);

    const first = element.querySelector('#pf-tab-personal') as HTMLButtonElement;
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    expect(fixture.componentInstance.activeTab()).toBe('password');
  });

  it('has an empty trailing actions slot by default', () => {
    fixture.detectChanges();
    const actions = element.querySelector('.pf-tabs__actions') as HTMLElement;
    expect(actions.children.length).toBe(0);
  });
});

describe('PfTabsComponent trailing actions', () => {
  it('projects [pfTabsActions] content after the tab list, inside the bar', () => {
    const fixture = TestBed.createComponent(ActionsHostComponent);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const bar = element.querySelector('.pf-tabs-bar') as HTMLElement;
    const action = bar.querySelector('.pf-tabs__actions .test-booking');
    expect(action?.textContent).toContain('Test booking');
    expect(bar.querySelector('[role="tablist"] .test-booking')).toBeNull();
    expect(bar.querySelectorAll('[role="tab"]').length).toBe(2);
  });
});
