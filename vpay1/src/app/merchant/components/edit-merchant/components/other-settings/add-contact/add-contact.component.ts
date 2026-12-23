import { Component, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { outputFromObservable, toObservable } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfInputComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../../../../../../shared/components';
import { MerchantContact } from '../../../../../../shared/models';
import { ToasterService } from '../../../../../../shared/services';
import { apiErrorMessage, revealErrors } from '../../../../../../shared/utils';
import { MerchantService } from '../../../../../merchant.service';

/** At most this many contacts (the API refuses more). */
const MAX_CONTACTS = 20;

interface ContactRow {
  id: string;
  index: number;
  name: string;
  phone: string;
  email: string;
}

/** More contacts of the merchant (settings `contacts`): add, remove, save the whole list. */
@Component({
  selector: 'app-add-contact',
  standalone: true,
  imports: [ReactiveFormsModule, PfButtonComponent, PfInputComponent, PfTableComponent],
  templateUrl: './add-contact.component.html',
  styleUrls: ['./add-contact.component.scss'],
})
export class AddContactComponent implements OnInit {
  private readonly service = inject(MerchantService);
  private readonly toaster = inject(ToasterService);

  readonly merchantId = input.required<string>();
  /** The saved list the dialog starts from. */
  readonly contacts = input<MerchantContact[]>([]);
  readonly readOnly = input<boolean>(false);
  /** The list as the API stored it, after a successful save. */
  readonly saved = output<MerchantContact[]>();
  readonly closed = output<void>();

  protected readonly saving = signal(false);
  /** True while a save is on its way; the host passes it to pf-modal [busy] so the dialog stays open. */
  readonly busy = outputFromObservable(toObservable(this.saving));
  protected readonly draft = signal<MerchantContact[]>([]);
  protected readonly full = computed(() => this.draft().length >= MAX_CONTACTS);
  protected readonly rows = computed<ContactRow[]>(() =>
    this.draft().map((contact, index) => ({
      id: `contact-${index}`,
      index,
      name: contact.name,
      phone: contact.phone ?? '-',
      email: contact.email,
    })),
  );
  protected readonly columns: PfTableColumn<ContactRow>[] = [
    { key: 'name', label: 'Name' },
    { key: 'phone', label: 'Phone' },
    { key: 'email', label: 'Email' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ];
  protected readonly actions = computed<PfTableAction<ContactRow>[]>(() =>
    this.readOnly() ? [] : [{ id: 'remove', label: 'Remove', icon: 'trash', tone: 'warning' }],
  );

  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(120)] }),
    phone: new FormControl('', { nonNullable: true, validators: [Validators.pattern(/^\+?[0-9]{6,15}$/)] }),
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email, Validators.maxLength(254)],
    }),
  });

  ngOnInit(): void {
    this.draft.set([...this.contacts()]);
  }

  protected add(): void {
    if (this.full()) {
      this.toaster.error(`At most ${MAX_CONTACTS} contacts.`);
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const phone = value.phone.trim();
    this.draft.set([
      ...this.draft(),
      { name: value.name.trim(), phone: phone === '' ? null : phone, email: value.email.trim().toLowerCase() },
    ]);
    this.form.reset();
  }

  protected onAction(event: PfTableActionEvent<ContactRow>): void {
    if (event.action === 'remove') {
      this.draft.set(this.draft().filter((_, index) => index !== event.row.index));
    }
  }

  protected save(): void {
    this.saving.set(true);
    this.service
      .updateSettings(this.merchantId(), { contacts: this.draft() })
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (settings) => {
          this.toaster.success('Contacts saved successfully.');
          this.saved.emit(settings.contacts ?? this.draft());
          this.closed.emit();
        },
        error: (error: unknown) => this.toaster.error(apiErrorMessage(error, 'Contacts could not be saved.')),
      });
  }
}
