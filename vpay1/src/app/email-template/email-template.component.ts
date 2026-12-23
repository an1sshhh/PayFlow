import {
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Subscription, finalize } from 'rxjs';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfListItem,
  PfListViewComponent,
  PfModalComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSpinnerComponent,
  PfTableActionEvent,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination } from '../shared/models';
import { SimpleAccessService } from '../shared/services/simple-access.service';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, isApiPending } from '../shared/utils';
import {
  EditEmailTemplateComponent,
  TEMPLATE_FORM_ID,
} from './components/edit-email-template/edit-email-template.component';
import { EmailTemplate, EmailTemplateRow } from './email-template.models';
import {
  EMAIL_TEMPLATE_COLUMNS,
  EMAIL_TEMPLATE_PAGE_SIZE,
  EMAIL_TEMPLATE_PAGE_SIZE_OPTIONS,
  EmailTemplateService,
  buildFilterBody,
  emailTemplateActions,
} from './email-template.service';

/**
 * Configurations > Email Template Configuration: the email templates (code, description,
 * subject, HTML body). Search by code, view a template with a sandboxed preview, add and edit.
 */
@Component({
  selector: 'app-email-template',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    EditEmailTemplateComponent,
    PfApiPendingBannerComponent,
    PfButtonComponent,
      PfListViewComponent,
    PfModalComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSpinnerComponent,
    PfTableComponent,
  ],
  templateUrl: './email-template.component.html',
  styleUrls: ['./email-template.component.scss'],
})
export class EmailTemplateComponent implements OnInit {
  private readonly service = inject(EmailTemplateService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.emailTemplate, 'Edit'),
  );
  protected readonly actions = computed(() => emailTemplateActions(this.canEdit()));

  protected readonly columns = EMAIL_TEMPLATE_COLUMNS;
  protected readonly pageSizeOptions = EMAIL_TEMPLATE_PAGE_SIZE_OPTIONS;
  protected readonly search = new FormControl('', { nonNullable: true });

  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly rows = signal<EmailTemplateRow[]>([]);
  protected readonly total = signal(0);
  protected readonly page = signal(1);
  protected readonly limit = signal(EMAIL_TEMPLATE_PAGE_SIZE);
  protected readonly pagination = computed<Pagination | null>(() =>
    this.rows().length
      ? {
          currentPage: this.page(),
          limit: this.limit(),
          totalItems: this.total(),
          totalPages: Math.max(1, Math.ceil(this.total() / this.limit())),
        }
      : null,
  );

  // ── View ───────────────────────────────────────────────────────────────────
  protected readonly viewOpen = signal(false);
  protected readonly viewLoading = signal(false);
  protected readonly viewData = signal<EmailTemplate | null>(null);
  protected readonly viewTitle = computed(() => this.viewData()?.tmp_code || 'Email template');
  protected readonly viewItems = computed<PfListItem[]>(() => {
    const template = this.viewData();
    if (!template) {
      return [];
    }
    const items: PfListItem[] = [{ label: 'Template code', value: template.tmp_code, type: 'code' }];
    if (template.subject) {
      items.push({ label: 'Subject', value: template.subject, fullWidth: true });
    }
    if (template.tmp_desc) {
      items.push({ label: 'Description', value: template.tmp_desc, fullWidth: true });
    }
    return items;
  });
  private readonly templateFrame = viewChild<ElementRef<HTMLIFrameElement>>('templateFrame');

  // ── Add / edit ─────────────────────────────────────────────────────────────
  protected readonly editOpen = signal(false);
  /** The template in the edit modal; null adds a new one. */
  protected readonly editRow = signal<EmailTemplateRow | null>(null);
  protected readonly editTitle = computed(() =>
    this.editRow() ? 'Edit email template' : 'Add email template',
  );
  /** The form in the edit modal; the footer buttons submit it and follow its state. */
  private readonly editForm = viewChild(EditEmailTemplateComponent);
  protected readonly templateFormId = TEMPLATE_FORM_ID;
  protected readonly templateSaving = computed(() => this.editForm()?.saving() ?? false);
  protected readonly templateLoading = computed(() => this.editForm()?.loading() ?? false);

  private listSubscription: Subscription | null = null;

  constructor() {
    // The stored HTML goes straight into a sandboxed frame (sandbox="" blocks scripts, forms,
    // popups and same-origin access), so it renders as the recipient sees it.
    effect(() => {
      const frame = this.templateFrame()?.nativeElement;
      const html = this.viewData()?.tmp_template ?? '';
      if (frame) {
        frame.setAttribute('sandbox', '');
        frame.srcdoc = html;
      }
    });
  }

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = this.service
      .list(buildFilterBody(this.search.value, this.page(), this.limit()))
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (page) => {
          this.apiPending.set(false);
          this.rows.set(page.items);
          this.total.set(page.total);
        },
        error: (error: unknown) => {
          this.rows.set([]);
          this.total.set(0);
          this.handleError(error);
        },
      });
  }

  /** Template code search: filters as you type. */
  protected onSearch(): void {
    this.page.set(1);
    this.load();
  }

  protected onReset(): void {
    this.search.setValue('');
    this.page.set(1);
    this.limit.set(EMAIL_TEMPLATE_PAGE_SIZE);
    this.load();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<EmailTemplateRow>): void {
    if (event.action === 'view') {
      this.openView(event.row);
    } else if (event.action === 'edit') {
      this.openEdit(event.row);
    }
  }

  protected addTemplate(): void {
    this.editRow.set(null);
    this.editOpen.set(true);
  }

  /** Footer Cancel: the form restores what was loaded and reports back (closeEdit). */
  protected cancelEdit(): void {
    const form = this.editForm();
    if (form) {
      form.cancel();
    } else {
      this.closeEdit();
    }
  }

  protected closeEdit(): void {
    this.editOpen.set(false);
    this.editRow.set(null);
  }

  /** After a save: back to the first page (the search stays) and a toast. */
  protected onSaved(message: string): void {
    this.closeEdit();
    this.toaster.success(message);
    this.page.set(1);
    this.limit.set(EMAIL_TEMPLATE_PAGE_SIZE);
    this.load();
  }

  protected closeView(): void {
    this.viewOpen.set(false);
    this.viewData.set(null);
  }

  private openEdit(row: EmailTemplateRow): void {
    this.editRow.set(row);
    this.editOpen.set(true);
  }

  /** Loads the full template; when that fails the row's own fields are shown. */
  private openView(row: EmailTemplateRow): void {
    this.viewData.set(null);
    this.viewOpen.set(true);
    this.viewLoading.set(true);
    this.service
      .get(row._id)
      .pipe(
        finalize(() => this.viewLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (template) => this.viewData.set(template),
        error: (error: unknown) => {
          this.viewData.set({ ...row, subject: '', tmp_template: '' });
          this.handleError(error);
        },
      });
  }

  private handleError(error: unknown): void {
    if (isApiPending(error)) {
      this.apiPending.set(true);
      return;
    }
    this.toaster.error(apiErrorMessage(error));
  }
}
