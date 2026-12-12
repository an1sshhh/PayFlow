import { ACTIVITY_ACTIONS, actionLabel } from './activity-list.service';

describe('ACTIVITY_ACTIONS', () => {
  it('offers only actions the API filter accepts (src/types/activityActions.js)', () => {
    // The simulator endpoints are gone, so the API rejects this filter value with 400.
    expect(ACTIVITY_ACTIONS).not.toContain('gateway.simulator_updated');
    expect(ACTIVITY_ACTIONS).toContain('gateway.transactions_synced');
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
  });
});
