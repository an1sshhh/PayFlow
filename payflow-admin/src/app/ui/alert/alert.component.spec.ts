import { TestBed } from '@angular/core/testing';
import { PfAlertComponent } from './alert.component';

describe('PfAlertComponent', () => {
  it('reports its action text and its dismissal, and does not hide itself', () => {
    const fixture = TestBed.createComponent(PfAlertComponent);
    fixture.componentRef.setInput('type', 'warning');
    fixture.componentRef.setInput('title', 'View only');
    fixture.componentRef.setInput('message', 'You cannot edit merchants.');
    fixture.componentRef.setInput('actionText', 'Ask for access');
    const log: string[] = [];
    fixture.componentInstance.actionClick.subscribe(text => log.push(text));
    fixture.componentInstance.dismissed.subscribe(() => log.push('dismissed'));
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('[role=alert]')!.textContent).toContain('You cannot edit merchants.');
    expect(el.querySelector('pf-icon svg')!.getAttribute('aria-label')).toBe('Warning');
    el.querySelector<HTMLElement>('.action')!.click();
    el.querySelector<HTMLElement>('.close')!.click();
    fixture.detectChanges();
    expect(log).toEqual(['Ask for access', 'dismissed']);
    expect(el.querySelector('.box')).not.toBeNull();

    fixture.componentRef.setInput('type', 'info');
    fixture.componentRef.setInput('dismissible', false);
    fixture.componentRef.setInput('showIcon', false);
    fixture.detectChanges();
    expect(el.querySelector('[role=status]')).not.toBeNull();
    expect(el.querySelector('.close, pf-icon')).toBeNull();
  });
});
