import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';

import { TerminalRefundBlockComponent } from './terminal-refund-block.component';
import { ApiService } from '../../../../../../shared/services/api.service';

describe('TerminalRefundBlockComponent', () => {
  let component: TerminalRefundBlockComponent;
  let fixture: ComponentFixture<TerminalRefundBlockComponent>;
  let api: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
  let saved: { status: boolean; message: string }[];
  let cancelled: number;

  const SAVE_URL = '/merchant/terminals/refund-block/m1';
  const listUrl = (blocked: boolean, page = 1) => `/merchant/terminals/refund-block/byid/m1?blocked=${blocked}&page=${page}&pagesize=100`;
  const terminal = (id: string, name: string, blocked: boolean) => ({
    _id: id, name, api_key: `key-${id}`, status: 'A', refund_blocked: blocked,
    refund_blocked_at: blocked ? '2026-11-20T10:00:00.000Z' : null
  });
  const page = (terminals: ReturnType<typeof terminal>[], currentPage = 1, totalPages = 1) => of({
    status: true,
    data: { terminals, blocked_count: 0, total_count: terminals.length },
    pagination: { currentPage, limit: 100, totalPages, totalItems: terminals.length }
  });
  const ok = () => of({ status: true, data: {} });
  const buttons = (): HTMLButtonElement[] => Array.from(fixture.nativeElement.querySelectorAll('pf-button button'));
  const button = (label: string) => buttons().find(b => (b.textContent || '').trim() === label);

  const create = async (mode: 'add' | 'view', editAccess = true) => {
    await TestBed.configureTestingModule({
      imports: [TerminalRefundBlockComponent],
      providers: [provideRouter([]), { provide: ApiService, useValue: api }]
    }).compileComponents();
    fixture = TestBed.createComponent(TerminalRefundBlockComponent);
    component = fixture.componentInstance;
    component.merchantId = 'm1';
    component.mode = mode;
    component.editAccess = editAccess;
    saved = []; cancelled = 0;
    component.onSave.subscribe(e => saved.push(e));
    component.onCancel.subscribe(() => cancelled++);
    fixture.detectChanges();
  };

  beforeEach(() => {
    api = { get: vi.fn(), post: vi.fn().mockReturnValue(ok()) };
  });

  describe('Add Rules', () => {
    beforeEach(async () => {
      api.get.mockReturnValue(page([terminal('t2', 'App', false), terminal('t3', 'POS', false)]));
      await create('add');
    });

    it('offers only the terminals that are not blocked yet', () => {
      expect(api.get).toHaveBeenCalledWith(listUrl(false));
      expect(component.terminalOptions()).toEqual([
        { id: 't2', itemName: 'App (key-t2)' },
        { id: 't3', itemName: 'POS (key-t3)' }
      ]);
    });

    it('selecting terminals saves nothing; Add is disabled until something is selected', () => {
      expect(button('Add')!.disabled).toBe(true);

      component.onTerminalSelectionChange([{ id: 't2', itemName: 'App (key-t2)' }]);
      fixture.detectChanges();

      expect(button('Add')!.disabled).toBe(false);
      expect(api.post).not.toHaveBeenCalled();
    });

    it('Add blocks every selected terminal with a strict boolean, reports success and closes', () => {
      component.onTerminalSelectionChange([{ id: 't2', itemName: 'App (key-t2)' }, { id: 't3', itemName: 'POS (key-t3)' }]);

      component.add();

      expect(api.post).toHaveBeenCalledTimes(2);
      expect(api.post).toHaveBeenCalledWith(SAVE_URL, { terminal_id: 't2', blocked: true });
      expect(api.post).toHaveBeenCalledWith(SAVE_URL, { terminal_id: 't3', blocked: true });
      expect(saved).toEqual([{ status: true, message: 'Rule added successfully' }]);
      expect(cancelled).toBe(1);
      expect(component.isSaving()).toBe(false);
    });

    it('when one terminal fails, the modal stays open with only that terminal selected', () => {
      component.onTerminalSelectionChange([{ id: 't2', itemName: 'App (key-t2)' }, { id: 't3', itemName: 'POS (key-t3)' }]);
      api.post.mockImplementation((_url: string, body: { terminal_id: string }) =>
        body.terminal_id === 't3' ? throwError(() => ({ error: { message: 'Terminal not found' } })) : ok());

      component.add();

      expect(cancelled).toBe(0);
      expect(saved).toEqual([{ status: false, message: 'Could not add POS (key-t3): Terminal not found' }]);
      expect(component.selectedTerminals()).toEqual([{ id: 't3', itemName: 'POS (key-t3)' }]);
    });

    it('treats a status: false answer as a failure', () => {
      component.onTerminalSelectionChange([{ id: 't2', itemName: 'App (key-t2)' }]);
      api.post.mockReturnValue(of({ status: false, message: 'blocked must be true or false' }));

      component.add();

      expect(cancelled).toBe(0);
      expect(saved[0].status).toBe(false);
    });

    it('Add does nothing when nothing is selected', () => {
      component.add();
      expect(api.post).not.toHaveBeenCalled();
      expect(saved).toEqual([]);
    });

    it('Cancel closes without saving', () => {
      component.onTerminalSelectionChange([{ id: 't2', itemName: 'App (key-t2)' }]);
      component.close();
      expect(cancelled).toBe(1);
      expect(api.post).not.toHaveBeenCalled();
    });
  });

  it('Add Rules loads every page when the merchant has more than 100 terminals', async () => {
    api.get.mockImplementation((url: string) => url === listUrl(false, 1)
      ? page([terminal('t1', 'A', false)], 1, 2)
      : page([terminal('t2', 'B', false)], 2, 2));
    await create('add');

    expect(api.get).toHaveBeenCalledWith(listUrl(false, 1));
    expect(api.get).toHaveBeenCalledWith(listUrl(false, 2));
    expect(component.terminalOptions().map(o => o.id)).toEqual(['t1', 't2']);
  });

  describe('View Rules', () => {
    beforeEach(async () => {
      api.get.mockReturnValue(page([terminal('t1', 'Web', true), terminal('t4', 'Kiosk', true)]));
      await create('view');
    });

    it('lists only the blocked terminals', () => {
      expect(api.get).toHaveBeenCalledWith(listUrl(true));
      expect(component.rules().map(r => r['name'])).toEqual(['Web', 'Kiosk']);
      expect(component.rules()[0]).toEqual(expect.objectContaining({
        id: 't1', api_key: 'key-t1', status_label: 'Approved', refund_blocked_at: '2026-11-20T10:00:00.000Z'
      }));
    });

    it('Remove asks for confirmation first and saves nothing until confirmed', () => {
      component.onTableAction({ option: { label: 'Remove' }, row: component.rules()[0] });

      expect(component.showDeleteConfirm).toBe(true);
      expect(api.post).not.toHaveBeenCalled();

      component.onCancelDelete();
      expect(component.showDeleteConfirm).toBe(false);
      expect(api.post).not.toHaveBeenCalled();
    });

    it('confirming Remove unblocks that terminal, reports it and reloads the list', () => {
      component.onTableAction({ option: { label: 'Remove' }, row: component.rules()[0] });
      api.get.mockReturnValue(page([terminal('t4', 'Kiosk', true)]));

      component.onConfirmDelete();

      expect(api.post).toHaveBeenCalledTimes(1);
      expect(api.post).toHaveBeenCalledWith(SAVE_URL, { terminal_id: 't1', blocked: false });
      expect(saved).toEqual([{ status: true, message: 'Rule deleted successfully' }]);
      expect(component.rules().map(r => r['name'])).toEqual(['Kiosk']);
      expect(cancelled).toBe(0); // the list stays open, like the other View Rules screens
    });

    it('reports the error and keeps the rule when Remove fails', () => {
      component.onTableAction({ option: { label: 'Remove' }, row: component.rules()[0] });
      api.post.mockReturnValue(throwError(() => ({ error: { message: 'You do not have permission to edit merchants' } })));

      component.onConfirmDelete();

      expect(saved).toEqual([{ status: false, message: 'You do not have permission to edit merchants' }]);
      expect(component.rules().length).toBe(2);
    });
  });

  it('View Rules without edit access has no Remove action', async () => {
    api.get.mockReturnValue(page([terminal('t1', 'Web', true)]));
    await create('view', false);

    component.onTableAction({ option: { label: 'Remove' }, row: component.rules()[0] });

    expect(component.showDeleteConfirm).toBe(false);
    expect(fixture.nativeElement.querySelector('pf-table tbody button')).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });
});
