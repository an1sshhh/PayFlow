import { Component, DestroyRef, Input, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe, NgTemplateOutlet, TitleCasePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { VmsCardComponent } from '../../../../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsSwitchComponent } from '../../../../../shared/components/forms-components/vms-switch/vms-switch.component';
import { VmsInputComponent } from '../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsCheckboxComponent } from '../../../../../shared/components/forms-components/vms-checkbox/vms-checkbox.component';
import { VmsFieldGroupComponent } from '../../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { VmsButtonComponent } from '../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsBadgeComponent } from '../../../../../shared/components/ui-components/vms-badge/vms-badge.component';
import { VmsSpinnerComponent } from '../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsEmptyStateComponent } from '../../../../../shared/components/ui-components/vms-empty-state/vms-empty-state.component';
import { VmsAlertComponent } from '../../../../../shared/components/notification-components/vms-alert/vms-alert.component';
import {
  ConfirmationConfig,
  VmsConfirmationDialogComponent,
} from '../../../../../shared/components/notification-components/vms-confirmation-dialog/vms-confirmation-dialog.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { ApiService } from '../../../../../shared/services/api.service';
import { SimpleAccessService } from '../../../../../shared/services/simpleaccess.service';
import { environment } from '../../../../../../environments/environment';
import {
  MAX_TOKEN_NAME_LENGTH,
  McpAccessData,
  McpKeyResult,
  McpRisk,
  McpTool,
  allDenyAccess,
  findNewGrants,
  getKeyState,
  getRegenerateBlocker,
  getRevealBlocker,
  getScopesBlocker,
  getTokenFormBlocker,
  groupTools,
  isNewTool,
  maskKey,
  newToolsToAdd,
  riskyScopes,
  savedScopes,
  toChoiceMap,
} from './mcp-access.utils';

type ToastType = 'success' | 'error' | 'warning' | 'info';
type BadgeType = 'primary' | 'secondary' | 'success' | 'warning' | 'danger' | 'info';

// Longest tool description shown inside a confirmation dialog, which renders one paragraph.
const CONFIRM_DESCRIPTION_LENGTH = 140;

const RISK_BADGE: Record<McpRisk, BadgeType> = { READ: 'info', WRITE: 'warning', DESTRUCTIVE: 'danger' };
const RISK_LABEL: Record<McpRisk, string> = { READ: 'Read', WRITE: 'Write', DESTRUCTIVE: 'Destructive' };

const DEFAULT_TOAST_MS = 3000;
const LONG_TOAST_MS = 7000;
/** How long the Copy button says "Copied". */
const COPIED_LABEL_MS = 2000;

// Operator wording. The switch and the scopes are cached by the MCP server for a short while; the token is
// looked up fresh on every request, so generating, regenerating and revoking take effect immediately.
const SWITCH_MESSAGES = {
  on: 'MCP access turned on. Changes take up to about 30 seconds to apply. New tools appear only after the MCP server restarts.',
  off: 'MCP access turned off. Changes take up to about 30 seconds to apply.',
} as const;
const TOKEN_MESSAGES = {
  generate: 'Token generated. It works immediately.',
  rotate: 'Token regenerated. The previous token stopped working immediately.',
  revoke: 'Token revoked. It stopped working immediately.',
} as const;
const SCOPES_SAVED = 'Scopes updated. The token stays the same. Changes take up to about 30 seconds to apply.';

type TokenAction = keyof typeof TOKEN_MESSAGES;

/**
 * MCP access for one merchant, laid out like creating a personal access token: allow it (the switch), name the
 * token, choose its scopes, generate. There is no Save button: every action here takes effect when it is made.
 *
 * Once a token exists it can be shown, hidden and copied as often as needed (the server keeps an encrypted copy
 * and audits every view), and its scopes can be edited, for example to add a tool that shipped after the token
 * was made. Editing scopes never changes the token. Its name is fixed.
 *
 * IP whitelisting and transaction limits are not set here: the hosted-page MCP server uses the merchant's own
 * Velocity & Monitoring settings, so each setting has one home.
 */
