import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PfButtonComponent } from './button.component';

@Component({
  imports: [PfButtonComponent],
  template: `
    <pf-button
      label="Save"
      aria-label="Save merchant"
      [disabled]="disabled()"
      [loading]="loading()"
      (onClick)="clicks.push($event)"
      (click)="native = native + 1"
    >
      <b slot="left">L</b> now <b slot="right">R</b>
    </pf-button>
    <pf-button>Add new</pf-button>
    <pf-button label="Remove" borderType="none" borderColor="orange" [customStyle]="{ 'font-weight': 'bold' }" destructive />
  `,
})
class Host {
  disabled = signal(false);
  loading = signal(false);
  clicks: Event[] = [];
  native = 0;
}

describe('PfButtonComponent', () => {
  function setup() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
    return { fixture, host: fixture.componentInstance, buttons };
  }

  it('emits the click event, and the page can also listen to the native click', () => {
    const { host, buttons } = setup();
    buttons[0].click();
    expect(host.clicks.length).toBe(1);
    expect(host.clicks[0].type).toBe('click');
    expect(host.native).toBe(1);
  });

  it('does nothing while disabled or loading', () => {
    const { fixture, host, buttons } = setup();
    host.disabled.set(true);
    fixture.detectChanges();
    expect(buttons[0].disabled).toBe(true);
    buttons[0].click();

    host.disabled.set(false);
    host.loading.set(true);
    fixture.detectChanges();
    expect(buttons[0].disabled).toBe(true);
    expect(buttons[0].getAttribute('aria-busy')).toBe('true');
    expect(buttons[0].querySelector('pf-spinner')).not.toBeNull();
    buttons[0].click();
    expect(host.clicks).toEqual([]);
    expect(host.native).toBe(0);
  });

  it('shows the slots around the label, and content without a label', () => {
    const { buttons } = setup();
    expect(buttons[0].textContent!.replace(/\s+/g, ' ').trim()).toBe('LSave now R');
    expect(buttons[1].textContent!.trim()).toBe('Add new');
  });

  it('is never a submit button and names the control, not the wrapper', () => {
    const { buttons } = setup();
    expect(buttons[0].type).toBe('button');
    expect(buttons[0].getAttribute('aria-label')).toBe('Save merchant');
    expect(buttons[0].closest('pf-button')!.hasAttribute('aria-label')).toBe(false);
  });

  it('applies one-off styles only when they are set', () => {
    const { buttons } = setup();
    expect(buttons[0].getAttribute('style') ?? '').toBe('');
    expect(buttons[2].style.borderWidth).toMatch(/^0(px)?$/);
    expect(buttons[2].style.borderColor).toBe('orange');
    expect(buttons[2].style.fontWeight).toBe('bold');
    expect(buttons[2].classList).toContain('is-destructive');
  });

  it('submits the surrounding form only when asked to', () => {
    const fixture = TestBed.createComponent(PfButtonComponent);
    const type = (): string | null => fixture.nativeElement.querySelector('button').getAttribute('type');
    fixture.detectChanges();
    expect(type()).toBe('button');
    fixture.componentRef.setInput('submit', true);
    fixture.detectChanges();
    expect(type()).toBe('submit');
  });
});
