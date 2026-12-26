import { Component, OnInit, inject, Input, OnDestroy, input, output } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

import { FormsModule } from '@angular/forms';
import { VmsCardComponent } from '../../../../../../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsButtonComponent } from '../../../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsFieldGroupComponent } from '../../../../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';
import { VmsSelectComponent } from '../../../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { RuleSetComponent, compareRuleConditions, validateRuleConditions } from './components/ruleset-routing-rule.component';
import { RuleSet, QueryBuilderConfig } from '../../../../../../../shared/models/rule.model';
import { ApiService } from "../../../../../../../shared/services/api.service";
import { Subject, Subscription, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../../../../../../../shared/services/simpleaccess.service';
import { VmsInputComponent } from '../../../../../../../shared/components/forms-components/vms-input/vms-input.component';

interface QueryRule {
  field: string;
  operator: string;
  value: string | number | boolean;
  condition?: string;
  rules?: any[];
}

interface Acquirer {
  id: string;
  itemName: string;
}

/** A rule as stored on the merchant, as far as the duplicate checks need it. */
interface SavedRule {
  name?: string;
  query?: RuleSet;
}

export const RULE_NAME_MAX_LENGTH = 50;
export const RULE_NAME_REQUIRED_ERROR = 'Rule Name is required';
export const RULE_NAME_EDGE_SPACE_ERROR = 'Rule Name cannot start or end with a space';
export const RULE_NAME_MULTIPLE_SPACES_ERROR = 'Rule Name can have only a single space between words';
export const RULE_NAME_CHARACTERS_ERROR = 'Rule Name can contain only letters, numbers, spaces, hyphens (-) and underscores (_)';
export const RULE_NAME_NO_LETTERS_ERROR = 'Rule Name must contain at least one letter or number';
export const RULE_NAME_LENGTH_ERROR = `Rule Name cannot be longer than ${RULE_NAME_MAX_LENGTH} characters`;

/**
 * Whether a saved rule's `status` means Active. Over time it has been saved as
 * a boolean, as the strings 'true' / 'false' and as a { id, itemName }
 * dropdown value; only these spellings of "on" count, so the string 'false'
 * is Suspended.
 */
export function isRuleStatusActive(status: unknown): boolean {
  if (status && typeof status === 'object' && 'id' in status) {
    return isRuleStatusActive((status as { id: unknown }).id);
  }
  return status === true || status === 'true' || status === 'Active';
}

/** A Rule Name as compared for duplicates: case, outer and repeated spaces ignored. */
function comparableRuleName(name: unknown): string {
  return String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

interface SmartRule {
  name: string;
  status: any;
  query: {
    condition: 'and' | 'or';
    rules: any[]; // Using any[] to accommodate complex nested rules
  };
  acquirer: string;
  createdon: Date;
}

@Component({
  selector: 'app-edit-smart-routing-rule',
  imports: [
    FormsModule,
    VmsCardComponent,
    VmsButtonComponent,
    VmsFieldGroupComponent,
    VmsSelectComponent,
    VmsInputComponent,
    RuleSetComponent
],
  templateUrl: './edit-smart-routing-rule.component.html',
  styleUrl: './edit-smart-routing-rule.component.scss'
})
export class EditSmartRoutingRuleComponent implements OnInit, OnDestroy {
  private readonly subscriptions: Subscription[] = [];
  readonly onSave = output<any>(); //NOSONAR
  readonly onCancel = output<void>(); //NOSONAR

  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() ruleId: number | null = null;
  readonly acquirerList = input<{
    id: string;
    itemName: string;
}[]>([]);
  readonly save = output<void>();
  readonly cancelled = output<void>();
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() mrtId: string | null = null;
  readonly optionLabel = input('');
  readonly originalResponse = input<any>(null);
  private readonly ApiService = inject(ApiService);
  private readonly route = inject(ActivatedRoute);
  isEditMode = false;
  pageTitle = '';

  config: QueryBuilderConfig = {
    fields: [
      { name: '--Select Rule--', value: 'selectRule', type: 'string' },
      { name: 'Transaction Amount', value: 'amount', type: 'number' },
      { name: "Day Limit Amount", value: 'total_amount', type: 'number' },
      {
        name: "Payment Method",
        value: 'payment_type',
        type: "category",
        options: [
          { name: "Debit Card", value: "DC" },
          { name: "Credit Card", value: "CC" },
          { name: "UPI", value: "UPI" },
          { name: "Wallet", value: "WL" },
          { name: "Net Banking", value: "NETBANKING" },
        ]
      },
      {
        name: "Mode Of Payment",
        value: 'modeOfPayment',
        type: "category",
        options: []
      },
      { name: "Customer Email", value: 'customer_email', type: "string" },
      { name: "Number Of Orders", value: 'noOfOrders', type: "number" },
      {
        name: "Acquirer Success Ratio",
        value: 'acquirerSuccessRatio',
        type: "number"
      },
      { name: "Time Span", value: 'timeSpan', type: "number" },
      { name: "Success Ratio", value: 'success_ratio', type: "number" },
      {
        name: "Acquirer TDR",
        value: 'acquirerTdr',
        type: "category",
        options: [
          { name: "Lowest", value: "Lowest" },
          { name: "Highest", value: "Highest" },
        ]
      },
      { name: "Failed Transactions", value: 'failedTransactions', type: "number" },
      { name: "Currency Code", value: 'currency_code', type: "string" },
      { name: "Supplier Code", value: 'supplier_code', type: "string" },
      { name: "Additional Info Key", value: 'additional_info_key', type: "string" },
      { name: "Additional Info Value", value: 'additional_info_value', type: "string" },
      {
        name: "Terminal ID (TID)",
        value: 'tid',
        type: "string",
        pattern: /^[A-Za-z0-9]+$/,
        patternMessage: 'Terminal ID must contain only letters and numbers',
        // A TID is matched whole: partial matches (contains / like) would
        // route other terminals whose ID happens to include it.
        operators: ['=', '!='],
        singleValue: true
      },
      { name: "BIN Range", value: 'bin', type: "binrange" }
    ],
    operators: {
      number: ['=', '!=', '<', '<=', '>', '>='],
      string: ['=', '!=', 'contains', 'like'],
      boolean: ['=', '!='],
      category: ['=', '!=', 'in', 'not in'],
      // A BIN rule always matches against a span, so it is only ever
      // "inside the range" or "outside the range".
      binrange: ['in', 'not in']
    }
  };

  query: RuleSet = {
    condition: 'and',
    rules: []
  };

  rule: SmartRule = {
    name: '',
    status: true,
    query: {
      condition: 'and',
      rules: [{ field: '', operator: '', value: '' }]
    },
    acquirer: '',
    createdon: new Date()
  };
  editRuleResId: any = null;
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;
  readonly ruleNameMaxLength = RULE_NAME_MAX_LENGTH;
  // Save-time messages, each shown with the part of the form it is about.
  nameError = '';
  gatewayError = '';
  conditionsError = '';
  // After the first failed save, condition messages are kept current as the
  // user edits instead of waiting for the next save.
  private saveAttempted = false;

  ngOnDestroy(): void {
    this.subscriptions.forEach(subscription => subscription.unsubscribe());
    this.destroy$.next();
    this.destroy$.complete();
  }

  private resetForm(): void {
    this.rule = {
      name: '',
      status: { id: true, itemName: 'Active' },
      query: {
        condition: 'and',
        rules: [{ field: '', operator: '', value: '' }]
      },
      acquirer: '',
      createdon: new Date()
    };

    this.query = {
      condition: 'and',
      rules: []
    };

    this.nameError = '';
    this.gatewayError = '';
    this.conditionsError = '';
    this.saveAttempted = false;
  }


  // The Smart Routing tab creates this component each time its modal opens,
  // passing the table row to edit (or null to add), so every open starts from
  // a fresh state.
  ngOnInit() {

    // Only the standalone smart-routing-rule/edit/:id route carries the rule
    // id in the URL. Inside the modal (optionLabel set) the page's :id is the
    // merchant, so it must not be read as a rule id.
    if (!this.ruleId && !this.optionLabel()) {
      const routeId = this.route.snapshot.paramMap.get('id');
      this.ruleId = routeId ? parseInt(routeId, 10) : null;
    }
    this.isEditMode = !!this.ruleId;
    this.pageTitle = this.isEditMode ? 'Edit Smart Routing Rule' : 'Create Smart Routing Rule';

    if (this.isEditMode && this.ruleId) {
      this.loadRuleData(this.ruleId);
    }
    this.simpleAccessService.getData("Merchant Management", "Merchant List").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
  }

  /**
   * The gateway select emits the picked option as { id, itemName }; keep only
   * the id, which is what is saved. ngModel alone drives what the select
   * shows: it looks the id up in its options, so an empty value shows the
   * placeholder rather than a gateway that would not actually be saved.
   */
  onAcquirerChange(value: Acquirer | string | null): void {
    this.rule.acquirer = this.normalizeAcquirerValue(value);
    this.gatewayError = '';
  }

  loadRuleData(data: any) {

    if (this.optionLabel() === 'Edit') {

      // The saved value, not the table's label, and always as a boolean so
      // it matches the Active / Suspended options.
      const savedStatus = data.rules && 'status' in data.rules ? data.rules.status : data.status;
      this.rule = {
        name: data.name ?? '',
        status: isRuleStatusActive(savedStatus),
        // Edit a copy: the table row's own query must stay untouched if the
        // user cancels.
        query: (data.rules && data.rules.query) ? structuredClone(data.rules.query) : { // NOSONAR
          condition: 'and',
          rules: []
        },
        acquirer: (data.rules && data.rules.acquirer) ? data.rules.acquirer : '', // NOSONAR
        createdon: data.createdon ? new Date(data.createdon) : new Date()
      };
      this.mrtId = data.id ?? null;
      this.query = this.rule.query;
      this.editRuleResId = data.index.toString() ?? null;
    } else {
      this.mrtId = data.id ?? null;
    }
    return true;
  }

  saveRule() {
    this.saveAttempted = true;
    if (!this.validateRule()) return;

    this.saveRuleApi();
  }

  /**
   * Checks the whole rule before it is saved and shows every problem at once,
   * each next to its field. Condition problems are also marked on the
   * offending rows: the inputs allow e.g. a 7-digit BIN, a mixed 6:8 BIN span
   * or special characters in a TID to be typed, so they are only caught here.
   */
  private validateRule(): boolean {
    const otherRules = this.getOtherSavedRules();

    this.nameError = this.getNameError(otherRules);
    this.gatewayError = this.normalizeAcquirerValue(this.rule.acquirer) ? '' : 'Gateway is required';
    this.conditionsError = this.getConditionsError(otherRules);

    return !this.nameError && !this.gatewayError && !this.conditionsError;
  }

  /**
   * `typing` leaves out the trailing-space check, which would otherwise fire
   * between every two words as they are typed; blur and save include it.
   */
  private getNameError(otherRules: SavedRule[], typing = false): string {
    const name = String(this.rule.name ?? '');
    if (!name.trim()) return RULE_NAME_REQUIRED_ERROR;
    if (/^\s/.test(name)) return RULE_NAME_EDGE_SPACE_ERROR;
    if (!/^[A-Za-z0-9 _-]+$/.test(name)) return RULE_NAME_CHARACTERS_ERROR;
    if (!/[A-Za-z0-9]/.test(name)) return RULE_NAME_NO_LETTERS_ERROR;
    if (/ {2,}/.test(name)) return RULE_NAME_MULTIPLE_SPACES_ERROR;
    if (!typing && /\s$/.test(name)) return RULE_NAME_EDGE_SPACE_ERROR;
    if (name.length > RULE_NAME_MAX_LENGTH) return RULE_NAME_LENGTH_ERROR;

    const key = comparableRuleName(name);
    const sameName = otherRules.find(r => comparableRuleName(r?.name) === key);
    return sameName ? `A rule named "${sameName.name}" already exists. Please use a different Rule Name.` : '';
  }

  onNameChange(): void {
    this.nameError = this.getNameError(this.getOtherSavedRules(), true);
  }

  onNameBlur(): void {
    this.nameError = this.getNameError(this.getOtherSavedRules());
  }

  /** The name input refuses some characters (e.g. < > { }) without saying so. */
  onNameCharacterBlocked(): void {
    this.nameError = RULE_NAME_CHARACTERS_ERROR;
  }

  private getConditionsError(otherRules: SavedRule[]): string {
    const conditions = validateRuleConditions(this.query, this.config);

    if (conditions.conditionCount === 0) {
      return 'Please add at least one rule condition before saving.';
    }
    if (conditions.ruleError) {
      return conditions.ruleError;
    }
    if (conditions.binErrors && !conditions.otherErrors) {
      // The row itself says what is wrong (length, mismatch, leading 0, order).
      return 'Please correct the highlighted BIN values.';
    }
    if (conditions.binErrors || conditions.otherErrors) {
      return 'Please correct the highlighted rule conditions.';
    }

    const matches = otherRules
      .filter(r => r?.query)
      .map(r => ({ name: r.name, match: compareRuleConditions(this.query, r.query!, this.config) }));
    const same = matches.find(m => m.match === 'same');
    if (same) {
      return `A rule with the same conditions already exists ("${same.name}"). Please change the conditions.`;
    }
    const overlapping = matches.find(m => m.match === 'overlapping');
    return overlapping
      ? `These conditions overlap with rule "${overlapping.name}", so both rules would apply to the same transactions. Please change the conditions.`
      : '';
  }

  /** The merchant's saved rules, minus the one being edited. */
  private getOtherSavedRules(): SavedRule[] {
    const rules = this.originalResponse()?.rules;
    if (!Array.isArray(rules)) return [];

    const editing = this.optionLabel() === 'Edit';
    return (rules as SavedRule[]).filter((_, index) => !(editing && String(index) === String(this.editRuleResId)));
  }

  onCancelClick() {
    // TODO: The 'emit' function requires a mandatory void argument
    this.onCancel.emit();
  }


  saveRuleApi() {

    this.rule.status = isRuleStatusActive(this.rule.status);
    this.rule.acquirer = this.normalizeAcquirerValue(this.rule.acquirer);

    // Build the new list on a copy, so the page's loaded rules only change
    // once the save succeeds and the list is refetched.
    const savedRules = this.originalResponse()?.rules;
    const rules = Array.isArray(savedRules) ? [...savedRules] : [];
    const updatedRule = {
      name: this.rule.name,
      status: this.rule.status,
      query: this.rule.query,
      acquirer: this.rule.acquirer,
      createdon: new Date()
    };

    if (this.optionLabel() === 'Edit') {
      if (this.editRuleResId !== null && rules.length > this.editRuleResId) {
        rules[this.editRuleResId] = updatedRule;
      }
    } else {
      rules.push(updatedRule);
    }

    const requestPayload = {
      "_id": this.mrtId,
      "value": "routing",
      "rules": rules,
      "change_acquirer": [{ "name": "", "priority": 0 }]
    };

    this.onSave.emit(requestPayload);
    this.resetForm();
  }



  // Helper method to normalize acquirer value
  private normalizeAcquirerValue(acquirer: any): string {
    if (typeof acquirer === 'object' && acquirer !== null && 'id' in acquirer) {
      return acquirer.id;
    }
    return acquirer ?? "";
  }

  onRulesUpdated(newRules: RuleSet) {
    // The per-row messages stay until the value is valid again; the summary
    // under the conditions is stale as soon as anything is edited.
    this.conditionsError = '';
    this.query = { ...newRules };
    if (this.saveAttempted) {
      validateRuleConditions(this.query, this.config, false);
    }

    this.rule.query = {
      condition: newRules.condition as 'and' | 'or', // NOSONAR
      rules: this.processRules(newRules.rules, newRules.condition)
    };
  }

  private processRules(rules: any[], parentCondition: string): any[] {
    const result: any[] = [];

    for (const rule of rules) {
      if ('field' in rule && 'operator' in rule && 'value' in rule) {
        // Copy the rule as is to preserve all properties
        result.push({
          field: rule.field,
          operator: rule.operator,
          value: rule.value
        });
      } else if ('condition' in rule && 'rules' in rule) {
        // Process nested rules
        result.push({
          condition: rule.condition,
          rules: this.processRules(rule.rules, rule.condition)
        });
      }
    }

    if (result.length === 0) {
      result.push({ field: '', operator: '', value: '' });
    }

    return result;
  }

}
