import '@angular/compiler';
import { ChangeDetectorRef, Injector, runInInjectionContext } from '@angular/core';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import { EditMerchantComponent } from './edit-merchant.component';
import { ApiService } from '../../../shared/services/api.service';
import { SimpleAccessService } from '../../../shared/services/simpleaccess.service';

/**
 * The shared Save / Cancel footer of Edit Merchant. Every tab saves through it, except two: Terminals saves from its
 * own Add / Edit dialog, and MCP Access acts as you go (the switch, generate, regenerate, revoke) and has nothing to save.
 */
describe('EditMerchantComponent: the Save / Cancel footer', () => {
  const create = () => {
    const injector = Injector.create({
      providers: [
        { provide: ApiService, useValue: {} },
        { provide: Router, useValue: { navigate: () => Promise.resolve(true) } },
        { provide: ChangeDetectorRef, useValue: { detectChanges: () => undefined } },
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: '64b0f0f0f0f0f0f0f0f0f0f0' })) } },
        { provide: SimpleAccessService, useValue: { getData: () => of({ access: ['Edit'] }) } },
      ],
    });
    return runInInjectionContext(injector, () => new EditMerchantComponent());
  };

  const indexOf = (component: EditMerchantComponent, label: string) => component.merchantTabs.findIndex((tab) => tab.label === label);

  it('is hidden on the MCP Access tab', () => {
    const component = create();
    component.activeTabIndex = indexOf(component, 'MCP ACCESS');
    expect(component.showSaveSection).toBe(false);
  });

  it('is hidden on the Terminals tab', () => {
    const component = create();
    component.activeTabIndex = indexOf(component, 'TERMINALS');
    expect(component.showSaveSection).toBe(false);
  });

  it('is shown on every other tab', () => {
    const component = create();
    component.merchantTabs.forEach((tab, index) => {
      if (tab.label === 'MCP ACCESS' || tab.label === 'TERMINALS') return;
      component.activeTabIndex = index;
      expect(component.showSaveSection).toBe(true);
    });
  });

  it('the footer rule is keyed to the right tabs', () => {
    const component = create();
    // The rule uses fixed indexes because the tabs are positional. If the tabs are ever reordered, this fails
    // and says so, instead of the footer silently appearing on these tabs or vanishing from another one.
    expect(indexOf(component, 'TERMINALS')).toBe(12);
    expect(indexOf(component, 'MCP ACCESS')).toBe(13);
  });
});
