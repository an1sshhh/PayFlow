import { BreakpointObserver } from '@angular/cdk/layout';
import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NEVER } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PfFilterPillComponent } from './filter-pill.component';

@Component({
  imports: [PfFilterPillComponent],
  template: `<pf-filter-pill [label]="label" [value]="value" [applyText]="applyText" [disabled]="disabled" [clearable]="clearable" (opened)="log('opened')"
    (closed)="log('closed')" (applied)="log('applied')" (cleared)="log('cleared')"><input class="field" type="text" /></pf-filter-pill>`,
})
class Page {
  label = 'Status';
  value = '';
  applyText = 'Apply';
  disabled = false;
  clearable = true;
  events: string[] = [];
  log(event: string): void {
    this.events.push(event);
  }
}

describe('PfFilterPillComponent', () => {
  let fixture: ComponentFixture<Page>;
  let phone = false;
  const $ = <T extends HTMLElement>(css: string): T => document.querySelector<T>(css)!;
  const click = (css: string): void => {
    $(css).click();
    fixture.detectChanges();
  };
  const press = (key: string): Event => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    $('.field').dispatchEvent(event);
    fixture.detectChanges();
    return event;
  };
  const start = (state: Partial<Page> = {}): Page => {
    fixture = TestBed.createComponent(Page);
    Object.assign(fixture.componentInstance, state);
    document.body.append(fixture.nativeElement);
    fixture.detectChanges();
    return fixture.componentInstance;
  };

  beforeEach(() => {
    phone = false;
    TestBed.configureTestingModule({ providers: [{ provide: BreakpointObserver, useValue: { isMatched: () => phone, observe: () => NEVER } }] });
  });
  afterEach(() => {
    fixture.destroy();
    vi.restoreAllMocks();
  });

  it('offers the filter when unset, and reads "label: value" when set', () => {
    start();
    expect($('.main').textContent!.trim()).toBe('Status');
    expect($('.clear')).toBeNull();
    fixture.destroy();
    start({ value: 'Captured' });
    expect($('.main').textContent!.trim()).toBe('Status: Captured');
    expect($('.clear').getAttribute('aria-label')).toBe('Clear Status');
  });

  it('opens the content, applies, closes and returns focus', () => {
    const page = start();
    click('.main');
    expect($('.main').getAttribute('aria-expanded')).toBe('true');
    expect($('[role=dialog]').getAttribute('aria-labelledby')).toBe($('.title').id);
    expect($('.title').textContent).toBe('Filter by status');
    expect($('.field')).not.toBeNull();
    click('.foot button');
    expect(page.events).toEqual(['opened', 'applied', 'closed']);
    expect($('.field')).toBeNull();
    expect(document.activeElement).toBe($('.main'));
  });

  it('closes on Escape without applying, and keeps the key from a dialog around it', () => {
    const page = start();
    click('.main');
    expect(press('Escape').defaultPrevented).toBe(true);
    expect(page.events).toEqual(['opened', 'closed']);
  });

  it('applies on Enter in a text field, but not for a picker or without an Apply button', () => {
    const page = start();
    click('.main');
    $('.field').setAttribute('aria-haspopup', 'dialog');
    press('Enter');
    expect(page.events).toEqual(['opened']);
    $('.field').removeAttribute('aria-haspopup');
    press('Enter');
    expect(page.events).toEqual(['opened', 'applied', 'closed']);
    fixture.destroy();

    const instant = start({ applyText: '' });
    click('.main');
    expect($('.foot')).toBeNull();
    press('Enter');
    expect(instant.events).toEqual(['opened']);
  });

  it('clears in place without opening', () => {
    const page = start({ value: 'Captured' });
    click('.clear');
    expect(page.events).toEqual(['cleared']);
    expect($('.field')).toBeNull();
  });

  it('has no clear button for a filter that always has a value, and stays shut when disabled', () => {
    const page = start({ value: 'Today', clearable: false, disabled: true });
    expect($('.clear')).toBeNull();
    click('.main');
    expect(page.events).toEqual([]);
  });

  it('is a sheet with a close button on phones, and keeps initials in the title', () => {
    phone = true;
    start({ label: 'UPI' });
    click('.main');
    expect($('.title').textContent).toBe('Filter by UPI');
    expect($('[role=dialog]').classList).toContain('sheet');
    expect($('[role=dialog]').getAttribute('aria-modal')).toBe('true');
    click('.close');
    expect($('.field')).toBeNull();
  });
});
