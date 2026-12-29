import { Component, DestroyRef, Input, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { PfInputComponent, PfSectionComponent, PfSwitchComponent, PfToastComponent } from '../../../../../ui';
import { SettingRowComponent } from '../developers/setting-row.component';
import { ApiService } from '../../../../../shared/services/api.service';
import { sectionEdits } from '../../merchant-edits';
import { environment } from '../../../../../../environments/environment';

interface TokenConfig {
  use_token_config: boolean;
  scenario_1: boolean;
  scenario_2: boolean;
  max_token_limit: number;
  // Sub-option of Direct (scenario_2): only meaningful, and only editable, while Direct is on.
  is_step_direct: boolean;
}

type ToastType = 'success' | 'error' | 'warning' | 'info';

// max_token_limit is stored in the DB ×100 (e.g. 41.50 on screen → 4150 in DB).
const LIMIT_SCALE = 100;

// Upper bound for the limit on screen: 1 crore (1,00,00,000).
const MAX_TOKEN_LIMIT = 10_000_000;

@Component({
  selector: 'app-token-config',
  imports: [ReactiveFormsModule, PfInputComponent, PfSectionComponent, PfSwitchComponent, PfToastComponent, SettingRowComponent],
  templateUrl: './token-config.component.html',
  styleUrl: './token-config.component.scss'
})
export class TokenConfigComponent implements OnInit {
  @Input() merchantId = '';

  private readonly apiService = inject(ApiService);
  private readonly destroyRef = inject(DestroyRef);

  readonly isLoading = signal(true);
  readonly isSaving = signal(false);
  // True right after a keystroke/paste was rejected for going above MAX_TOKEN_LIMIT.
  readonly limitCapped = signal(false);
  readonly toast = signal<{ message: string; type: ToastType } | null>(null);

  readonly form = new FormGroup({
    use_token_config: new FormControl(false, { nonNullable: true }),
    scenario_1: new FormControl(false, { nonNullable: true }),
    scenario_2: new FormControl(false, { nonNullable: true }),
    max_token_limit: new FormControl(0, {
      nonNullable: true,
      updateOn: 'blur',
      validators: [Validators.required, Validators.min(0), Validators.max(MAX_TOKEN_LIMIT), Validators.pattern(/^\d+(\.\d{1,2})?$/)]
    }),
    is_step_direct: new FormControl(false, { nonNullable: true }),
  });

  readonly edits = sectionEdits({
    id: 'tokens',
    read: () => this.form.getRawValue(),
    write: value => {
      this.form.setValue(value, { emitEvent: false });
      this.syncEnabled();
    },
    place: 'developers/saved-cards',
    load: () => this.load(),
    save: () => this.save(),
    reset: () => this.limitCapped.set(false),
  });

  ngOnInit(): void {
    // Direct gates Step Direct. Toggling never touches its value, so switching
    // Direct back on restores what was there.
    this.form.controls.scenario_2.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.syncEnabled());

    this.load();
  }

  private load(): void {
    if (!this.merchantId) {
      this.isLoading.set(false);
      return;
    }
    this.isLoading.set(true);
    this.edits.keep();
    this.apiService.get(`${environment.apiUrl}/merchant/token-config/byid/${this.merchantId}`)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res: any) => {
          const data: Partial<TokenConfig> = res?.data ?? {};
          const config: TokenConfig = {
            use_token_config: data.use_token_config === true,
            scenario_1: data.scenario_1 === true,
            scenario_2: data.scenario_2 === true,
            max_token_limit: (Number(data.max_token_limit) || 0) / LIMIT_SCALE,
            is_step_direct: data.is_step_direct === true,
          };
          this.form.setValue(config, { emitEvent: false });
          this.syncEnabled();
          this.form.markAsPristine();
          this.edits.loaded();
          this.isLoading.set(false);
        },
        error: (err: any) => {
          this.isLoading.set(false);
          this.showToast(err?.message || 'Failed to load token config', 'error');
          this.edits.notLoaded();
        }
      });
  }

  private syncEnabled(): void {
    const control = this.form.controls.is_step_direct;
    this.form.controls.scenario_2.value
      ? control.enable({ emitEvent: false })
      : control.disable({ emitEvent: false });
  }

  /** Step Direct is editable only while Direct is on. */
  get stepDirectEnabled(): boolean {
    return this.form.controls.is_step_direct.enabled;
  }

  // Last value typed into the limit field that was within MAX_TOKEN_LIMIT.
  private lastValidLimit = '';

  rememberLimit(event: Event): void {
    if (event.target instanceof HTMLInputElement) {
      this.lastValidLimit = event.target.value;
    }
  }

  /** Undo any keystroke or paste that would take the limit above 1 crore. */
  capLimit(event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (input.value === '' || Number(input.value) <= MAX_TOKEN_LIMIT) {
      // Skip the re-fired event below so the warning stays up until the user types again.
      if (event.isTrusted) this.limitCapped.set(false);
      this.lastValidLimit = input.value;
      return;
    }
    this.limitCapped.set(true);
    input.value = this.lastValidLimit;
    // pf-input already pushed the rejected value into the form; re-fire so it pushes the restored one.
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  get limitError(): string {
    const control = this.form.controls.max_token_limit;
    if (control.valid) return '';
    if (control.hasError('max')) return 'Max token limit cannot be more than 1,00,00,000 (1 crore)';
    return 'Enter 0 or more, with up to 2 decimal places';
  }

  /** Called by the parent edit-merchant Save button — the only place this tab hits the API. */
  save(): void {
    if (!this.merchantId || this.isSaving()) return;

    const raw = this.form.getRawValue();
    if (this.form.controls.max_token_limit.invalid) {
      this.showToast(this.limitError, 'error');
      this.edits.failed(this.limitError, { path: 'max_token_limit' });
      return;
    }

    const data: TokenConfig = {
      use_token_config: raw.use_token_config,
      scenario_1: raw.scenario_1,
      scenario_2: raw.scenario_2,
      // Math.round guards float error, e.g. 0.29 * 100 = 28.999999999999996.
      max_token_limit: Math.round((Number(raw.max_token_limit) || 0) * LIMIT_SCALE),
      // Never stored as on while Direct is off.
      is_step_direct: raw.scenario_2 && raw.is_step_direct,
    };

    this.isSaving.set(true);
    this.edits.sending();
    this.apiService.post(`${environment.apiUrl}/base/create`, {
      data: { _id: this.merchantId, ...data },
      model: 'merchant'
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res: any) => {
          this.isSaving.set(false);
          if (res?.status === false) {
            this.showToast(res?.message || 'Failed to save token config', 'error');
            this.edits.failed(res?.message || 'Failed to save token config');
            return;
          }
          this.showToast('Token config saved successfully!', 'success');
          this.edits.saved();
          this.load();
        },
        error: (err: any) => {
          this.isSaving.set(false);
          this.showToast(err?.message || 'Failed to save token config', 'error');
          this.edits.failed(err?.message || 'Failed to save token config');
        }
      });
  }

  onToastClosed(): void {
    this.toast.set(null);
  }

  private showToast(message: string, type: ToastType): void {
    this.toast.set({ message, type });
  }
}
