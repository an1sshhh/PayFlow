import { ChangeDetectionStrategy, Component, booleanAttribute, inject, input } from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';
import { ThemeChoice, ThemeService } from './theme.service';

let nextId = 0;

/** Light, Dark or Same as device. `icons` leaves out the words, for the sign-in pages. */
@Component({
  selector: 'pf-theme-picker',
  standalone: true,
  imports: [PfIconComponent],
  template: `
    <fieldset class="group">
      <legend class="legend">Theme</legend>
      <div class="options">
        @for (option of options; track option.value) {
          <label class="option" [attr.title]="option.label">
            <input type="radio" [name]="name" [value]="option.value" [checked]="theme.choice() === option.value" (change)="theme.choose(option.value)" />
            <pf-icon [name]="option.icon" [size]="16" />
            <span class="word">{{ option.label }}</span>
          </label>
        }
      </div>
    </fieldset>
  `,
  styleUrl: './theme-picker.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.is-icons]': 'icons()' },
})
export class PfThemePickerComponent {
  readonly icons = input(false, { transform: booleanAttribute });

  protected readonly theme = inject(ThemeService);
  protected readonly name = `theme-${nextId++}`;
  protected readonly options: { value: ThemeChoice; label: string; icon: string }[] = [
    { value: 'light', label: 'Light', icon: 'sun' },
    { value: 'dark', label: 'Dark', icon: 'moon' },
    { value: 'device', label: 'Same as device', icon: 'screen' },
  ];
}
