import { Component, input } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';

import {
  PfCheckboxComponent,
  PfInputComponent,
  PfMultiSelectComponent,
  PfMultiSelectValue,
  PfSelectComponent,
  PfSwitchComponent,
  PfTextAreaComponent,
} from '../../../shared/components';
import { SelectOption } from '../../../shared/models';
import { ConfigField, ConfigFormGroup, isFieldVisible } from '../../merchant-config.models';

/** Renders configuration fields (one pf- control each) bound to a config form group. */
@Component({
  selector: 'app-config-fields',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfCheckboxComponent,
    PfInputComponent,
    PfMultiSelectComponent,
    PfSelectComponent,
    PfSwitchComponent,
    PfTextAreaComponent,
  ],
  templateUrl: './config-fields.component.html',
  styleUrls: ['./config-fields.component.scss'],
})
export class ConfigFieldsComponent {
  readonly group = input.required<ConfigFormGroup>();
  readonly fields = input.required<readonly ConfigField[]>();

  protected visible(field: ConfigField): boolean {
    return isFieldVisible(field, this.group().getRawValue());
  }

  protected multiOptions(field: ConfigField): SelectOption<PfMultiSelectValue>[] {
    const options: SelectOption<PfMultiSelectValue>[] = [];
    for (const option of field.options ?? []) {
      if (typeof option.value === 'string' || typeof option.value === 'number') {
        options.push({ ...option, value: option.value });
      }
    }
    return options;
  }

  protected inputType(field: ConfigField): 'text' | 'number' | 'password' | 'url' | 'email' {
    switch (field.type) {
      case 'number':
      case 'password':
      case 'url':
      case 'email':
        return field.type;
      default:
        return 'text';
    }
  }

  protected messages(field: ConfigField): Record<string, string> {
    const messages: Record<string, string> = {};
    if (field.patternMessage) {
      messages['pattern'] = field.patternMessage;
    }
    if (field.min !== undefined) {
      messages['min'] = `Must be at least ${field.min}.`;
    }
    if (field.max !== undefined) {
      messages['max'] = `Must be at most ${field.max}.`;
    }
    return messages;
  }
}
