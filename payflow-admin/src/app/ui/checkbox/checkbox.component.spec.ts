import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { expect, vi } from 'vitest';
import { PfCheckboxComponent } from './checkbox.component';

@Component({
  standalone: true,
  imports: [FormsModule, PfCheckboxComponent],
  template: `
    <pf-checkbox class="form" label="Daily" name="daily" [(ngModel)]="daily" />
    <pf-checkbox class="page" [checked]="true" [readonly]="locked" (onValueChange)="heard($event)" aria-label="Row 1" />
  `,
})
class HostComponent {
  daily = false;
  locked = false;
  heard = vi.fn();
}

describe('PfCheckboxComponent', () => {
  const setup = async (locked = false) => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.locked = locked;
    fixture.detectChanges();
    await fixture.whenStable();
    return { host: fixture.componentInstance, box: (css: string): HTMLInputElement => fixture.nativeElement.querySelector(`${css} input`) };
  };

  it('ticks from its label and updates the model', async () => {
    const { host, box } = await setup();
    box('.form').closest('label')!.click();
    expect(box('.form').checked).toBe(true);
    expect(host.daily).toBe(true);
    expect(box('.form').id).toBe('daily');
  });

  it('emits a boolean once per tick, and has a name without a label', async () => {
    const { host, box } = await setup();
    box('.page').click();
    expect(host.heard).toHaveBeenCalledExactlyOnceWith(false);
    expect(box('.page').getAttribute('aria-label')).toBe('Row 1');
  });

  it('does not move while read-only', async () => {
    const { host, box } = await setup(true);
    box('.page').click();
    expect(box('.page').checked).toBe(true);
    expect(host.heard).not.toHaveBeenCalled();
  });
});
