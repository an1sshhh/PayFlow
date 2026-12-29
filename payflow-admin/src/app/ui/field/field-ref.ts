import { HostAttributeToken, InjectionToken, Signal, computed, inject } from '@angular/core';

/** What a pf-field-group tells the controls placed inside it. */
export interface PfFieldGroupContext {
  readonly labelId: Signal<string | null>;
  readonly errorId: Signal<string | null>;
  readonly required: Signal<boolean>;
}

export const PF_FIELD_GROUP = new InjectionToken<PfFieldGroupContext>('PF_FIELD_GROUP');

/** Width a field takes when the page sets none. On phones such a field fills its row. */
export const PF_FIELD_WIDTH = '350px';

let nextId = 0;

/**
 * Ids and accessible-name wiring shared by every form control. Create it in a field
 * initialiser: it reads the enclosing field group and the host's own aria-label.
 */
export class PfFieldRef {
  readonly id: string;
  readonly labelId: string;
  readonly errorId: string;

  private readonly group = inject(PF_FIELD_GROUP, { optional: true });
  private readonly hostLabel = inject(new HostAttributeToken('aria-label'), { optional: true });
  private readonly hostDescription = inject(new HostAttributeToken('aria-describedby'), { optional: true });

  constructor(
    kind: string,
    private readonly label: Signal<string>,
    private readonly error: Signal<string> = computed(() => ''),
  ) {
    this.id = `pf-${kind}-${++nextId}`;
    this.labelId = `${this.id}-label`;
    this.errorId = `${this.id}-error`;
  }

  readonly inGroup = !!this.group;
  readonly invalid = computed(() => !!this.error() || !!this.group?.errorId());
  /** A group's own error replaces the control's, so the same message is not shown twice. */
  readonly shownError = computed(() => (this.group?.errorId() ? '' : this.error()));
  readonly describedBy = computed(
    () =>
      [this.shownError() ? this.errorId : this.group?.errorId(), this.hostDescription].filter(Boolean).join(' ') || null,
  );
  /** The label element that names this control: its own, or the group's. */
  readonly labelledBy = computed(() => (this.label() ? this.labelId : this.hostLabel ? null : (this.group?.labelId() ?? null)));
  /** The group's label only, for controls whose own label is tied with `for`. */
  readonly groupLabelledBy = computed(() => (this.label() ? null : this.labelledBy()));
  readonly ariaLabel = computed(() => (this.label() ? null : this.hostLabel));
  readonly requiredByGroup = computed(() => !!this.group?.required());
}