@Component({
  selector: 'app-mcp-access',
  imports: [
    FormsModule,
    ReactiveFormsModule,
    DatePipe,
    NgTemplateOutlet,
    TitleCasePipe,
    VmsCardComponent,
    VmsSwitchComponent,
    VmsInputComponent,
    VmsCheckboxComponent,
    VmsFieldGroupComponent,
    VmsButtonComponent,
    VmsBadgeComponent,
    VmsSpinnerComponent,
    VmsEmptyStateComponent,
    VmsAlertComponent,
    VmsConfirmationDialogComponent,
    VmsToastComponent,
  ],
  templateUrl: './mcp-access.component.html',
  styleUrl: './mcp-access.component.scss'
})
export class McpAccessComponent implements OnInit {
  @Input() merchantId = '';

  private readonly apiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly destroyRef = inject(DestroyRef);

  readonly isLoading = signal(true);
  /** True while a change of the switch is being saved. */
  readonly isSaving = signal(false);
  readonly loadError = signal('');
  readonly editAccess = signal(false);
  readonly toast = signal<{ message: string; type: ToastType; duration: number } | null>(null);

  /** What the server last returned. */
  readonly data = signal<McpAccessData | null>(null);

  /** The "allow this merchant" switch as it is on screen. It is saved the moment it changes. */
  readonly enabled = signal(false);

  // ── The token form: name, then scopes. The scopes list is also the picker while editing an active token ──
  readonly name = signal('');
  readonly selected = signal<ReadonlySet<string>>(new Set());

