import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PfCardComponent } from './card.component';

@Component({
  imports: [PfCardComponent],
  template: `
    <pf-card title="Basic details" [clickable]="clickable()" [disabled]="disabled()" [loading]="loading()" (cardClick)="clicks = clicks + 1">
      <input />
      <button slot="actions">Save</button>
    </pf-card>
  `,
})
class Host {
  clickable = signal(true);
  disabled = signal(false);
  loading = signal(false);
  clicks = 0;
}

describe('PfCardComponent', () => {
  function setup() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    return { fixture, host: fixture.componentInstance, el, card: el.querySelector('section')! };
  }
  const press = (el: Element, key: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

  it('shows its title without a native tooltip and fills the actions slot', () => {
    const { el } = setup();
    expect(el.querySelector('h3')!.textContent).toBe('Basic details');
    expect(el.querySelector('pf-card')!.hasAttribute('title')).toBe(false);
    expect(el.querySelector('.actions button')!.textContent).toBe('Save');
  });

  it('answers click, Enter and Space, but not keys typed in a field inside it', () => {
    const { host, el, card } = setup();
    expect(card.getAttribute('tabindex')).toBe('0');
    card.click();
    press(card, 'Enter');
    press(card, ' ');
    expect(host.clicks).toBe(3);
    press(el.querySelector('input')!, 'Enter');
    expect(host.clicks).toBe(3);
  });

  it('stays quiet when not clickable, disabled or loading', () => {
    const { fixture, host, card } = setup();
    for (const set of [() => host.clickable.set(false), () => (host.clickable.set(true), host.disabled.set(true)), () => (host.disabled.set(false), host.loading.set(true))]) {
      set();
      fixture.detectChanges();
      card.click();
      press(card, 'Enter');
      expect(card.hasAttribute('tabindex')).toBe(false);
    }
    expect(host.clicks).toBe(0);
    expect(card.querySelector('pf-spinner')).not.toBeNull();
  });
});
