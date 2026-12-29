import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { PfDescriptionItem, PfDescriptionListComponent } from './description-list.component';

const ITEMS: PfDescriptionItem[] = [
  { label: 'Order ID', value: 'ORD-1' }, { label: 'Refunds', value: 0 }, { label: 'Test', value: false }, { label: 'ARN', value: null }, { label: 'Note', value: '', wide: true },
];

@Component({
  imports: [PfDescriptionListComponent],
  template: `<pf-description-list [items]="items"><ng-template let-item><b>{{ item.value }}</b></ng-template></pf-description-list>`,
})
class Page {
  items = ITEMS;
}

describe('PfDescriptionListComponent', () => {
  const values = (host: HTMLElement): string[] => [...host.querySelectorAll('dd')].map(d => d.textContent!.trim());

  it('pairs labels with values, keeps zero and false, and dashes blanks', () => {
    const fixture = TestBed.createComponent(PfDescriptionListComponent);
    fixture.componentRef.setInput('items', ITEMS);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    expect([...host.querySelectorAll('dt')].map(d => d.textContent)).toEqual(['Order ID', 'Refunds', 'Test', 'ARN', 'Note']);
    expect(values(host)).toEqual(['ORD-1', '0', 'false', '–', '–']);
    expect(host.querySelectorAll('.wide').length).toBe(1);
  });

  it('draws values with the page template, except blanks', () => {
    const fixture = TestBed.createComponent(Page);
    fixture.detectChanges();
    expect([...fixture.nativeElement.querySelectorAll('dd b')].map((b: Element) => b.textContent)).toEqual(['ORD-1', '0', 'false']);
    expect(values(fixture.nativeElement)[3]).toBe('–');
  });
});
