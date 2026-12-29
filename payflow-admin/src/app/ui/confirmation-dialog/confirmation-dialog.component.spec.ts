import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ConfirmationConfig, PfConfirmationDialogComponent } from './confirmation-dialog.component';

@Component({
  imports: [PfConfirmationDialogComponent],
  template: `
    <pf-confirmation-dialog
      [visible]="visible()"
      (visibleChange)="visible.set($event); log.push('visibleChange ' + $event)"
      [config]="config()"
      [loading]="loading()"
      (confirm)="log.push('confirm')"
      (cancel)="log.push('cancel')"
    />
  `,
})
class Host {
  visible = signal(true);
  config = signal<ConfirmationConfig>({ title: 'Delete user', type: 'warning' });
  loading = signal(false);
  log: string[] = [];
}

describe('PfConfirmationDialogComponent', () => {
  let detach: () => void;
  afterEach(() => detach());

  function setup() {
    const fixture = TestBed.createComponent(Host);
    const el: HTMLElement = fixture.nativeElement;
    document.body.appendChild(el);
    detach = () => (fixture.destroy(), el.remove());
    fixture.detectChanges();
    const buttons = () => [...el.querySelectorAll('button')];
    const escape = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return { fixture, host: fixture.componentInstance, el, buttons, escape, dialog: () => el.querySelector<HTMLElement>('[role=alertdialog]') };
  }

  it('fills missing entries with defaults, also when the page changes the config later', () => {
    const { fixture, host, dialog, buttons } = setup();
    expect(dialog()!.querySelector('h2')!.textContent).toBe('Delete user');
    expect(dialog()!.querySelector('p')!.textContent).toBe('Are you sure you want to proceed?');
    expect(buttons().map(b => b.textContent!.trim())).toEqual(['Cancel', 'Confirm']);
    expect(buttons()[1].classList).toContain('is-destructive');

    host.config.set({ message: 'Restore 3 users?', confirmText: 'Restore', type: 'success', showIcon: false });
    fixture.detectChanges();
    expect(dialog()!.querySelector('h2')!.textContent).toBe('Confirm action');
    expect(buttons().map(b => b.textContent!.trim())).toEqual(['Cancel', 'Restore']);
    expect(buttons()[1].classList).not.toContain('is-destructive');
    expect(dialog()!.querySelector('pf-icon')).toBeNull();
  });

  it('stays open on confirm and closes on cancel, cancel first', () => {
    const { fixture, host, buttons, dialog } = setup();
    buttons()[1].click();
    fixture.detectChanges();
    expect(host.log).toEqual(['confirm']);
    expect(dialog()).not.toBeNull();
    buttons()[0].click();
    fixture.detectChanges();
    expect(host.log).toEqual(['confirm', 'cancel', 'visibleChange false']);
    expect(dialog()).toBeNull();
  });

  it('does not report Escape or a click outside as cancel', () => {
    const { fixture, host, dialog, escape } = setup();
    escape();
    fixture.detectChanges();
    expect(host.log).toEqual(['visibleChange false']);
    host.visible.set(true);
    fixture.detectChanges();
    dialog()!.parentElement!.click();
    expect(host.log).toEqual(['visibleChange false', 'visibleChange false']);
  });

  it('cannot be dismissed with preventClose', () => {
    const { fixture, host, dialog, escape } = setup();
    host.config.set({ preventClose: true });
    fixture.detectChanges();
    escape();
    dialog()!.parentElement!.click();
    expect(host.log).toEqual([]);
  });

  it('focuses the dialog, not a button, and keeps focus there while loading', () => {
    const { fixture, host, dialog, buttons } = setup();
    expect(document.activeElement).toBe(dialog());
    buttons()[1].focus();
    host.loading.set(true);
    fixture.detectChanges();
    expect(buttons().every(b => b.disabled)).toBe(true);
    expect(document.activeElement).toBe(dialog());
  });
});
