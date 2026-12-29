import { Component, computed, input, signal } from '@angular/core';
import { PfButtonComponent, PfSectionComponent } from '../../../../../ui';
import { SettingRowComponent } from '../developers/setting-row.component';

/** A credential as its first and last three characters. */
const masked = (key: string): string => (key ? key.substring(0, 3) + '*********' + key.substring(key.length - 3) : '****************');

/** Developers, Keys and security: the pair a merchant's system signs in with. Shown only, never edited here. */
@Component({
  selector: 'app-api-keys',
  imports: [PfButtonComponent, PfSectionComponent, SettingRowComponent],
  template: `
    <pf-section title="API keys" subtitle="The merchant's systems use these to talk to PayFlow.">
      @for (key of keys(); track key.id) {
        <app-setting-row [name]="key.name" [tech]="key.tech" [hint]="shown().has(key.id) ? key.value : masked(key.value)">
          <pf-button type="secondary" size="medium" [label]="shown().has(key.id) ? 'Hide' : 'Show'"
            [aria-label]="(shown().has(key.id) ? 'Hide ' : 'Show full ') + key.id" (onClick)="toggle(key.id)" />
        </app-setting-row>
      }
    </pf-section>
  `,
})
export class ApiKeysComponent {
  readonly mid = input('');
  readonly password = input('');

  protected readonly keys = computed(() => [
    { id: 'MID', name: 'Merchant ID', tech: 'MID', value: this.mid() },
    { id: 'key', name: 'Key', tech: 'Password', value: this.password() },
  ]);
  /** The ones shown in full. */
  protected readonly shown = signal<ReadonlySet<string>>(new Set());
  protected readonly masked = masked;

  protected toggle(id: string): void {
    this.shown.update(shown => {
      const next = new Set(shown);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
}
