import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { PfAttentionCardComponent } from './attention-card.component';
import { PfAttentionRowComponent } from './attention-row.component';

@Component({
  imports: [PfAttentionRowComponent, PfAttentionCardComponent],
  template: `<pf-attention-row label="To look at">
    <pf-attention-card tone="warning" icon="warning" title="Top failure" value="52 payments" sentence="Insufficient funds." action="See payments"
      [loading]="loading" (act)="acted = acted + 1" />
    <pf-attention-card title="No reason recorded" value="8 failures" sentence="No reason came back." />
  </pf-attention-row>`,
})
class Page {
  loading = false;
  acted = 0;
}

describe('Attention cards', () => {
  const start = (loading = false) => {
    const fixture = TestBed.createComponent(Page);
    fixture.componentInstance.loading = loading;
    fixture.detectChanges();
    return { page: fixture.componentInstance, host: fixture.nativeElement as HTMLElement };
  };

  it('is a named list of titled figures', () => {
    const { host } = start();
    expect(host.querySelector('[role=list]')!.getAttribute('aria-label')).toBe('To look at');
    const [first, second] = [...host.querySelectorAll<HTMLElement>('[role=listitem]')];
    expect(first.dataset['tone']).toBe('warning');
    expect(first.querySelector('h3')!.textContent).toBe('Top failure');
    expect(first.querySelector('.value')!.textContent).toBe('52 payments');
    expect(second.dataset['tone']).toBe('neutral');
    expect(second.querySelector('button')).toBeNull();
  });

  it('acts, and its button says about what', () => {
    const { page, host } = start();
    const button = host.querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('See payments: Top failure');
    button.click();
    expect(page.acted).toBe(1);
  });

  it('shows no figure while loading', () => {
    const { host } = start(true);
    expect(host.querySelector('[role=listitem]')!.textContent!.trim()).toBe('Top failure');
  });
});
