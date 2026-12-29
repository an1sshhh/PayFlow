import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { ApiService } from '../../../shared/services/api.service';
import { EditMerchantComponent } from './edit-merchant.component';
import { MerchantEdits, SectionEdits, changedPaths } from './merchant-edits';
import { AREAS, SectionId, findPlace, placeName } from './places';

/** The one save bar of the merchant page: what it saves, in which order, and what stops it. */
describe('EditMerchantComponent: unsaved changes', () => {
  const setUp = () => {
    const query = new BehaviorSubject(convertToParamMap({}));
    const open = (area: string, tab?: string) => query.next(convertToParamMap({ area, ...(tab ? { tab } : {}) }));
    const router = {
      navigate: (_: unknown[], { queryParams }: { queryParams: { area: string; tab?: string } }) => {
        open(queryParams.area, queryParams.tab);
        return Promise.resolve(true);
      },
    };
    TestBed.configureTestingModule({
      providers: [
        MerchantEdits,
        { provide: ApiService, useValue: { get: () => of({ data: { merchantdata: { name: 'Sample' } } }) } },
        { provide: Router, useValue: router },
        { provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'm1' })), queryParamMap: query } },
      ],
    });
    TestBed.overrideComponent(EditMerchantComponent, { set: { template: '', imports: [], providers: [] } });
    const page = TestBed.createComponent(EditMerchantComponent).componentInstance;
    page.ngOnInit();
    const edits = TestBed.inject(MerchantEdits);

    /** A section with one stored number, like the real ones: it loads at once and saves when told. */
    const section = (id: SectionId, place: string) => {
      const state = signal({ value: 1 });
      const calls: string[] = [];
      const made = new SectionEdits<{ value: number }>({
        id, place, read: () => ({ ...state() }), write: value => state.set(value),
        load: () => { calls.push('load'); made.keep(); state.set({ value: 1 }); made.loaded(); },
        save: () => { calls.push(`save ${state().value}`); },
      }, edits);
      made.loaded();
      edits.add(made as unknown as SectionEdits);
      return { edits: made, calls, change: (value: number) => state.set({ value }), value: () => state().value };
    };
    const check = () => page.ngDoCheck();
    return { page, open, section, check };
  };

  it('keeps a changed section on the page when another place is opened', () => {
    const { page, open, section } = setUp();
    open('fees', 'payment');
    const fees = section('tdr', 'fees/payment');
    fees.change(2);
    open('business', 'details');
    expect([...page.mounted].sort()).toEqual(['basic', 'tdr']);
    fees.edits.discard();
    open('payments', 'methods');
    expect([...page.mounted]).toEqual(['bank']);
  });

  it('names the places with unsaved changes', () => {
    const { page, section, check } = setUp();
    section('tdr', 'fees/payment').change(2);
    check();
    expect(page.changedPlaces.map(placeName)).toEqual(['Fees, Payment fees']);
  });

  it('saves the open place first, and the next one after it has loaded again with its own change', async () => {
    const { page, open, section } = setUp();
    open('business', 'details');
    const fees = section('tdr', 'fees/payment');
    const basic = section('basic', 'business/details');
    fees.change(2);
    basic.change(3);
    page.save();
    expect(basic.calls).toEqual(['save 3']);
    expect(fees.calls).toEqual([]);
    basic.edits.saved();
    await Promise.resolve();
    expect(fees.calls).toEqual(['load', 'save 2']);
    fees.edits.saved();
    expect(page.isSaving).toBe(false);
  });

  it('stops at the first problem and opens the place of the wrong field', () => {
    const { page, open, section } = setUp();
    open('business', 'details');
    const basic = section('basic', 'business/details');
    const fees = section('tdr', 'fees/payment');
    basic.change(3);
    fees.change(2);
    page.save();
    basic.edits.failed('Wrong key', { place: 'developers/keys' });
    expect(page.open.place).toBe('developers/keys');
    expect(page.isSaving).toBe(false);
    expect(fees.calls).toEqual([]);
    expect(basic.value()).toBe(3);
  });

  it('asks before leaving only while something is unsaved', async () => {
    const { page, section } = setUp();
    const basic = section('basic', 'business/details');
    expect(page.canLeave()).toBe(true);
    basic.change(3);
    const first = page.canLeave();
    const second = page.canLeave();
    expect(await first).toBe(false);
    (page as unknown as { leave(yes: boolean): void }).leave(true);
    expect(await second).toBe(true);
  });
});

describe('changedPaths', () => {
  it('sees only real edits', () => {
    expect(changedPaths({ a: 'INR', b: 2, c: undefined }, { a: { id: 'INR', itemName: 'Rupee' }, b: '2', c: false })).toEqual([]);
    expect(changedPaths({ a: { b: 1, c: [1] } }, { a: { b: 1, c: [1, 2] } })).toEqual([['a', 'c']]);
  });
});

describe('places', () => {
  it('opens the overview for an unknown address and the first tab of an area', () => {
    expect(findPlace('nowhere', null).place).toBe('overview');
    expect(findPlace('fees', 'nowhere').place).toBe('fees/payment');
    expect(AREAS.map(area => area.label)).toEqual(['Overview', 'Business', 'Payments', 'Fees', 'Safety', 'Developers']);
  });
});
