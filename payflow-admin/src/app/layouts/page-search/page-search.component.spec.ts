import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageSearchComponent } from './page-search.component';

describe('PageSearchComponent', () => {
  let fixture: ComponentFixture<PageSearchComponent>;
  let page: HTMLElement;
  let opener: HTMLButtonElement;
  const navigateByUrl = vi.fn();

  const create = (): void => {
    TestBed.configureTestingModule({ imports: [PageSearchComponent], providers: [{ provide: Router, useValue: { navigateByUrl } }] });
    fixture = TestBed.createComponent(PageSearchComponent);
    fixture.componentRef.setInput('menu', [
      { label: 'Dashboard', route: '/dashboard' },
      { label: 'Masters', children: [{ label: 'Card Vaults', route: '/card-vault' }, { label: 'Bin List', route: '/bin-list' }] },
    ]);
    page = fixture.nativeElement;
    document.body.append(page);
    fixture.detectChanges();
  };
  const field = () => page.querySelector<HTMLInputElement>('input')!;
  const names = () => Array.from(page.querySelectorAll('.name'), e => e.textContent);
  const press = (key: string, target: EventTarget = field(), more: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more });
    target.dispatchEvent(event);
    fixture.detectChanges();
    return event;
  };
  const open = (): void => {
    fixture.componentInstance.show();
    fixture.detectChanges();
  };
  const type = (text: string): void => {
    field().value = text;
    field().dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };

  beforeEach(() => {
    navigateByUrl.mockClear();
    Element.prototype.scrollIntoView = vi.fn();
    opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
  });
  afterEach(() => {
    page.remove();
    opener.remove();
  });

  it('opens with Ctrl K, lists the menu and moves with the arrows', () => {
    create();
    expect(field()).toBeNull();
    expect(press('k', document, { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(field());
    expect(page.querySelector('[role=dialog]')?.getAttribute('aria-modal')).toBe('true');
    expect(names()).toEqual(['Dashboard', 'Card vaults', 'Bin list']);
    press('ArrowUp');
    expect(field().getAttribute('aria-activedescendant')).toBe('page-search-2');
    press('Enter');
    expect(navigateByUrl).toHaveBeenCalledWith('/bin-list');
    expect(field()).toBeNull();
  });

  it('filters while typing, says when nothing matches and starts afresh', () => {
    create();
    open();
    type('vault');
    expect(names()).toEqual(['Card vaults']);
    type('refund');
    expect(page.querySelector('[role=status]')?.textContent).toContain('refund');
    press('Enter');
    expect(navigateByUrl).not.toHaveBeenCalled();
    expect(press('Escape').defaultPrevented).toBe(true);
    open();
    expect(field().value).toBe('');
  });

  it('stays closed behind a dialog', () => {
    create();
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    press('k', document, { metaKey: true });
    dialog.remove();
    expect(field()).toBeNull();
  });

  it('gives focus back when it closes', () => {
    create();
    open();
    page.querySelector<HTMLButtonElement>('.cancel')!.click();
    fixture.detectChanges();
    expect(field()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
