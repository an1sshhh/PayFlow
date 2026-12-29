import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { PfToastComponent } from './toast.component';

@Component({
  imports: [PfToastComponent],
  template: `
    @if (first()) {
      <pf-toast message="Saved" type="success" position="top-right" [duration]="3000" (closed)="closed = closed + 1; first.set(false)" />
    }
    @if (second()) {
      <pf-toast [message]="text()" type="error" [persistent]="true" actionText="Retry" (closed)="second.set(false)" (actionClick)="retried = retried + 1" />
    }
  `,
})
class Host {
  first = signal(true);
  second = signal(true);
  text = signal('Refund failed');
  closed = 0;
  retried = 0;
}

describe('PfToastComponent', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    return { fixture, host: fixture.componentInstance, stacks: () => [...document.querySelectorAll<HTMLElement>('pf-toast-stack')] };
  }

  it('gathers toasts of one corner in one stack outside the page', () => {
    const { fixture, stacks } = setup();
    expect(stacks().length).toBe(1);
    expect(stacks()[0].dataset['position']).toBe('top-right');
    expect(stacks()[0].parentElement).toBe(document.body);
    expect([...stacks()[0].querySelectorAll('.message')].map(m => m.textContent)).toEqual(['Saved', 'Refund failed']);
    expect([...stacks()[0].children].map(t => t.getAttribute('role'))).toEqual(['status', 'alert']);
    expect(fixture.nativeElement.textContent.trim()).toBe('');
  });

  it('asks to be closed once after its duration, and never when persistent', () => {
    const { fixture, host, stacks } = setup();
    vi.advanceTimersByTime(2999);
    expect(host.closed).toBe(0);
    vi.advanceTimersByTime(60_000);
    fixture.detectChanges();
    expect(host.closed).toBe(1);
    expect(stacks()[0].textContent).toContain('Refund failed');
    expect(stacks()[0].textContent).not.toContain('Saved');
  });

  it('follows its inputs, reports the action, and closes from its button', () => {
    const { fixture, host, stacks } = setup();
    host.text.set('Refund declined');
    fixture.detectChanges();
    const toast = stacks()[0].children[1];
    expect(toast.querySelector('.message')!.textContent).toBe('Refund declined');
    toast.querySelector<HTMLElement>('.action')!.click();
    expect(host.retried).toBe(1);
    toast.querySelector<HTMLElement>('[aria-label=Dismiss]')!.click();
    fixture.detectChanges();
    expect(stacks()[0].children.length).toBe(1);
  });

  it('leaves nothing behind when the page goes away', () => {
    const { fixture, host, stacks } = setup();
    fixture.destroy();
    vi.advanceTimersByTime(60_000);
    expect(host.closed).toBe(0);
    expect(stacks()[0].children.length).toBe(0);
  });
});
