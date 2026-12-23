import { Component, computed, input, model, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';

import {
  PfButtonComponent,
  PfInputComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../../../shared/components';
import { EMAIL_PATTERN } from '../../merchant.utils';

interface EmailRow {
  id: string;
  email: string;
}

/** An editable list of email recipients (add, edit, remove). */
@Component({
  selector: 'app-email-list',
  standalone: true,
  imports: [ReactiveFormsModule, PfButtonComponent, PfInputComponent, PfTableComponent],
  templateUrl: './email-list.component.html',
  styleUrls: ['./email-list.component.scss'],
})
export class EmailListComponent {
  readonly emails = model<string[]>([]);
  readonly label = input<string>('Email');
  readonly placeholder = input<string>('name@example.com');
  readonly emptyMessage = input<string>('No recipients yet');
  /** Hint under the empty message; hidden when read-only. */
  readonly emptyDescription = input<string>('Add an email above.');
  readonly readOnly = input<boolean>(false);
  readonly max = input<number>(50);

  protected readonly editing = signal<string | null>(null);
  protected readonly control = new FormControl('', {
    nonNullable: true,
    validators: [Validators.pattern(EMAIL_PATTERN)],
  });
  protected readonly error = signal('');

  protected readonly rows = computed<EmailRow[]>(() =>
    this.emails().map((email) => ({ id: email, email })),
  );
  protected readonly columns: PfTableColumn<EmailRow>[] = [
    { key: 'email', label: 'Email' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ];
  protected readonly actions = computed<PfTableAction<EmailRow>[]>(() =>
    this.readOnly()
      ? []
      : [
          { id: 'edit', label: 'Edit', icon: 'edit' },
          { id: 'remove', label: 'Remove', icon: 'trash', tone: 'warning' },
        ],
  );

  protected add(): void {
    const email = this.control.value.trim().toLowerCase();
    this.error.set('');
    if (!email || !EMAIL_PATTERN.test(email)) {
      this.error.set('Enter a valid email address.');
      return;
    }
    const editing = this.editing();
    const others = this.emails().filter((item) => item !== editing);
    if (others.includes(email)) {
      this.error.set('This email is already in the list.');
      return;
    }
    if (!editing && others.length >= this.max()) {
      this.error.set(`At most ${this.max()} recipients.`);
      return;
    }
    this.emails.set(
      editing ? this.emails().map((item) => (item === editing ? email : item)) : [...others, email],
    );
    this.editing.set(null);
    this.control.reset('');
  }

  protected cancelEdit(): void {
    this.editing.set(null);
    this.control.reset('');
    this.error.set('');
  }

  protected onAction(event: PfTableActionEvent<EmailRow>): void {
    if (event.action === 'edit') {
      this.editing.set(event.row.email);
      this.control.setValue(event.row.email);
    } else if (event.action === 'remove') {
      this.emails.set(this.emails().filter((item) => item !== event.row.email));
      if (this.editing() === event.row.email) {
        this.cancelEdit();
      }
    }
  }
}
