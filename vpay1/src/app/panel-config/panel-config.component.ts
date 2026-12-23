import { Component, DestroyRef, OnInit, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCardComponent,
  PfInputComponent,
  PfPageHeaderComponent,
} from '../shared/components';
import { SimpleAccessService } from '../shared/services/simple-access.service';
import { ToasterService } from '../shared/services/toaster.service';
import { apiErrorMessage, isApiPending, revealErrors } from '../shared/utils';
import { PanelImageKind, PanelImageSelection } from './panel-config.models';
import {
  NO_BRACES_MESSAGE,
  NO_BRACES_PATTERN,
  PANEL_CONFIG_MESSAGES,
  PANEL_IMAGE_ACCEPT,
  PANEL_IMAGE_HINT,
  PanelConfigService,
  buildSaveBody,
  imageFileProblem,
} from './panel-config.service';

/**
 * Configurations > Panel Configuration: the application name and description shown by the
 * panel, plus its logo and favicon (uploaded as images, previewed before saving).
 */
@Component({
  selector: 'app-panel-config',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCardComponent,
    PfInputComponent,
    PfPageHeaderComponent,
  ],
  templateUrl: './panel-config.component.html',
  styleUrls: ['./panel-config.component.scss'],
})
export class PanelConfigComponent implements OnInit {
  private readonly service = inject(PanelConfigService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.panelConfig, 'Edit'),
  );

  protected readonly accept = PANEL_IMAGE_ACCEPT;
  protected readonly imageHint = PANEL_IMAGE_HINT;
  protected readonly braceErrors = { pattern: NO_BRACES_MESSAGE };

  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly logo = signal<PanelImageSelection | null>(null);
  protected readonly favicon = signal<PanelImageSelection | null>(null);

  protected readonly form = new FormGroup({
    applicationName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(NO_BRACES_PATTERN)],
    }),
    description: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(NO_BRACES_PATTERN)],
    }),
  });

  constructor() {
    // Read-only without the Edit access and while a request runs.
    effect(() => {
      const locked = !this.canEdit() || this.loading() || this.saving();
      if (locked) {
        this.form.disable({ emitEvent: false });
      } else {
        this.form.enable({ emitEvent: false });
      }
    });
    this.destroyRef.onDestroy(() => {
      this.revoke(this.logo());
      this.revoke(this.favicon());
    });
  }

  ngOnInit(): void {
    this.loadConfiguration();
  }

  protected loadConfiguration(): void {
    this.loading.set(true);
    this.service
      .load()
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (config) => {
          this.apiPending.set(false);
          this.form.reset({ applicationName: config.name, description: config.desc });
        },
        error: (error: unknown) => this.handleError(error),
      });
  }

  /** Hidden file input change: validates the image and keeps a preview. */
  protected onFileSelected(event: Event, kind: PanelImageKind): void {
    const input = event.target instanceof HTMLInputElement ? event.target : null;
    const file = input?.files?.[0] ?? null;
    if (input) {
      // Lets the same file be picked again after a removal.
      input.value = '';
    }
    if (!file) {
      return;
    }
    const problem = imageFileProblem(file);
    if (problem) {
      this.toaster.error(problem);
      return;
    }
    this.setImage(kind, { file, previewUrl: URL.createObjectURL(file) });
  }

  protected removeImage(kind: PanelImageKind): void {
    this.setImage(kind, null);
  }

  protected save(): void {
    if (!this.canEdit() || this.saving()) {
      return;
    }
    const value = this.form.getRawValue();
    if (!value.applicationName.trim()) {
      revealErrors(this.form);
      this.toaster.error(PANEL_CONFIG_MESSAGES.nameRequired);
      return;
    }
    if (!value.description.trim()) {
      revealErrors(this.form);
      this.toaster.error(PANEL_CONFIG_MESSAGES.descriptionRequired);
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    this.saving.set(true);
    this.service
      .save(buildSaveBody(value, this.logo()?.file ?? null, this.favicon()?.file ?? null))
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.apiPending.set(false);
          this.toaster.success(PANEL_CONFIG_MESSAGES.saved);
          this.setImage('logo', null);
          this.setImage('favicon', null);
          this.loadConfiguration();
        },
        error: (error: unknown) => this.handleError(error, PANEL_CONFIG_MESSAGES.saveFailed),
      });
  }

  private setImage(kind: PanelImageKind, selection: PanelImageSelection | null): void {
    const target = kind === 'logo' ? this.logo : this.favicon;
    this.revoke(target());
    target.set(selection);
  }

  private revoke(selection: PanelImageSelection | null): void {
    if (selection) {
      URL.revokeObjectURL(selection.previewUrl);
    }
  }

  private handleError(error: unknown, fallback?: string): void {
    if (isApiPending(error)) {
      this.apiPending.set(true);
      return;
    }
    this.toaster.error(apiErrorMessage(error, fallback));
  }
}
