import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  input,
  model,
} from '@angular/core';

import { PfIconComponent, IconName } from '../pf-icon/pf-icon.component';

export interface PfTab {
  id: string;
  label: string;
  icon?: IconName;
  /** Small counter next to the label. */
  count?: number | null;
  disabled?: boolean;
}

/**
 * Tab bar (WAI-ARIA tabs pattern with arrow-key navigation). The page renders the panel of
 * the active tab itself:
 *
 *   <pf-tabs [tabs]="tabs" [(activeTab)]="tab"></pf-tabs>
 *   @switch (tab()) { @case ('attempts') { ... } @case ('events') { ... } }
 *
 * Give each panel `role="tabpanel"` and `[attr.aria-labelledby]="'tab-' + id"` where useful;
 * tab buttons have the id `pf-tab-<id>`.
 */
@Component({
  selector: 'pf-tabs',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-tabs.component.html',
  styleUrls: ['./pf-tabs.component.scss'],
})
export class PfTabsComponent {
  readonly tabs = input.required<readonly PfTab[]>();
  /** Id of the active tab (two-way bindable). */
  readonly activeTab = model<string>('');
  readonly ariaLabel = input<string>('Sections');

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected select(tab: PfTab): void {
    if (!tab.disabled) {
      this.activeTab.set(tab.id);
    }
  }

  protected onKeydown(event: KeyboardEvent, index: number): void {
    const keys: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };
    if (!(event.key in keys) && event.key !== 'Home' && event.key !== 'End') {
      return;
    }
    event.preventDefault();
    const enabled = this.tabs()
      .map((tab, position) => ({ tab, position }))
      .filter((entry) => !entry.tab.disabled);
    if (enabled.length === 0) {
      return;
    }
    let target: { tab: PfTab; position: number };
    if (event.key === 'Home') {
      target = enabled[0];
    } else if (event.key === 'End') {
      target = enabled[enabled.length - 1];
    } else {
      const current = Math.max(
        0,
        enabled.findIndex((entry) => entry.position === index),
      );
      target = enabled[(current + keys[event.key] + enabled.length) % enabled.length];
    }
    this.select(target.tab);
    const buttons = this.host.nativeElement.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons.item(target.position)?.focus();
  }
}
