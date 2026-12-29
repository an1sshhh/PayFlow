import { Component, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PfModalComponent } from './modal.component';

@Component({
  imports: [PfModalComponent],
  template: `
    <button id="opener" (click)="open.set(true)">Open</button>
    <form (submit)="submitted = submitted + 1; $event.preventDefault()">
      <pf-modal
        title="Edit user"
        [isOpen]="open()"
        [backdrop]="backdrop()"
        [closable]="closable()"
        [loading]="loading()"
        (isOpenChange)="log.push('isOpenChange ' + $event)"
        (visibleChange)="log.push('visibleChange ' + $event)"
        (backdropClick)="log.push('backdropClick')"
        (close)="onClose()"
      >
        <input id="name" />
        <button id="save" slot="footer" type="submit">Save</button>
      </pf-modal>
    </form>
    <pf-modal [(visible)]="second"><input id="inner" /></pf-modal>
  `,
})
class Host {
  open = signal(false);
  second = signal(false);
  backdrop = signal(true);
  closable = signal(true);
  loading = signal(false);
  keepOpen = false;
  submitted = 0;
  log: string[] = [];
  first = viewChild.required(PfModalComponent);
  onClose() {
    this.log.push('close');
    if (!this.keepOpen) this.open.set(false);
  }
}

const EMITTED = ['visibleChange false', 'isOpenChange false', 'close'];

describe('PfModalComponent', () => {
  let detach: () => void;
  afterEach(() => detach());

  function setup() {
    const fixture = TestBed.createComponent(Host);
    const el: HTMLElement = fixture.nativeElement;
    document.body.appendChild(el); // focus needs a connected element
    detach = () => (fixture.destroy(), el.remove());
    fixture.detectChanges();
    const host = fixture.componentInstance;
    const opener = el.querySelector<HTMLElement>('#opener')!;
    const show = () => (opener.focus(), opener.click(), fixture.detectChanges());
    const dialog = () => el.querySelector<HTMLElement>('[role=dialog]');
    const key = (type: string, k: string, target: Element = document.activeElement!) => {
      const event = new KeyboardEvent(type, { key: k, keyCode: k === 'Escape' ? 27 : 13, bubbles: true, cancelable: true } as KeyboardEventInit);
      target.dispatchEvent(event);
      return event;
    };
    return { fixture, host, el, opener, show, dialog, key };
  }

  it('opens in place, named by its title, with focus on the dialog', () => {
    const { show, dialog, el } = setup();
    expect(dialog()).toBeNull();
    show();
    const panel = dialog()!;
    expect(panel.closest('form')).not.toBeNull();
    expect(el.querySelector('#' + panel.getAttribute('aria-labelledby'))!.textContent).toBe('Edit user');
    expect(el.querySelector('pf-modal')!.hasAttribute('title')).toBe(false);
    expect(panel.querySelector('footer #save')).not.toBeNull();
    expect(document.activeElement).toBe(panel);
  });

  it('keeps a submit button in the footer connected to the form around the modal', () => {
    const { show, dialog, host } = setup();
    show();
    dialog()!.querySelector<HTMLElement>('#save')!.click();
    expect(host.submitted).toBe(1);
  });

  it('closes from the button: two-way outputs first, then close, and returns focus', () => {
    const { fixture, host, show, dialog, opener } = setup();
    show();
    dialog()!.querySelector<HTMLElement>('[aria-label=Close]')!.click();
    expect(host.log).toEqual(EMITTED);
    fixture.detectChanges();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('closes itself even when the page leaves its own flag set', () => {
    const { fixture, host, show, dialog } = setup();
    host.keepOpen = true;
    show();
    host.first().onClose();
    fixture.detectChanges();
    expect(dialog()).toBeNull();
    expect(host.first().isModalVisible).toBe(false);
  });

  it('closes on Escape wherever focus is, also without a close button', () => {
    const { fixture, host, show, dialog, key } = setup();
    host.closable.set(false);
    show();
    expect(dialog()!.querySelector('[aria-label=Close]')).toBeNull();
    (document.activeElement as HTMLElement).blur();
    key('keydown', 'Escape', document.body);
    expect(host.log).toEqual(EMITTED);
    fixture.detectChanges();
    expect(dialog()).toBeNull();
  });

  it('leaves an Escape that a menu inside already used', () => {
    const { host, show, dialog, key } = setup();
    show();
    const input = dialog()!.querySelector('#name')!;
    input.addEventListener('keydown', event => event.preventDefault());
    key('keydown', 'Escape', input);
    expect(host.log).toEqual([]);
  });

  it('waits for the key to come up before giving focus back', () => {
    const { fixture, host, show, dialog, opener, key } = setup();
    show();
    key('keydown', 'Enter', dialog()!);
    host.first().onClose();
    fixture.detectChanges();
    expect(document.activeElement).not.toBe(opener);
    key('keyup', 'Enter', document.body);
    expect(document.activeElement).toBe(opener);
  });

  it('closes on a backdrop click, reported first, unless the press began inside', () => {
    const { host, show, dialog } = setup();
    show();
    const layer = dialog()!.parentElement!;
    dialog()!.click();
    expect(host.log).toEqual([]);

    dialog()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    layer.click();
    expect(host.log).toEqual([]);

    layer.click();
    expect(host.log).toEqual(['backdropClick', ...EMITTED]);
  });

  it('ignores the backdrop when told to', () => {
    const { host, show, dialog } = setup();
    host.backdrop.set(false);
    show();
    dialog()!.parentElement!.click();
    expect(host.log).toEqual([]);
  });

  it('sends Escape to the topmost of two modals and supports [(visible)]', () => {
    const { fixture, host, show, el, key } = setup();
    show();
    host.second.set(true);
    fixture.detectChanges();
    expect(el.querySelectorAll('[role=dialog]').length).toBe(2);
    expect(el.querySelectorAll('[role=dialog]')[1].getAttribute('aria-label')).toBe('Dialog');
    key('keydown', 'Escape');
    fixture.detectChanges();
    expect(host.second()).toBe(false);
    expect(host.open()).toBe(true);
  });

  it('opens again after closing and covers itself while loading', () => {
    const { fixture, host, show, dialog } = setup();
    show();
    host.first().onClose();
    fixture.detectChanges();
    host.loading.set(true);
    show();
    expect(dialog()!.querySelector('pf-spinner')).not.toBeNull();
    expect(dialog()!.getAttribute('aria-busy')).toBe('true');
  });

  it('returns focus when the page removes an open modal', () => {
    const { fixture, show, opener, el } = setup();
    show();
    const parent = document.createElement('div');
    parent.append(opener);
    document.body.append(parent);
    fixture.destroy();
    expect(document.activeElement).toBe(opener);
    expect(el.querySelector('[role=dialog]')).toBeNull();
    parent.remove();
  });
});
