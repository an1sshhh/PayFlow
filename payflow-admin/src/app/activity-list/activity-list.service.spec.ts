import { ActivityLog } from '../shared/models';
import {
  ACTIVITY_ACTIONS,
  ACTIVITY_TYPES,
  CATEGORY_ACTIONS,
  PLANNED_ACTIVITY_TYPES,
  EMPTY_ACTIVITY_FILTERS,
  NO_CHANGES_ROW,
  actionLabel,
  actionsForFilters,
  activityCategory,
  activityStatus,
  actorName,
  actorRole,
  buildActivityQuery,
  buildChangeRows,
  flattenJson,
  merchantLabel,
} from './activity-list.service';

function entry(overrides: Partial<ActivityLog> = {}): ActivityLog {
  return {
    id: 'act_1',
    merchantId: null,
    actor: { type: 'user', id: 'usr_1', email: 'op***@example.test', role: 'super_admin' },
    action: 'user.updated',
    resourceType: 'User',
    resourceId: 'usr_2',
    description: 'User "Asha" updated',
    changes: null,
    metadata: {},
    requestId: 'req_1',
    ip: '127.0.0.1',
    userAgent: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('ACTIVITY_ACTIONS', () => {
  it('offers only actions the API filter accepts (src/types/activityActions.js)', () => {
    expect(ACTIVITY_ACTIONS).not.toContain('gateway.simulator_updated');
    expect(ACTIVITY_ACTIONS).toContain('gateway.transactions_synced');
    expect(ACTIVITY_ACTIONS).toContain('merchant.gateway_credentials_updated');
    expect(ACTIVITY_ACTIONS).toContain('merchant.acquirers_updated');
    expect(new Set(ACTIVITY_ACTIONS).size).toBe(ACTIVITY_ACTIONS.length);
  });
});

describe('actionLabel', () => {
  it('turns API action codes into readable labels', () => {
    expect(actionLabel('api_key.created')).toBe('API key created');
    expect(actionLabel('routing_rule.updated')).toBe('Routing rule updated');
    expect(actionLabel('webhook_endpoint.secret_rotated')).toBe('Webhook endpoint secret rotated');
    expect(actionLabel('auth.login')).toBe('Signed in');
    expect(actionLabel('auth.login_failed')).toBe('Sign-in failed');
    expect(actionLabel('merchant.settings_updated')).toBe('Merchant settings updated');
    expect(actionLabel('merchant.acquirers_updated')).toBe('Merchant acquirers updated');
  });

  it('says acquirer where the API says gateway', () => {
    expect(actionLabel('gateway.circuit_reset')).toBe('Acquirer circuit reset');
    expect(actionLabel('merchant.gateway_credentials_removed')).toBe(
      'Merchant acquirer credentials removed',
    );
  });
});

describe('activity categories (Activity Type filter)', () => {
  it('maps PayFlow actions onto the Activity Types', () => {
    expect(activityCategory('user.created')).toBe('Create');
    expect(activityCategory('routing_rule.created')).toBe('Create');
    expect(activityCategory('merchant.updated')).toBe('Update');
    expect(activityCategory('merchant.settings_updated')).toBe('Update');
    expect(activityCategory('merchant.status_changed')).toBe('Update');
    expect(activityCategory('merchant.gateway_credentials_status_changed')).toBe('Update');
    expect(activityCategory('merchant.acquirers_updated')).toBe('Update');
    expect(activityCategory('webhook_endpoint.deleted')).toBe('Delete');
    expect(activityCategory('user.disabled')).toBe('Delete');
    expect(activityCategory('merchant.gateway_credentials_removed')).toBe('Delete');
    expect(activityCategory('auth.password_changed')).toBe('Password Reset');
    expect(activityCategory('auth.login')).toBe('Login');
    expect(activityCategory('auth.logout')).toBe('Logout');
    expect(activityCategory('auth.login_failed')).toBe('Failed Login');
    expect(activityCategory('payment.captured')).toBe('Other');
  });

  it('builds a non-empty action csv for every Activity Type, all accepted by the API', () => {
    for (const category of ACTIVITY_TYPES) {
      if (PLANNED_ACTIVITY_TYPES.includes(category)) {
        expect(CATEGORY_ACTIONS[category]).toEqual([]);
        continue;
      }
      expect(CATEGORY_ACTIONS[category].length).toBeGreaterThan(0);
      for (const action of CATEGORY_ACTIONS[category]) {
        expect(ACTIVITY_ACTIONS).toContain(action);
        expect(activityCategory(action)).toBe(category);
      }
    }
    expect(CATEGORY_ACTIONS['Failed Login']).toEqual(['auth.login_failed']);
  });

  it('derives Success / Failure from the action', () => {
    expect(activityStatus('auth.login_failed')).toBe('Failure');
    expect(activityStatus('user.created')).toBe('Success');
  });

  it('combines Status and Activity Type into one action filter', () => {
    expect(actionsForFilters(null, null)).toBeUndefined();
    expect(actionsForFilters('Failure', null)).toEqual(['auth.login_failed']);
    const success = actionsForFilters('Success', null) ?? [];
    expect(success).not.toContain('auth.login_failed');
    expect(success.length).toBe(ACTIVITY_ACTIONS.length - 1);
    expect(actionsForFilters('Success', 'Create')).toEqual([...CATEGORY_ACTIONS.Create]);
    expect(actionsForFilters('Failure', 'Create')).toEqual([]);
  });
});

describe('buildActivityQuery', () => {
  const now = new Date('2026-03-10T12:00:00.000Z');

  it('sends only the filters that are set', () => {
    expect(buildActivityQuery(EMPTY_ACTIVITY_FILTERS, 1, 10, '-createdAt', now)).toEqual({
      page: 1,
      limit: 10,
      sort: '-createdAt',
    });
  });

  it('maps every filter onto the API query', () => {
    const query = buildActivityQuery(
      {
        ...EMPTY_ACTIVITY_FILTERS,
        from: '2026-03-01',
        to: '2026-03-02',
        category: 'Login',
        merchantId: 'mer_1',
        resourceType: 'User',
        resourceId: 'usr_2',
        actorId: 'usr_1',
        q: '  disabled ',
      },
      2,
      25,
      'createdAt',
      now,
    );
    expect(query).toEqual({
      page: 2,
      limit: 25,
      sort: 'createdAt',
      from: expect.any(String),
      to: expect.any(String),
      action: ['auth.login'],
      merchantId: 'mer_1',
      resourceType: 'User',
      resourceId: 'usr_2',
      actorId: 'usr_1',
      q: 'disabled',
    });
    expect(new Date(query!.from!).getTime()).toBeLessThan(new Date(query!.to!).getTime());
  });

  it('returns null when Status and Activity Type cannot both match', () => {
    expect(
      buildActivityQuery(
        { ...EMPTY_ACTIVITY_FILTERS, status: 'Failure', category: 'Delete' },
        1,
        10,
        '-createdAt',
        now,
      ),
    ).toBeNull();
  });
});

describe('field-level changes', () => {
  it('flattens nested objects to dotted paths', () => {
    const flat = flattenJson({
      name: 'A',
      routing: { maxAttempts: 3, limits: { maxAmount: 30 } },
      tags: ['x'],
    });
    expect([...flat.entries()]).toEqual([
      ['name', 'A'],
      ['routing.maxAttempts', 3],
      ['routing.limits.maxAmount', 30],
      ['tags', ['x']],
    ]);
  });

  it('lists before / after per field and flags the changed ones', () => {
    const rows = buildChangeRows(
      entry({
        changes: {
          before: { name: 'Asha', status: 'ACTIVE' },
          after: { name: 'Asha', status: 'DISABLED' },
        },
      }),
    );
    expect(rows).toEqual([
      { field: 'name', previous: 'Asha', updated: 'Asha', changed: false },
      { field: 'status', previous: 'ACTIVE', updated: 'DISABLED', changed: true },
    ]);
  });

  it('shows "-" for the missing side of a create or delete', () => {
    const rows = buildChangeRows(
      entry({ changes: { before: null, after: { email: 'a@b.test' } } }),
    );
    expect(rows).toEqual([{ field: 'email', previous: '-', updated: 'a@b.test', changed: true }]);
  });

  it('falls back to metadata.changedFields, then to the "no changes" row', () => {
    expect(buildChangeRows(entry({ metadata: { changedFields: ['keySecret'] } }))).toEqual([
      { field: 'keySecret', previous: '-', updated: '-', changed: true },
    ]);
    expect(buildChangeRows(entry())).toEqual([NO_CHANGES_ROW]);
  });
});

describe('row display', () => {
  it('names the actor, its role and the merchant', () => {
    expect(actorName(entry())).toBe('op***@example.test');
    expect(
      actorName(
        entry({ actor: { type: 'system', id: 'payment.poll_status', email: null, role: null } }),
      ),
    ).toBe('System');
    expect(actorRole(entry())).toBe('Super Admin');
    expect(
      actorRole(entry({ actor: { type: 'api_key', id: 'key_1', email: null, role: null } })),
    ).toBe('NA');
    expect(merchantLabel(null, [])).toBe('Platform');
  });
});
