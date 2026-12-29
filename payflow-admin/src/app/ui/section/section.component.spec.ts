import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { PfSectionComponent } from './section.component';

@Component({
  imports: [PfSectionComponent],
  template: `<pf-section title="Technical data" [collapsible]="collapsible" [(open)]="open"><button slot="actions">Copy</button><p>Payload</p></pf-section>`,
})
class Page {
  collapsible = false;
  open = true;
}

describe('PfSectionComponent', () => {
  const render = (state: Partial<Page> = {}) => {
    const fixture = TestBed.createComponent(Page);
    Object.assign(fixture.componentInstance, state);
    fixture.detectChanges();
    return { fixture, host: fixture.nativeElement as HTMLElement };
  };

  it('names the section by its title and puts the actions in the title row', () => {
    const { host } = render();
    expect(host.querySelector('section')!.getAttribute('aria-labelledby')).toBe(host.querySelector('h2')!.id);
    expect(host.querySelector('h2')!.textContent!.trim()).toBe('Technical data');
    expect(host.querySelector('.head .actions button')!.textContent).toBe('Copy');
    expect(host.querySelector('.toggle')).toBeNull();
    expect(host.querySelector('pf-section')!.hasAttribute('title')).toBe(false);
  });

  it('opens and closes when collapsible', () => {
    const { fixture, host } = render({ collapsible: true, open: false });
    const body = host.querySelector<HTMLElement>('.body')!;
    const toggle = host.querySelector<HTMLElement>('.toggle')!;
    expect(body.hidden).toBe(true);
    expect(toggle.getAttribute('aria-controls')).toBe(body.id);
    toggle.click();
    fixture.detectChanges();
    expect(body.hidden).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(fixture.componentInstance.open).toBe(true);
  });
});
