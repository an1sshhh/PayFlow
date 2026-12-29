import { ChangeDetectionStrategy, Component, input, model, output } from '@angular/core';
import { PfButtonComponent, PfFieldGroupComponent, PfIconComponent, PfInputComponent } from '../../ui';

/** The permissions a page offers: remove one, or type a new one and add it. The page keeps the list. */
@Component({
  selector: 'app-permission-tags',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PfButtonComponent, PfFieldGroupComponent, PfIconComponent, PfInputComponent],
  template: `
    <pf-field-group label="Available permissions" width="100%">
      @if (permissions().length > 0) {
        <ul class="tags">
          @for (permission of permissions(); track permission) {
            <li class="tag">
              {{ permission }}
              <button type="button" class="remove" [attr.aria-label]="'Remove ' + permission" (click)="removed.emit(permission)">
                <pf-icon name="close" [size]="12" />
              </button>
            </li>
          }
        </ul>
      }
      <div class="add">
        <pf-input aria-label="New permission" [placeholder]="placeholder()" [maxLength]="50" width="100%" [value]="draft()"
          (valueChange)="draft.set('' + $event)" />
        <pf-button label="Add" type="secondary" size="small" [disabled]="!draft().trim()" (onClick)="added.emit()" />
      </div>
    </pf-field-group>
  `,
  styleUrl: './permission-tags.component.scss',
})
export class PermissionTagsComponent {
  readonly permissions = input.required<string[]>();
  readonly placeholder = input('');
  /** What is typed but not added yet. */
  readonly draft = model('');

  readonly added = output<void>();
  readonly removed = output<string>();
}
