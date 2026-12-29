import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PfTabsComponent } from './tabs.component';

@Component({
  imports: [PfTabsComponent],
  template: `<pf-tabs role="tablist" [tabs]="tabs" [(activeIndex)]="index" (tabChange)="changed($event)">Panel {{ index }}</pf-tabs>`,
})
class Page {
  tabs: { label: string; disabled?: boolean }[] = [{ label: 'Details' }, { label: 'Terminals', disabled: true }, { label: 'Rules' }];
  index = 0;
  changed = vi.fn();
}

describe('PfTabsComponent', () => {
  let fixture: ComponentFixture<Page>;
  let page: Page;
  const tabs = (): HTMLElement[] => [...fixture.nativeElement.querySelectorAll('[role=tab]')];
  const press = (at: number, key: string): void => {
    tabs()[at].dispatchEvent(new KeyboardEvent('keydown', { key }));
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(Page);
    page = fixture.componentInstance;
    document.body.append(fixture.nativeElement);
    fixture.detectChanges();
  });

  it('binds both ways and emits again when the open tab is clicked', () => {
    tabs()[2].click();
    fixture.detectChanges();
    expect(page.index).toBe(2);
    expect(fixture.nativeElement.querySelector('[role=tabpanel]').textContent).toBe('Panel 2');
    tabs()[2].click();
    expect(page.changed.mock.calls).toEqual([[2], [2]]);
  });

  it('ignores a disabled tab', () => {
    tabs()[1].click();
    expect(page.index).toBe(0);
    expect(page.changed).not.toHaveBeenCalled();
  });

  it('moves focus with the arrows, past disabled tabs, without opening', () => {
    tabs()[0].focus();
    press(0, 'ArrowRight');
    expect(document.activeElement).toBe(tabs()[2]);
    press(2, 'ArrowRight');
    expect(document.activeElement).toBe(tabs()[0]);
    press(0, 'ArrowLeft');
    expect(document.activeElement).toBe(tabs()[2]);
    press(2, 'Home');
    expect(document.activeElement).toBe(tabs()[0]);
    expect(page.index).toBe(0);
    expect(tabs().map(t => t.tabIndex)).toEqual([0, -1, -1]);
  });

  it('has a single tablist even when the page sets the role on the element', () => {
    expect(fixture.nativeElement.querySelectorAll('[role=tablist]').length).toBe(1);
  });
});
