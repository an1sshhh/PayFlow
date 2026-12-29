import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { expect, vi } from 'vitest';
import { PfSwitchComponent } from './switch.component';

@Component({
  standalone: true,
  imports: [PfSwitchComponent],
  template: `<pf-switch [checked]="on()" [disabled]="off()" onLabel="Shown" offLabel="Hidden" hint="From tomorrow" (change)="heard($event)" />`,
})
class HostComponent {
  readonly on = signal(false);
  readonly off = signal(false);
  heard = vi.fn();
}

describe('PfSwitchComponent', () => {
  const setup = () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    return { fixture, page: fixture.componentInstance, input: host.querySelector('input')!, label: host.querySelector('label')! };
  };

  it('tells the page once per flip, with a boolean and never the native event', () => {
    const { page, input, label } = setup();
    input.click();
    label.click();
    expect(page.heard.mock.calls).toEqual([[true], [false]]);
  });

  it('follows the state with its label', () => {
    const { fixture, input, label } = setup();
    expect(label.textContent).toContain('Hidden');
    input.click();
    fixture.detectChanges();
    expect(label.textContent).toContain('Shown');
  });

  it('is announced as a switch, with its hint', () => {
    const { fixture, input } = setup();
    expect(input.getAttribute('role')).toBe('switch');
    expect(fixture.nativeElement.querySelector(`#${input.getAttribute('aria-describedby')}`).textContent).toBe('From tomorrow');
  });

  it('stays put while disabled', () => {
    const { fixture, page, input } = setup();
    page.off.set(true);
    fixture.detectChanges();
    input.click();
    expect(page.heard).not.toHaveBeenCalled();
  });
});
