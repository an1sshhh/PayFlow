import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';

import {
  EditSmartRoutingRuleComponent,
  RULE_NAME_CHARACTERS_ERROR,
  RULE_NAME_EDGE_SPACE_ERROR,
  RULE_NAME_LENGTH_ERROR,
  RULE_NAME_MULTIPLE_SPACES_ERROR,
  RULE_NAME_NO_LETTERS_ERROR,
  RULE_NAME_REQUIRED_ERROR,
  isRuleStatusActive
} from './edit-smart-routing-rule.component';
import { Rule, RuleSet } from '../../../../../../../shared/models/rule.model';
import { VmsSelectComponent } from '../../../../../../../shared/components/forms-components/vms-select/vms-select.component';

describe('EditSmartRoutingRuleComponent', () => {
  let component: EditSmartRoutingRuleComponent;
  let fixture: ComponentFixture<EditSmartRoutingRuleComponent>;
  let saved: unknown[];

  const tid = (value: string): Rule => ({ field: 'tid', operator: '=', value });
  const bin = (from: string, to: string): Rule => ({ field: 'bin', operator: 'in', value: { from, to } });
  const savedPayloads = () => saved as { rules: { name: string; status: unknown }[] }[];

  function fillRule(name: string, rules: (Rule | RuleSet)[], acquirer = 'a1'): void {
    component.rule.name = name;
    component.rule.acquirer = acquirer;
    component.onRulesUpdated({ condition: 'and', rules });
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditSmartRoutingRuleComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()]
    })
    .compileComponents();

    fixture = TestBed.createComponent(EditSmartRoutingRuleComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('optionLabel', 'Add');
    fixture.componentRef.setInput('originalResponse', {
      rules: [{ name: 'Existing', status: true, acquirer: 'a1', query: { condition: 'and', rules: [tid('TID01'), bin('424242', '424245')] } }]
    });
    fixture.detectChanges();

    saved = [];
    component.onSave.subscribe(payload => saved.push(payload));
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // VP-3491
  it('blocks save when no rule condition is added', () => {
    fillRule('New rule', []);
    component.saveRule();
    expect(component.conditionsError).toBe('Please add at least one rule condition before saving.');
    expect(saved.length).toBe(0);
  });

  it('blocks save when a row has no condition selected', () => {
    fillRule('New rule', [tid('TID02'), { field: 'selectRule', operator: '=', value: '' }]);
    component.saveRule();
    expect(component.conditionsError).toBe('Please correct the highlighted rule conditions.');
    expect(saved.length).toBe(0);
  });

  it('blocks save when the Rule Name is empty', () => {
    fillRule('  ', [tid('TID02')]);
    component.saveRule();
    expect(component.nameError).toBe('Rule Name is required');
    expect(saved.length).toBe(0);
  });

  it('blocks save when no gateway is selected', () => {
    fillRule('New rule', [tid('TID02')], '');
    component.saveRule();
    expect(component.gatewayError).toBe('Gateway is required');
    expect(saved.length).toBe(0);
  });

  it('shows every problem at once, next to its field', () => {
    fillRule('', [], '');
    component.saveRule();
    expect(component.nameError).toBe('Rule Name is required');
    expect(component.gatewayError).toBe('Gateway is required');
    expect(component.conditionsError).toBe('Please add at least one rule condition before saving.');
  });

  // VP-3494
  it('blocks save when the same condition is added twice', () => {
    fillRule('New rule', [bin('424242', '424245'), bin('424242', '424245')]);
    component.saveRule();
    expect(component.conditionsError).toBe('Please correct the highlighted rule conditions.');
    expect(saved.length).toBe(0);
  });

  it('blocks save when another rule has the same conditions, in any order', () => {
    fillRule('New rule', [bin('424242', '424245'), tid('TID01')]);
    component.saveRule();
    expect(component.conditionsError).toContain('A rule with the same conditions already exists ("Existing")');
    expect(saved.length).toBe(0);
  });

  it('blocks save when another rule has the same name (case-insensitive)', () => {
    fillRule('existing', [tid('TID02')]);
    component.saveRule();
    expect(component.nameError).toContain('A rule named "Existing" already exists');
    expect(saved.length).toBe(0);
  });

  // VP-3495
  it('blocks save when the Terminal ID has special characters', () => {
    fillRule('New rule', [tid('$#$#$#')]);
    component.saveRule();
    expect(component.conditionsError).toBe('Please correct the highlighted rule conditions.');
    expect(saved.length).toBe(0);
  });

  // VP-3497
  it('blocks save when the same BIN range is both not in and in under AND', () => {
    fillRule('New rule', [
      { field: 'bin', operator: 'not in', value: { from: '424242', to: '424242' } },
      tid('TID02'),
      { field: 'bin', operator: 'in', value: { from: '424242', to: '424242' } }
    ]);
    component.saveRule();
    expect(component.conditionsError).toBe('Please correct the highlighted rule conditions.');
    expect(saved.length).toBe(0);
  });

  // VP-3500
  it('blocks save when a BIN is all zeros', () => {
    fillRule('New rule', [bin('000000', '000000')]);
    component.saveRule();
    expect(component.conditionsError).toContain('Please correct the highlighted BIN values');
    expect(saved.length).toBe(0);
  });

  // VP-3494 reopen: a different BIN is not a duplicate of an existing rule.
  it('saves a rule whose BIN differs from an existing rule by one digit', () => {
    fixture.componentRef.setInput('originalResponse', {
      rules: [{ name: 'Rule 1', status: true, acquirer: 'a1', query: { condition: 'and', rules: [bin('424242', '424242')] } }]
    });
    fillRule('Rule 2', [bin('424243', '424243')]);
    component.saveRule();
    expect(component.conditionsError).toBe('');
    expect(component.nameError).toBe('');
    expect(saved.length).toBe(1);
  });

  it('still blocks a rule with exactly the same BIN as an existing rule', () => {
    fixture.componentRef.setInput('originalResponse', {
      rules: [{ name: 'Rule 1', status: true, acquirer: 'a1', query: { condition: 'and', rules: [bin('424242', '424242')] } }]
    });
    fillRule('Rule 2', [bin('424242', '424242')]);
    component.saveRule();
    expect(component.conditionsError).toContain('A rule with the same conditions already exists ("Rule 1")');
    expect(saved.length).toBe(0);
  });

  // VP-3494 relaxed: a not in outside the in range excludes nothing, so it is
  // redundant rather than wrong and must no longer block saving.
  it('saves a rule with a not in BIN range outside the in range (in 411111 and not in 424242)', () => {
    fillRule('New rule', [bin('411111', '411111'), { field: 'bin', operator: 'not in', value: { from: '424242', to: '424242' } }]);
    component.saveRule();
    expect(component.conditionsError).toBe('');
    expect(saved.length).toBe(1);
  });

  it('saves a valid rule with an alphanumeric Terminal ID', () => {
    fillRule('New rule', [tid('TID02abc'), bin('41111100', '41119999')]);
    component.saveRule();
    expect([component.nameError, component.gatewayError, component.conditionsError]).toEqual(['', '', '']);
    expect(saved.length).toBe(1);
  });

  // The first gateway picked on a fresh Add form used to show the first
  // gateway in the list instead of the one clicked.
  it('shows and saves the gateway picked first on a new rule', async () => {
    fixture.componentRef.setInput('acquirerList', [
      { id: 'a1', itemName: 'eazypay seamles' },
      { id: 'a2', itemName: 'Paymentrush' },
      { id: 'a3', itemName: 'Razor Pay Nonseamless' }
    ]);
    fixture.detectChanges();
    await fixture.whenStable();

    const gatewaySelect = fixture.debugElement
      .queryAll(By.directive(VmsSelectComponent))
      .map(el => el.componentInstance as VmsSelectComponent)
      .find(select => select.placeholder() === 'Select Acquirer/Gateway')!;
    const shownGateway = () => gatewaySelect.triggerRef().nativeElement.textContent.trim();
    expect(shownGateway()).toBe('Select Acquirer/Gateway');

    gatewaySelect.selectOption({ id: 'a3', itemName: 'Razor Pay Nonseamless' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.rule.acquirer).toBe('a3');
    expect(shownGateway()).toBe('Razor Pay Nonseamless');
  });

  // VP-3494 reopen (Eswari): the same BIN as an existing rule, with OR.
  it('blocks a new rule with the same BIN as an existing rule when OR is chosen', () => {
    fixture.componentRef.setInput('originalResponse', {
      rules: [{ name: 'Rule 1', status: true, acquirer: 'a1', query: { condition: 'and', rules: [bin('424242', '424242')] } }]
    });
    component.rule.name = 'Rule 2';
    component.rule.acquirer = 'a1';
    component.onRulesUpdated({ condition: 'or', rules: [bin('424242', '424242')] });
    component.saveRule();
    expect(component.conditionsError).toContain('A rule with the same conditions already exists ("Rule 1")');
    expect(saved.length).toBe(0);
  });

  it('blocks a new rule whose BIN range overlaps an existing rule with the same conditions', () => {
    fillRule('New rule', [bin('424243', '424243'), tid('TID01')]);
    component.saveRule();
    expect(component.conditionsError).toBe(
      'These conditions overlap with rule "Existing", so both rules would apply to the same transactions. Please change the conditions.'
    );
    expect(saved.length).toBe(0);
  });

  it('blocks a new rule that repeats one OR-alternative of an existing rule', () => {
    fixture.componentRef.setInput('originalResponse', {
      rules: [{ name: 'Either BIN', status: true, acquirer: 'a1', query: { condition: 'or', rules: [bin('424242', '424242'), bin('411111', '411111')] } }]
    });
    fillRule('New rule', [bin('411111', '411111')]);
    component.saveRule();
    expect(component.conditionsError).toContain('overlap with rule "Either BIN"');
    expect(saved.length).toBe(0);
  });

  it('blocks the same BIN twice in an OR group of the new rule', () => {
    component.rule.name = 'New rule';
    component.rule.acquirer = 'a1';
    component.onRulesUpdated({ condition: 'or', rules: [bin('424242', '424242'), bin('424242', '424242')] });
    component.saveRule();
    expect(component.conditionsError).toBe('Please correct the highlighted rule conditions.');
    expect(saved.length).toBe(0);
  });

  // Screenshot "or condition": not in 41111111 AND (OR: in 41111111) can never match.
  it('blocks not in a BIN and, in a nested OR, in the same BIN', () => {
    component.rule.name = 'or condition';
    component.rule.acquirer = 'a1';
    component.onRulesUpdated({
      condition: 'and',
      rules: [
        { field: 'bin', operator: 'not in', value: { from: '41111111', to: '41111111' } },
        { condition: 'or', rules: [bin('41111111', '41111111')] }
      ]
    });
    component.saveRule();
    expect(component.conditionsError).toBe('Please correct the highlighted rule conditions.');
    expect(saved.length).toBe(0);
  });

  it('blocks two different Terminal IDs joined by AND, highlighting the row like a BIN conflict', () => {
    fillRule('Two terminals', [tid('TID02'), tid('TID03')]);
    component.saveRule();
    expect(component.conditionsError).toBe('Please correct the highlighted rule conditions.');
    expect(saved.length).toBe(0);
  });

  it('blocks the same Terminal ID as both = and != under AND', () => {
    fillRule('Contradiction', [tid('TID02'), { field: 'tid', operator: '!=', value: 'TID02' }]);
    component.saveRule();
    expect(component.conditionsError).toBe('Please correct the highlighted rule conditions.');
    expect(saved.length).toBe(0);
  });

  it('blocks a rule that can never match, saying so under the conditions', () => {
    fillRule('Impossible amount', [
      { field: 'amount', operator: '>', value: 100 },
      { field: 'amount', operator: '<', value: 50 }
    ]);
    component.saveRule();
    expect(component.conditionsError).toBe('These conditions can never match a transaction. Please change them.');
    expect(saved.length).toBe(0);
  });

  it('blocks a rule that matches every transaction, saying so under the conditions', () => {
    component.rule.name = 'Everything';
    component.rule.acquirer = 'a1';
    component.onRulesUpdated({ condition: 'or', rules: [bin('411111', '411111'), { field: 'bin', operator: 'not in', value: { from: '411111', to: '411111' } }] });
    component.saveRule();
    expect(component.conditionsError).toBe('These conditions match every transaction, so they do not select anything. Please change them.');
    expect(saved.length).toBe(0);
  });

  it('blocks a rule written differently from an existing one but matching the same transactions', () => {
    // Existing: TID01 and BIN 424242-424245. New: (BIN 424242-424243 or BIN 424244-424245) and TID01.
    fillRule('Split range', [
      { condition: 'or', rules: [bin('424242', '424243'), bin('424244', '424245')] },
      tid('TID01')
    ]);
    component.saveRule();
    expect(component.conditionsError).toContain('A rule with the same conditions already exists ("Existing")');
    expect(saved.length).toBe(0);
  });

  it('saves the same BIN for a different terminal', () => {
    fillRule('Other terminal', [bin('424242', '424245'), tid('TID02')]);
    component.saveRule();
    expect(component.conditionsError).toBe('');
    expect(saved.length).toBe(1);
  });

  // VP-3525: Rule Name format.
  describe('Rule Name', () => {
    const nameErrorOnSave = (name: string): string => {
      fillRule(name, [tid('TID09')]);
      component.saveRule();
      return component.nameError;
    };

    it('accepts letters, numbers, single spaces, hyphens and underscores', () => {
      expect(nameErrorOnSave('High value_INR-2 rule')).toBe('');
      expect(saved.length).toBe(1);
    });

    it('rejects special characters (ticket: &(&((*&(*&(*&*((*(*(*(**&)', () => {
      expect(nameErrorOnSave('&(&((*&(*&(*&*((*(*(*(**&')).toBe(RULE_NAME_CHARACTERS_ERROR);
      for (const name of ['test@rule', 'rule#1', 'cost$', '50%', 'a.b']) {
        expect(nameErrorOnSave(name)).toBe(RULE_NAME_CHARACTERS_ERROR);
      }
      expect(saved.length).toBe(0);
    });

    it('rejects leading and trailing spaces', () => {
      expect(nameErrorOnSave('  Test Rule')).toBe(RULE_NAME_EDGE_SPACE_ERROR);
      expect(nameErrorOnSave('Test Rule ')).toBe(RULE_NAME_EDGE_SPACE_ERROR);
      expect(saved.length).toBe(0);
    });

    it('rejects more than one space between words (ticket: "or      condition")', () => {
      expect(nameErrorOnSave('or                         condition')).toBe(RULE_NAME_MULTIPLE_SPACES_ERROR);
      expect(nameErrorOnSave('Test  Rule')).toBe(RULE_NAME_MULTIPLE_SPACES_ERROR);
      expect(saved.length).toBe(0);
    });

    it('rejects a name longer than 50 characters and limits the input to 50', () => {
      expect(nameErrorOnSave('a'.repeat(51))).toBe(RULE_NAME_LENGTH_ERROR);
      expect(nameErrorOnSave('a'.repeat(50))).toBe('');
      const input: HTMLInputElement = fixture.nativeElement.querySelector('.rule-basic-info input');
      fixture.detectChanges();
      expect(input.getAttribute('maxlength')).toBe('50');
    });

    it('rejects an existing name written with different case or spacing', () => {
      fixture.componentRef.setInput('originalResponse', {
        rules: [{ name: 'Test Rule', status: true, acquirer: 'a1', query: { condition: 'and', rules: [tid('TID01')] } }]
      });
      expect(nameErrorOnSave('test rule')).toContain('A rule named "Test Rule" already exists');
      expect(saved.length).toBe(0);
    });

    it('needs at least one letter or number', () => {
      expect(nameErrorOnSave('___')).toBe(RULE_NAME_NO_LETTERS_ERROR);
      expect(nameErrorOnSave('- -')).toBe(RULE_NAME_NO_LETTERS_ERROR);
      expect(saved.length).toBe(0);
    });

    it('is required', () => {
      expect(nameErrorOnSave('   ')).toBe(RULE_NAME_REQUIRED_ERROR);
    });

    it('shows the message while typing, but not for the space before the next word', () => {
      component.rule.name = 'Test@';
      component.onNameChange();
      expect(component.nameError).toBe(RULE_NAME_CHARACTERS_ERROR);

      component.rule.name = 'Test ';
      component.onNameChange();
      expect(component.nameError).toBe('');
      component.onNameBlur();
      expect(component.nameError).toBe(RULE_NAME_EDGE_SPACE_ERROR);
    });

    it('explains a character the input refuses', () => {
      component.onNameCharacterBlocked();
      expect(component.nameError).toBe(RULE_NAME_CHARACTERS_ERROR);
    });
  });

  // VP-3515: status is always saved as a boolean.
  describe('Status', () => {
    function editSavedRule(status: unknown): void {
      fixture.componentRef.setInput('optionLabel', 'Edit');
      const savedRule = { name: 'INR', status, acquirer: 'a1', query: { condition: 'and', rules: [tid('TID05')] } };
      fixture.componentRef.setInput('originalResponse', { rules: [savedRule] });
      component.loadRuleData({ id: 'm1', name: 'INR', status: isRuleStatusActive(status) ? 'Active' : 'Suspended', index: 0, rules: savedRule });
    }

    it('reads every saved spelling of the status', () => {
      for (const status of [true, 'true', 'Active', { id: true, itemName: 'Active' }, { id: 'true', itemName: 'Active' }]) {
        expect(isRuleStatusActive(status)).toBe(true);
      }
      for (const status of [false, 'false', 'Suspended', { id: false, itemName: 'Suspended' }, undefined]) {
        expect(isRuleStatusActive(status)).toBe(false);
      }
    });

    it('saves an unchanged legacy "true" rule as true and "false" as false', () => {
      editSavedRule('true');
      component.saveRule();
      expect(savedPayloads()[0].rules[0].status).toBe(true);

      editSavedRule('false');
      component.saveRule();
      expect(savedPayloads()[1].rules[0].status).toBe(false);
    });

    it('saves a reactivated rule as true', () => {
      editSavedRule('false');
      expect(component.rule.status).toBe(false);
      component.rule.status = { id: true, itemName: 'Active' };
      component.saveRule();
      expect(savedPayloads()[0].rules[0].status).toBe(true);
    });

    it('saves a new rule as true by default and false when suspended', () => {
      fillRule('New rule', [tid('TID09')]);
      component.saveRule();
      expect(savedPayloads()[0].rules[1].status).toBe(true);

      fillRule('Suspended rule', [tid('TID10')]);
      component.rule.status = { id: false, itemName: 'Suspended' };
      component.saveRule();
      expect(savedPayloads()[1].rules[1].status).toBe(false);
    });
  });

  // VP-3510: Terminal ID is matched whole.
  it('offers only = and != for Terminal ID', () => {
    expect(component.config.fields.find(f => f.value === 'tid')!.operators).toEqual(['=', '!=']);
  });

  it('blocks saving a rule that still uses "like" for Terminal ID', () => {
    fillRule('Legacy like', [{ field: 'tid', operator: 'like', value: 'TID07' }]);
    component.saveRule();
    expect(component.conditionsError).toBe('Please correct the highlighted rule conditions.');
    expect(saved.length).toBe(0);
  });
});
