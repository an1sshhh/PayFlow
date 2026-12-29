import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PfFilterPillsComponent, PfPillChoice } from './filter-pills.component';

const ACTIVE = { id: 'true', itemName: 'Active' };

describe('PfFilterPillsComponent', () => {
  let fixture: ComponentFixture<PfFilterPillsComponent>;
  let applied: { key: string; value: PfPillChoice }[];
  let cleared: number;

  const button = (name: string): HTMLButtonElement =>
    [...document.querySelectorAll('button')].filter(b => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim().startsWith(name)).at(-1)!;
  const press = async (name: string): Promise<void> => {
    button(name).click();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(PfFilterPillsComponent);
    fixture.componentRef.setInput('filters', [
      { key: 'status', label: 'Status', options: [ACTIVE, { id: 'false', itemName: 'Inactive' }] },
      { key: 'code', label: 'Code' },
    ]);
    fixture.componentRef.setInput('values', { status: '', code: '' });
    applied = [];
    cleared = 0;
    fixture.componentInstance.applied.subscribe(event => applied.push(event));
    fixture.componentInstance.cleared.subscribe(() => cleared++);
    fixture.detectChanges();
  });

  it('emits typed text only on Apply', async () => {
    await press('Code');
    const field = document.querySelector<HTMLInputElement>('[role=dialog] input')!;
    field.value = 'AB';
    field.dispatchEvent(new Event('input'));
    expect(applied).toEqual([]);
    await press('Apply');
    expect(applied).toEqual([{ key: 'code', value: 'AB' }]);
  });

  it('emits the picked option', async () => {
    await press('Status');
    document.querySelector<HTMLInputElement>('[role=dialog] input[type=radio]')!.click();
    fixture.detectChanges();
    await press('Apply');
    expect(applied).toEqual([{ key: 'status', value: ACTIVE }]);
  });

  it('names what is set, by option or by bare id, and clears it', async () => {
    fixture.componentRef.setInput('values', { status: 'false', code: 'AB' });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Inactive');
    await press('Clear Code');
    expect(applied).toEqual([{ key: 'code', value: '' }]);
    await press('Clear filters');
    expect(cleared).toBe(1);
  });
});