  readonly form = new FormGroup({
    enabled: new FormControl(false, { nonNullable: true }),
    name: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(MAX_TOKEN_NAME_LENGTH)] }),
  });

  readonly maxNameLength = MAX_TOKEN_NAME_LENGTH;

  // ── Derived state ──────────────────────────────────────────────────────────
  /** Editing needs the Edit permission and a MID to key the record on. */
  readonly canEdit = computed(() => this.editAccess() && !!this.data()?.mid);

  /** Everything under the switch is usable only while MCP access is allowed. */
  readonly formEditable = computed(() => this.canEdit() && this.enabled());

  readonly keyState = computed(() => getKeyState(this.data()));
  readonly maskedKey = computed(() => maskKey(this.data()?.key_id ?? null));

  /** The creation form shows while there is no active token. */
  readonly tokenFormVisible = computed(() => this.keyState() !== 'ACTIVE');

  readonly scopeGroups = computed(() => groupTools(this.data()?.tools ?? []));

  /** The names of the tools the active token covers, as saved. Whether or not the merchant is currently switched on. */
  private readonly savedScopeNames = computed(() => {
    const d = this.data();
    return d ? savedScopes(d.tools, d.tool_access) : [];
  });

  /** The active token's scopes as saved. */
  readonly tokenScopes = computed<McpTool[]>(() => {
    const d = this.data();
    if (!d) return [];
    const covered = new Set(this.savedScopeNames());
    return d.tools.filter((tool) => covered.has(tool.name));
  });

  /** New tools (first seen this week) that the active token does not cover yet: worth adding. */
  readonly newToolsAvailable = computed(() => newToolsToAdd(this.data()?.tools ?? [], this.savedScopeNames()));
  readonly newToolNames = computed(() => this.newToolsAvailable().map((tool) => tool.title || tool.name).join(', '));

  /** Why the form cannot be submitted yet (null when it can). */
  readonly formBlocker = computed(() => getTokenFormBlocker({
    hasMid: !!this.data()?.mid,
    enabled: this.enabled(),
    name: this.name(),
    scopeCount: this.selected().size,
  }));

  /** Why the active token cannot be regenerated right now (null when it can). */
  readonly regenerateBlocker = computed(() => getRegenerateBlocker({
    hasMid: !!this.data()?.mid,
    enabled: this.enabled(),
    savedEnabled: this.data()?.enabled ?? false,
    savedScopeCount: this.tokenScopes().length,
  }));

  /** True while a token request (generate, regenerate, revoke, show, edit scopes) is running. */
  readonly keyBusy = signal(false);

  // ── Showing the token ──────────────────────────────────────────────────────
  /**
   * The full token, held here only while it is on screen. It is deliberately not part of `data`, is never stored
   * in the browser, and is dropped when it is hidden, revoked, or the key changes.
   */
  readonly revealedToken = signal<string | null>(null);
  readonly tokenVisible = computed(() => this.revealedToken() !== null);
  readonly keyCopied = signal(false);
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;

  /** What the Token field shows: the real token while shown, otherwise the masked key id. */
  readonly tokenText = computed(() => this.revealedToken() ?? this.maskedKey());

  /** Why the token cannot be shown or copied (null when it can). */
  readonly revealBlocker = computed(() => getRevealBlocker({
    canEdit: this.canEdit(),
    canReveal: this.data()?.can_reveal ?? false,
  }));

  // ── Editing the scopes of the active token ─────────────────────────────────
  readonly editingScopes = signal(false);
  readonly scopesBlocker = computed(() => getScopesBlocker({
    enabled: this.enabled(),
    selected: this.selected(),
    saved: this.savedScopeNames(),
  }));

  // ── Confirmation before anything risky ─────────────────────────────────────
  /** What happens if the operator says yes. Null means no dialog is open. */
  readonly confirmAction = signal<(() => void) | null>(null);
  /** What happens if the operator says no, for changes already shown on screen (the switch). */
  private readonly confirmCancel = signal<(() => void) | null>(null);
  readonly confirmConfig = signal<ConfirmationConfig>({});

  ngOnInit(): void {
    this.destroyRef.onDestroy(() => {
      if (this.copiedTimer) clearTimeout(this.copiedTimer);
    });

    this.form.controls.enabled.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((value) => this.onSwitchChanged(value));

    this.form.controls.name.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((value) => this.name.set(value));

    this.simpleAccessService.getData('Merchant Management', 'Merchant List')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((access) => {
        this.editAccess.set(!!access?.access?.includes('Edit'));
        this.syncEditable();
      });

    this.load();
  }

  load(): void {
    if (!this.merchantId) {
      this.isLoading.set(false);
      return;
    }
    this.isLoading.set(true);
    this.loadError.set('');
    this.apiService.get<McpAccessData>(`${environment.apiUrl}/merchant/mcp-access/byid/${this.merchantId}`)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res: any) => {
          this.isLoading.set(false);
          if (res?.status === false || !res?.data) {
            this.loadError.set(res?.message || 'Failed to load MCP access');
            return;
          }
          this.adopt(res.data, true);
        },
        error: (err: any) => {
          this.isLoading.set(false);
          this.loadError.set(err?.message || 'Failed to load MCP access');
        }
      });
  }

  /**
   * Takes the server's state as the new baseline. The token form (name and scopes) is cleared too, unless
   * `resetTokenForm` is false because the operator is partway through using it (only the switch or the scopes changed).
   * A token held for display belongs to one key, so it is dropped when that key is revoked or replaced.
   */
  private adopt(data: McpAccessData, resetTokenForm: boolean): void {
    const previousKeyId = this.data()?.key_id ?? null;
    this.data.set(data);
    if (getKeyState(data) !== 'ACTIVE' || data.key_id !== previousKeyId) {
      this.revealedToken.set(null);
      this.setCopied(false);
    }
    this.enabled.set(data.enabled);
    this.form.controls.enabled.setValue(data.enabled, { emitEvent: false });
    if (resetTokenForm) {
      this.name.set('');
      this.selected.set(new Set());
      this.editingScopes.set(false);
      this.form.controls.name.setValue('', { emitEvent: false });
    }
    this.syncEditable();
  }

  /** The switch needs permission, a MID, and no change in flight. The name field also needs the switch to be ON. */
  private syncEditable(): void {
    const { enabled, name } = this.form.controls;
    if (!this.canEdit()) {
      this.form.disable({ emitEvent: false });
      return;
    }
    if (this.isSaving()) {
      enabled.disable({ emitEvent: false });
    } else {
      enabled.enable({ emitEvent: false });
    }
    if (this.enabled()) {
      name.enable({ emitEvent: false });
    } else {
      name.disable({ emitEvent: false });
    }
  }

  riskBadge(risk: McpRisk): BadgeType {
    return RISK_BADGE[risk] ?? 'secondary';
  }

  riskLabel(risk: McpRisk): string {
    return RISK_LABEL[risk] ?? risk;
  }

  isNew(tool: McpTool): boolean {
    return isNewTool(tool);
  }

  // ── The "allow" switch: saved the moment it is flipped ─────────────────────
  private onSwitchChanged(requested: boolean): void {
    const d = this.data();
    if (!d || !this.canEdit() || this.isSaving()) {
      this.revertSwitch();
      return;
    }
    if (requested === d.enabled) {
      this.enabled.set(requested);
      this.syncEditable();
      return;
    }

    const hasToken = this.keyState() === 'ACTIVE';

    if (!requested) {
      if (!hasToken) {
        this.persistSwitch(false);
        return;
      }
      // Turning it off stops a token that is in use.
      this.openConfirm({
        title: 'Turn off MCP access?',
        message: 'The token stops working within about 30 seconds, and the merchant\'s live chatbot is refused until you turn it back on.',
        confirmText: 'Turn off',
        cancelText: 'Keep on',
        type: 'warning',
        showIcon: true,
      }, () => this.persistSwitch(false), () => this.revertSwitch());
      return;
    }

    // Turning on re-activates the scopes already saved for the token. If any can change state, ask first.
    if (hasToken) {
      const saved = toChoiceMap(d.tools, d.tool_access);
      const grants = findNewGrants(d.tools, { enabled: false, choices: saved }, { enabled: true, choices: saved });
      if (grants.length) {
        this.openConfirm({
          title: 'Switch on tools that can change state?',
          message: `Agents using this token for ${d.mid} will be able to: ${this.describe(grants)}`,
          confirmText: 'Turn on',
          cancelText: 'Keep off',
          type: 'warning',
          showIcon: true,
        }, () => this.persistSwitch(true), () => this.revertSwitch());
        return;
      }
    }
    this.persistSwitch(true);
  }

  /** Puts the switch back to what is saved, after a refusal or a failure. */
  private revertSwitch(): void {
    const saved = this.data()?.enabled ?? false;
    this.form.controls.enabled.setValue(saved, { emitEvent: false });
    this.enabled.set(saved);
    this.syncEditable();
  }

  private persistSwitch(requested: boolean): void {
    const d = this.data();
    if (!d) return;

    this.enabled.set(requested);
    this.isSaving.set(true);
    this.syncEditable();

    // With no token yet, switching on grants nothing: every tool is denied until a token is generated with
    // explicit scopes. Otherwise the saved scopes go back exactly as they are.
    const toolAccess = requested && this.keyState() !== 'ACTIVE' ? allDenyAccess(d.tools) : d.tool_access;

    this.apiService.put<McpAccessData>(`${environment.apiUrl}/merchant/mcp-access/byid/${this.merchantId}`, {
      enabled: requested,
      notes: d.notes,
      tool_access: toolAccess,
      // Lets the server refuse the change if another admin changed this record since it was loaded.
      expected_updated_at: d.updatedAt,
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res: any) => {
          this.isSaving.set(false);
          this.closeConfirm();
          if (res?.status === false || !res?.data) {
            this.revertSwitch();
            this.showToast(res?.message || 'Failed to change MCP access', 'error');
            return;
          }
          // Keep whatever the operator has typed into the token form.
          this.adopt(res.data, false);
          this.showToast(requested ? SWITCH_MESSAGES.on : SWITCH_MESSAGES.off, 'success', LONG_TOAST_MS);
        },
        error: (err: any) => {
          this.isSaving.set(false);
          this.closeConfirm();
          this.revertSwitch();
          this.showToast(err?.message || 'Failed to change MCP access', 'error');
        }
      });
  }

  // ── Scopes ─────────────────────────────────────────────────────────────────
  isSelected(tool: McpTool): boolean {
    return this.selected().has(tool.name);
  }

  /**
   * A tool can be picked while a token is being created or its scopes are being edited, and never when PayFlow has
   * switched it off globally. Otherwise the scopes are only shown.
   */
  isSelectable(tool: McpTool): boolean {
    return this.formEditable() && (this.tokenFormVisible() || this.editingScopes()) && tool.status === 'ACTIVE';
  }

  toggleScope(tool: McpTool, checked: boolean): void {
    if (!this.isSelectable(tool)) return;
    this.selected.update((current) => {
      const next = new Set(current);
      if (checked) next.add(tool.name);
      else next.delete(tool.name);
      return next;
    });
  }

  // ── Edit the scopes of the active token ────────────────────────────────────
  /** Opens the picker, pre-filled with what the token covers now. */
  startEditScopes(): void {
    if (!this.canEdit() || !this.enabled() || this.keyState() !== 'ACTIVE' || this.keyBusy() || this.isSaving()) return;
    this.selected.set(new Set(this.savedScopeNames()));
    this.editingScopes.set(true);
  }

  cancelEditScopes(): void {
    if (this.keyBusy()) return;
    this.editingScopes.set(false);
    this.selected.set(new Set());
  }

  /** The Save button of the picker. */
  saveScopes(): void {
    const d = this.data();
    if (!d || this.keyBusy() || !this.canEdit() || !this.editingScopes()) return;

    const blocker = this.scopesBlocker();
    if (blocker) {
      this.showToast(blocker, 'warning');
      return;
    }

    // Only scopes that are being ADDED and can change state need an explicit yes (rule 10). Removing one, or keeping
    // one the token already had, does not.
    const saved = new Set(this.savedScopeNames());
    const risky = riskyScopes(d.tools, [...this.selected()].filter((name) => !saved.has(name)));
    if (risky.length) {
      this.openConfirm({
        title: 'Give this token access to tools that can change state?',
        message: `Agents using this token for ${d.mid} will be able to: ${this.describe(risky)}`,
        confirmText: 'Save scopes',
        cancelText: 'Go back',
        type: 'warning',
        showIcon: true,
      }, () => this.sendScopes());
      return;
    }
    this.sendScopes();
  }

  private sendScopes(): void {
    const d = this.data();
    if (!d || this.keyBusy()) return;

    this.keyBusy.set(true);
    // expected_key_id is the token this screen is showing, expected_updated_at the access list it loaded: the server
    // refuses if either has changed since.
    this.apiService
      .put<McpAccessData>(`${environment.apiUrl}/merchant/mcp-access/byid/${this.merchantId}/key/scopes`, {
        scopes: [...this.selected()],
        expected_key_id: d.key_id,
        expected_updated_at: d.updatedAt,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res: any) => {
          this.keyBusy.set(false);
          this.closeConfirm();
          if (res?.status === false || !res?.data) {
            // Stay in the picker, with the selection, so the operator can retry or cancel.
            this.showToast(res?.message || 'The scopes could not be saved', 'error');
            return;
          }
          this.adopt(res.data, false);
          this.editingScopes.set(false);
          this.selected.set(new Set());
          this.showToast(SCOPES_SAVED, 'success', LONG_TOAST_MS);
        },
        error: (err: any) => {
          this.keyBusy.set(false);
          this.closeConfirm();
          this.showToast(err?.message || 'The scopes could not be saved', 'error');
        }
      });
  }

  // ── Generate the token ─────────────────────────────────────────────────────

  /** The form's button: Generate token. */
  submitToken(): void {
    const d = this.data();
    if (!d || this.keyBusy() || !this.canEdit()) return;

    const blocker = this.formBlocker();
    if (blocker) {
      this.showToast(blocker, 'warning');
      return;
    }

    // Giving a token a scope that can change state needs an explicit yes (rule 10).
    const risky = riskyScopes(d.tools, this.selected());
    if (risky.length) {
      this.openConfirm({
        title: 'Give this token access to tools that can change state?',
        message: `Agents using this token for ${d.mid} will be able to: ${this.describe(risky)}`,
        confirmText: 'Generate token',
        cancelText: 'Go back',
        type: 'warning',
        showIcon: true,
      }, () => this.sendToken());
      return;
    }
    this.sendToken();
  }

  private sendToken(): void {
    const d = this.data();
    if (!d) return;

    this.keyBusy.set(true);
    // expected_key_id is the token this screen is showing: the server refuses if someone else has changed it since.
    this.apiService
      .post<McpKeyResult>(`${environment.apiUrl}/merchant/mcp-access/byid/${this.merchantId}/key`, {
        name: this.name().trim(),
        scopes: [...this.selected()],
        expected_key_id: d.key_id,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(this.tokenObserver('generate'));
  }

  // ── Regenerate / revoke ────────────────────────────────────────────────────
  askRegenerate(): void {
    if (!this.canEdit() || this.regenerateBlocker()) return;
    this.openConfirm({
      title: 'Regenerate this token?',
      message: 'The current token stops working immediately. The merchant\'s live chatbot is refused on its next request until you give it the new token. Its name and scopes stay the same.',
      confirmText: 'Regenerate token',
      cancelText: 'Keep current token',
      type: 'warning',
      showIcon: true,
    }, () => this.sendRegenerate());
  }

  askRevoke(): void {
    if (!this.canEdit()) return;
    this.openConfirm({
      title: 'Revoke this token?',
      message: 'The token stops working immediately. The merchant\'s live chatbot is refused on its next request. To get access again you generate a new token and choose its scopes.',
      confirmText: 'Revoke token',
      cancelText: 'Keep token',
      type: 'warning',
      showIcon: true,
    }, () => this.sendRevoke());
  }

  private sendRegenerate(): void {
    const d = this.data();
    if (!d || this.keyBusy()) return;
    this.keyBusy.set(true);
    this.apiService
      .post<McpKeyResult>(`${environment.apiUrl}/merchant/mcp-access/byid/${this.merchantId}/key`, { expected_key_id: d.key_id })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(this.tokenObserver('rotate'));
  }

  private sendRevoke(): void {
    const d = this.data();
    if (!d || this.keyBusy()) return;
    this.keyBusy.set(true);
    this.apiService
      .post<McpKeyResult>(`${environment.apiUrl}/merchant/mcp-access/byid/${this.merchantId}/key/revoke`, { expected_key_id: d.key_id })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(this.tokenObserver('revoke'));
  }

  private tokenObserver(kind: TokenAction) {
    return {
      next: (res: any) => {
        this.keyBusy.set(false);
        this.closeConfirm();
        if (res?.status === false || !res?.data) {
          this.showToast(res?.message || 'The token action failed', 'error');
          return;
        }
        this.applyTokenResult(res.data, kind);
      },
      error: (err: any) => {
        this.keyBusy.set(false);
        this.closeConfirm();
        this.showToast(err?.message || 'The token action failed', 'error');
      }
    };
  }

  /** Adopts the new state. The token is split off first and never enters `data`. */
  private applyTokenResult(result: McpKeyResult, kind: TokenAction): void {
    const { token, ...state } = result;
    this.adopt(state, true);

    // A new token is shown straight away, so it can be copied. It stays until it is hidden.
    if (token) {
      this.setCopied(false);
      this.revealedToken.set(token);
    }
    this.showToast(TOKEN_MESSAGES[kind], 'success', LONG_TOAST_MS);
  }

  // ── Show, hide and copy the token ──────────────────────────────────────────
  /** The Show / Hide button. Showing asks the server for the token; hiding drops it from the page. */
  toggleToken(): void {
    if (this.tokenVisible()) {
      this.hideToken();
      return;
    }
    this.requestToken((token) => {
      if (!token) return;
      this.setCopied(false);
      this.revealedToken.set(token);
    });
  }

  hideToken(): void {
    this.revealedToken.set(null);
    this.setCopied(false);
  }

  /** The Copy button. Works while the token is hidden too: it fetches the token, copies it, and keeps it hidden. */
  async copyToken(): Promise<void> {
    const shown = this.revealedToken();
    const token = shown ?? await new Promise<string | null>((resolve) => this.requestToken(resolve));
    if (!token) return;
    try {
      await this.writeClipboard(token);
      this.setCopied(true);
    } catch {
      // Clipboard access can be blocked (insecure origin, permissions). Put the token on screen to select by hand.
      if (!shown) this.revealedToken.set(token);
      this.showToast('Could not copy automatically. Select the token and copy it manually.', 'warning');
    }
  }

  /** The browser clipboard. Separate so it can be replaced where there is no page to copy from. */
  protected writeClipboard(text: string): Promise<void> {
    return navigator.clipboard.writeText(text);
  }

  /**
   * Asks the server to show the active token again (audited there). Calls `done` with the token, or with null when
   * it cannot be shown, after telling the operator why if the server was asked.
   */
  private requestToken(done: (token: string | null) => void): void {
    const d = this.data();
    if (!d || this.keyBusy() || this.revealBlocker() || this.keyState() !== 'ACTIVE') {
      done(null);
      return;
    }
    this.keyBusy.set(true);
    this.apiService
      .post<{ key_id: string; token: string }>(`${environment.apiUrl}/merchant/mcp-access/byid/${this.merchantId}/key/reveal`, { expected_key_id: d.key_id })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res: any) => {
          this.keyBusy.set(false);
          if (res?.status === false || !res?.data?.token) {
            this.showToast(res?.message || 'The token could not be shown', 'error');
            done(null);
            return;
          }
          done(res.data.token);
        },
        error: (err: any) => {
          this.keyBusy.set(false);
          this.showToast(err?.message || 'The token could not be shown', 'error');
          done(null);
        }
      });
  }

  private setCopied(copied: boolean): void {
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
    this.copiedTimer = null;
    this.keyCopied.set(copied);
    if (copied) this.copiedTimer = setTimeout(() => this.keyCopied.set(false), COPIED_LABEL_MS);
  }

  // ── Confirmation dialog plumbing ───────────────────────────────────────────
  private openConfirm(config: ConfirmationConfig, action: () => void, onCancel: (() => void) | null = null): void {
    this.confirmConfig.set(config);
    this.confirmCancel.set(onCancel);
    this.confirmAction.set(action);
  }

  private closeConfirm(): void {
    this.confirmAction.set(null);
    this.confirmCancel.set(null);
  }

  /** The dialog was dismissed without agreeing: undo anything already shown on screen. */
  onConfirmVisibleChange(visible: boolean): void {
    if (visible) return;
    const undo = this.confirmCancel();
    this.closeConfirm();
    undo?.();
  }

  onConfirmed(): void {
    const action = this.confirmAction();
    // Agreed: from here the request decides what the screen shows, so closing the dialog must not undo it.
    this.confirmCancel.set(null);
    action?.();
  }

  // ── Small helpers ──────────────────────────────────────────────────────────
  private describe(tools: McpTool[]): string {
    return tools.map((tool) => `${tool.title || tool.name} (${tool.risk}): ${this.truncate(tool.description)}`).join(' • ');
  }

  private truncate(text: string): string {
    const clean = (text || '').replace(/\s+/g, ' ').trim();
    return clean.length > CONFIRM_DESCRIPTION_LENGTH ? `${clean.slice(0, CONFIRM_DESCRIPTION_LENGTH - 1)}…` : clean;
  }

  onToastClosed(): void {
    this.toast.set(null);
  }

  private showToast(message: string, type: ToastType, duration: number = DEFAULT_TOAST_MS): void {
    this.toast.set({ message, type, duration });
  }
}
