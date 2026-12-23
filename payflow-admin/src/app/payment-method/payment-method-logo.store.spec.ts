import { Observable, Subject, throwError } from 'rxjs';

import { LogoUrlApi, PaymentMethodLogoStore } from './payment-method-logo.store';

describe('PaymentMethodLogoStore', () => {
  let requests: Map<string, Subject<Blob>>;
  let created: string[];
  let revoked: string[];
  let urlApi: LogoUrlApi;
  let store: PaymentMethodLogoStore;

  beforeEach(() => {
    requests = new Map();
    created = [];
    revoked = [];
    let counter = 0;
    urlApi = {
      createObjectURL: () => {
        const url = `blob:logo-${++counter}`;
        created.push(url);
        return url;
      },
      revokeObjectURL: (url) => revoked.push(url),
    };
    store = new PaymentMethodLogoStore((id): Observable<Blob> => {
      const subject = new Subject<Blob>();
      requests.set(id, subject);
      return subject;
    }, urlApi);
  });

  function answer(id: string): void {
    requests.get(id)?.next(new Blob(['x'], { type: 'image/png' }));
    requests.get(id)?.complete();
  }

  it('fetches the logos of rows that have one and exposes object URLs', () => {
    store.sync([
      { id: 'pm_1', hasLogo: true, updatedAt: 'a' },
      { id: 'pm_2', hasLogo: false, updatedAt: 'a' },
    ]);
    expect([...requests.keys()]).toEqual(['pm_1']);
    answer('pm_1');
    expect(store.url('pm_1')).toBe('blob:logo-1');
    expect(store.urls()['pm_2']).toBeUndefined();
  });

  it('does not refetch an unchanged row and refetches a changed one', () => {
    store.sync([{ id: 'pm_1', hasLogo: true, updatedAt: 'a' }]);
    answer('pm_1');
    requests.clear();
    store.sync([{ id: 'pm_1', hasLogo: true, updatedAt: 'a' }]);
    expect(requests.size).toBe(0);
    store.sync([{ id: 'pm_1', hasLogo: true, updatedAt: 'b' }]);
    expect(revoked).toEqual(['blob:logo-1']);
    answer('pm_1');
    expect(store.url('pm_1')).toBe('blob:logo-2');
  });

  it('revokes the URLs of rows no longer shown, and everything on destroy', () => {
    store.sync([
      { id: 'pm_1', hasLogo: true, updatedAt: 'a' },
      { id: 'pm_2', hasLogo: true, updatedAt: 'a' },
    ]);
    answer('pm_1');
    answer('pm_2');
    store.sync([{ id: 'pm_2', hasLogo: true, updatedAt: 'a' }]);
    expect(revoked).toEqual(['blob:logo-1']);
    store.destroy();
    expect(revoked).toEqual(['blob:logo-1', 'blob:logo-2']);
    expect(store.urls()).toEqual({});
    store.sync([{ id: 'pm_3', hasLogo: true, updatedAt: 'a' }]);
    expect(requests.has('pm_3')).toBe(false);
  });

  it('ignores an answer that arrives after the row went away', () => {
    store.sync([{ id: 'pm_1', hasLogo: true, updatedAt: 'a' }]);
    const pending = requests.get('pm_1');
    store.sync([]);
    pending?.next(new Blob(['x']));
    expect(created).toEqual([]);
    expect(store.url('pm_1')).toBe('');
  });

  it('leaves a row without a logo when the fetch fails', () => {
    const failing = new PaymentMethodLogoStore(() => throwError(() => new Error('404')), urlApi);
    failing.sync([{ id: 'pm_1', hasLogo: true, updatedAt: 'a' }]);
    expect(failing.url('pm_1')).toBe('');
  });
});
