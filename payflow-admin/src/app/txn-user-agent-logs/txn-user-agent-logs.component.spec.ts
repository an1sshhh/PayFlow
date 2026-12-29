import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { ApiService } from '../shared/services/api.service';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { TxnUserAgentLogsComponent } from './txn-user-agent-logs.component';

describe('TxnUserAgentLogsComponent delete dialogs', () => {
  let fixture: ComponentFixture<TxnUserAgentLogsComponent>;
  let page: TxnUserAgentLogsComponent;
  let post: ReturnType<typeof vi.fn>;

  const deletes = (): unknown[][] => post.mock.calls.filter(([url]) => String(url).includes('/delete'));
  const dialogButton = (label: string): HTMLButtonElement =>
    [...document.querySelectorAll<HTMLButtonElement>('[role=alertdialog] button, [role=dialog] button')].find(b => b.textContent?.trim() === label)!;
  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    const items = [{ _id: 'a1', type: 'intent' }, { _id: 'a2', type: 'refund' }];
    post = vi.fn((url: string) =>
      of(url.endsWith('/list') ? { data: { items, pagination: { totalItems: 40 }, asOf: '2026-12-26T00:00:00Z' } } : { status: true }));
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiService, useValue: { get: () => of({ data: {} }), post } },
        { provide: SimpleAccessService, useValue: { getData: () => of({ access: ['Delete'] }) } },
      ],
    });
    fixture = TestBed.createComponent(TxnUserAgentLogsComponent);
    page = fixture.componentInstance;
    await settle();
  });

  afterEach(() => fixture.destroy());

  const dismissals: [string, () => void][] = [
    ['Escape', () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))],
    ['a click outside', () => document.querySelector('[role=alertdialog], [role=dialog]')!.parentElement!.click()],
    ['Cancel', () => dialogButton('Cancel').click()],
  ];

  for (const [name, dismiss] of dismissals) {
    it(`deletes only the ticked log after "delete all" was dismissed with ${name}`, async () => {
      page.confirmDeleteAll();
      await settle();
      dismiss();
      await settle();
      expect(page.showDeleteDialog).toBe(false);
      // The state itself must be gone, whatever the next dialog sets.
      expect((page as unknown as { pendingDeleteAll: boolean }).pendingDeleteAll).toBe(false);

      page.onRowSelected({ row: { id: 'a1' }, selected: true });
      page.confirmDelete();
      await settle();
      dialogButton('Delete').click();
      expect(deletes()).toEqual([['/txn-user-agent-logs/delete', { ids: ['a1'] }]]);
    });
  }
});
