import { OverlayContainer } from '@angular/cdk/overlay';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { type Mock, expect, vi } from 'vitest';
import { PfSelectComponent, PfSelectOption } from './select.component';

const OPTIONS: PfSelectOption[] = [
  { id: 1, itemName: 'Active' },
  { id: 2, itemName: 'Blocked' },
  { id: 3, itemName: 'Closed' },
];

describe('PfSelectComponent', () => {
  let fixture: ComponentFixture<PfSelectComponent>;
  let select: PfSelectComponent;
  let emitted: unknown[];
  let form: Mock<(value: unknown) => void>;

  const trigger = (): HTMLElement => select.triggerRef().nativeElement;
  const overlay = (): HTMLElement => TestBed.inject(OverlayContainer).getContainerElement();
  const rows = () => [...overlay().querySelectorAll<HTMLElement>('[role=option]')];
  const names = () => rows().map(row => row.textContent!.trim());
  const search = () => overlay().querySelector<HTMLInputElement>('input')!;
  const active = () => overlay().querySelector('.active')?.textContent?.trim();
  const set = (inputs: Record<string, unknown>) => {
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  };
  const CODES: Record<string, number> = { ArrowUp: 38, ArrowDown: 40, Home: 36, End: 35, Enter: 13, Escape: 27, Tab: 9, ' ': 32 };
  const press = (key: string, target: HTMLElement = trigger()) => {
    const event = new KeyboardEvent('keydown', { key, keyCode: CODES[key], bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    fixture.detectChanges();
    return event;
  };
  const find = (text: string) => {
    search().value = text;
    search().dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(PfSelectComponent);
    document.body.appendChild(fixture.nativeElement);
    select = fixture.componentInstance;
    emitted = [];
    form = vi.fn<(value: unknown) => void>();
    select.selectionChange.subscribe(value => emitted.push(value));
    select.registerOnChange(form);
    set({ options: OPTIONS, placeholder: 'Pick one' });
  });

  afterEach(() => fixture.destroy());

  it('emits {id, itemName}, closes and shows the name', () => {
    trigger().click();
    fixture.detectChanges();
    rows()[1].click();
    fixture.detectChanges();
    expect(emitted).toEqual([{ id: 2, itemName: 'Blocked' }]);
    expect(form).toHaveBeenCalledExactlyOnceWith({ id: 2, itemName: 'Blocked' });
    expect(select.dropdownOpen).toBe(false);
    expect(trigger().textContent!.trim()).toBe('Blocked');
  });

  it('accepts bare ids, objects and one-item arrays, whatever the type of the id', () => {
    const shown = (value: unknown) => {
      select.writeValue(value);
      fixture.detectChanges();
      return trigger().textContent!.trim();
    };
    expect(shown(3)).toBe('Closed');
    expect(shown('3')).toBe('Closed');
    expect(shown({ id: 1 })).toBe('Active');
    expect(shown([{ id: 2, itemName: 'Blocked' }])).toBe('Blocked');
    expect(shown(null)).toBe('Pick one');
    expect(shown('')).toBe('Pick one');
    expect(shown(9)).toBe('Pick one');
    expect(form).not.toHaveBeenCalled();
  });

  it('shows false and 0 when an option has that id', () => {
    set({ options: [{ id: true, itemName: 'Yes' }, { id: false, itemName: 'No' }], selected: false });
    expect(trigger().textContent!.trim()).toBe('No');
    set({ options: [{ id: 0, itemName: 'None' }], selected: { id: 0, itemName: '' } });
    expect(trigger().textContent!.trim()).toBe('None');
  });

  it('names a value that was written before the options loaded', () => {
    set({ options: [] });
    select.writeValue(2);
    fixture.detectChanges();
    expect(trigger().textContent!.trim()).toBe('Pick one');
    set({ options: OPTIONS });
    expect(trigger().textContent!.trim()).toBe('Blocked');
  });

  it('lets the page clear it through a reference', () => {
    select.writeValue(2);
    fixture.detectChanges();
    select.selected = null;
    fixture.detectChanges();
    expect(trigger().textContent!.trim()).toBe('Pick one');
  });

  it('opens and picks with the keyboard alone', () => {
    trigger().focus();
    press('ArrowDown');
    expect(select.dropdownOpen).toBe(true);
    expect(active()).toBe('Active');
    press('ArrowDown');
    expect(trigger().getAttribute('aria-activedescendant')).toBe(rows()[1].id);
    press('End');
    expect(active()).toBe('Closed');
    press('ArrowDown');
    expect(active()).toBe('Active');
    press('Enter');
    expect(emitted).toEqual([{ id: 1, itemName: 'Active' }]);
  });

  it('starts on the picked option', () => {
    select.writeValue(3);
    press('Enter');
    expect(active()).toBe('Closed');
  });

  it('keeps Escape to itself and returns focus', () => {
    set({ showSearch: true });
    const page = vi.fn();
    document.addEventListener('keydown', page);
    select.openDropdown();
    fixture.detectChanges();
    expect(document.activeElement).toBe(search());
    press('Escape', search());
    document.removeEventListener('keydown', page);
    expect(page).not.toHaveBeenCalled();
    expect(select.dropdownOpen).toBe(false);
    expect(document.activeElement).toBe(trigger());
  });

  it('is touched when left by Tab or a press outside', () => {
    const touched = vi.fn();
    select.registerOnTouched(touched);
    press('Enter');
    expect(press('Tab').defaultPrevented).toBe(false);
    expect(select.dropdownOpen).toBe(false);
    expect(touched).toHaveBeenCalledTimes(1);
    press('Enter');
    document.body.click();
    expect(select.dropdownOpen).toBe(false);
    expect(touched).toHaveBeenCalledTimes(2);
  });

  it('does not let clicks in the list reach the document', () => {
    const page = vi.fn();
    document.addEventListener('click', page);
    select.openDropdown();
    fixture.detectChanges();
    rows()[0].click();
    document.removeEventListener('click', page);
    expect(page).not.toHaveBeenCalled();
  });

  it('searches, picks the first match on Enter, and starts afresh next time', () => {
    set({ showSearch: true });
    select.openDropdown();
    fixture.detectChanges();
    find('LO');
    expect(names()).toEqual(['Blocked', 'Closed']);
    find('zzz');
    expect(rows()).toEqual([]);
    expect(overlay().textContent).toContain('No matches for "zzz"');
    press('Enter', search());
    expect(emitted).toEqual([]);
    find('clo');
    expect(press(' ', search()).defaultPrevented).toBe(false);
    press('Enter', search());
    expect(emitted).toEqual([{ id: 3, itemName: 'Closed' }]);
    select.openDropdown();
    fixture.detectChanges();
    expect(names().length).toBe(3);
  });

  it('does not open while disabled', () => {
    select.setDisabledState(true);
    fixture.detectChanges();
    trigger().click();
    expect(select.dropdownOpen).toBe(false);
    expect(trigger().tabIndex).toBe(-1);
  });

  describe('with several', () => {
    beforeEach(() => set({ multiple: true }));

    it('stays open, adds and removes, and emits a new array each time', () => {
      select.openDropdown();
      fixture.detectChanges();
      rows()[0].click();
      rows()[2].click();
      rows()[0].click();
      fixture.detectChanges();
      expect(select.dropdownOpen).toBe(true);
      expect(emitted).toEqual([
        [{ id: 1, itemName: 'Active' }],
        [{ id: 1, itemName: 'Active' }, { id: 3, itemName: 'Closed' }],
        [{ id: 3, itemName: 'Closed' }],
      ]);
      expect(rows().map(row => row.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true']);
    });

    it('changes an array bound to [selected] in place, as pages rely on', () => {
      const picked = [{ id: 1, itemName: 'Active' }];
      set({ selected: picked });
      select.selectOption(OPTIONS[1]);
      expect(picked.length).toBe(2);
      expect(emitted[0]).not.toBe(picked);
    });

    it('selects all that the search shows and keeps the rest', () => {
      set({ enableCheckAll: true, showSearch: true });
      select.writeValue([1]);
      select.openDropdown();
      fixture.detectChanges();
      expect(names()[0]).toBe('Select all');
      find('zzz');
      expect(rows()).toEqual([]);
      find('lo');
      rows()[0].click();
      fixture.detectChanges();
      expect((emitted.at(-1) as PfSelectOption[]).map(item => item.id)).toEqual([1, 2, 3]);
      expect(names()[0]).toBe('Deselect all');
      rows()[0].click();
      expect((emitted.at(-1) as PfSelectOption[]).map(item => item.id)).toEqual([1]);
    });

    it('shows chips up to the limit, and removes one without opening', () => {
      set({ maxVisibleChips: 2 });
      select.writeValue([1, 2, 3]);
      fixture.detectChanges();
      expect([...trigger().querySelectorAll('.chip')].map(chip => chip.textContent!.trim())).toEqual(['Active', 'Blocked', '+1']);
      trigger().querySelector('button')!.click();
      expect((emitted.at(-1) as PfSelectOption[]).map(item => item.id)).toEqual([2, 3]);
      expect(select.dropdownOpen).toBe(false);
      press('Backspace');
      expect((emitted.at(-1) as PfSelectOption[]).map(item => item.id)).toEqual([2]);
    });

    it('says so when everything is picked', () => {
      set({ selectAllText: true, maxVisibleChips: 1 });
      select.writeValue([1, 2, 3]);
      fixture.detectChanges();
      expect(trigger().textContent!.trim()).toBe('All selected');
    });

    it('blocks further options at limitSelection, but not the picked ones', () => {
      set({ limitSelection: 1 });
      select.writeValue([1]);
      select.openDropdown();
      fixture.detectChanges();
      rows()[1].click();
      expect(emitted).toEqual([]);
      rows()[0].click();
      expect(emitted).toEqual([[]]);
    });
  });

  it('lists priority options first, then groups by name', () => {
    set({
      enableGrouping: true,
      showPriorityItemsFirst: true,
      prioritySectionLabel: 'Common',
      options: [
        { id: 1, itemName: 'Wallet', group: 'Wallets' },
        { id: 2, itemName: 'Visa', group: 'Cards' },
        { id: 3, itemName: 'AED', priority: true },
      ],
    });
    select.openDropdown();
    fixture.detectChanges();
    expect(names()).toEqual(['AED', 'Visa', 'Wallet']);
    expect([...overlay().querySelectorAll('.section-name')].map(name => name.textContent)).toEqual(['Common', 'Cards', 'Wallets']);
  });
});
