import {
  ChoiceMap,
  MAX_TOKEN_NAME_LENGTH,
  McpAccess,
  McpRisk,
  McpTool,
  McpToolStatus,
  allDenyAccess,
  findNewGrants,
  getKeyState,
  getRegenerateBlocker,
  getRevealBlocker,
  getScopesBlocker,
  getTokenFormBlocker,
  groupTools,
  isNewTool,
  maskKey,
  newToolsToAdd,
  resolveEffectiveAccess,
  riskyScopes,
  savedScopes,
  toChoiceMap,
} from './mcp-access.utils';

const tool = (
  name: string,
  overrides: Partial<McpTool> & { risk?: McpRisk; default_access?: McpAccess; status?: McpToolStatus } = {}
): McpTool => ({
  name,
  title: name,
  description: '',
  group: 'payments',
  risk: 'READ',
  mutating: false,
  status: 'ACTIVE',
  default_access: 'ALLOW',
  ...overrides,
});

describe('resolveEffectiveAccess (handoff §5 table)', () => {
  const rows: Array<{
    name: string;
    enabled: boolean;
    status: McpToolStatus;
    defaultAccess: McpAccess;
    choice: 'INHERIT' | McpAccess;
    allowed: boolean;
    label: string;
  }> = [
    { name: 'merchant not enabled', enabled: false, status: 'ACTIVE', defaultAccess: 'ALLOW', choice: 'ALLOW', allowed: false, label: 'Not enrolled' },
    { name: 'tool globally disabled beats an ALLOW override', enabled: true, status: 'DISABLED', defaultAccess: 'ALLOW', choice: 'ALLOW', allowed: false, label: 'Globally disabled' },
    { name: 'default ALLOW, no override', enabled: true, status: 'ACTIVE', defaultAccess: 'ALLOW', choice: 'INHERIT', allowed: true, label: 'Default (allow)' },
    { name: 'default DENY, no override', enabled: true, status: 'ACTIVE', defaultAccess: 'DENY', choice: 'INHERIT', allowed: false, label: 'Default (deny)' },
    { name: 'default DENY, override ALLOW', enabled: true, status: 'ACTIVE', defaultAccess: 'DENY', choice: 'ALLOW', allowed: true, label: 'Override: allow' },
    { name: 'default ALLOW, override DENY', enabled: true, status: 'ACTIVE', defaultAccess: 'ALLOW', choice: 'DENY', allowed: false, label: 'Override: deny' },
  ];

  for (const row of rows) {
    it(row.name, () => {
      const result = resolveEffectiveAccess(row.enabled, tool('t', { status: row.status, default_access: row.defaultAccess }), row.choice);
      expect(result.allowed).toBe(row.allowed);
      expect(result.label).toBe(row.label);
    });
  }
});

describe('toChoiceMap', () => {
  const tools = [tool('a'), tool('b'), tool('c')];

  it('maps stored entries and defaults the rest to INHERIT', () => {
    expect(toChoiceMap(tools, [{ tool: 'b', access: 'DENY' }])).toEqual({ a: 'INHERIT', b: 'DENY', c: 'INHERIT' });
  });

  it('ignores stored entries for tools that are not in the catalogue', () => {
    expect(toChoiceMap(tools, [{ tool: 'gone', access: 'ALLOW' }])).toEqual({ a: 'INHERIT', b: 'INHERIT', c: 'INHERIT' });
  });
});

describe('groupTools', () => {
  it('groups in catalogue order and puts a missing group under "other"', () => {
    const groups = groupTools([
      tool('a', { group: 'payments' }),
      tool('b', { group: 'payments' }),
      tool('c', { group: 'status' }),
      tool('d', { group: '' }),
    ]);
    expect(groups.map((g) => [g.group, g.tools.map((t) => t.name)])).toEqual([
      ['payments', ['a', 'b']],
      ['status', ['c']],
      ['other', ['d']],
    ]);
  });
});

describe('savedScopes (what a token covers, as saved)', () => {
  const tools = [
    tool('read', { risk: 'READ', default_access: 'ALLOW' }),
    tool('pay', { risk: 'WRITE', default_access: 'DENY' }),
    tool('off', { risk: 'READ', default_access: 'ALLOW', status: 'DISABLED' }),
  ];

  it('uses the saved entries over the defaults', () => {
    expect(savedScopes(tools, [{ tool: 'read', access: 'DENY' }, { tool: 'pay', access: 'ALLOW' }])).toEqual(['pay']);
  });

  it('falls back to each tool\'s default when there is no entry', () => {
    expect(savedScopes(tools, [])).toEqual(['read']);
  });

  it('never includes a globally disabled tool, even with an ALLOW entry', () => {
    expect(savedScopes(tools, [{ tool: 'off', access: 'ALLOW' }])).not.toContain('off');
  });

  it('does not depend on whether the merchant is switched on', () => {
    expect(savedScopes(tools, [{ tool: 'pay', access: 'ALLOW' }])).toEqual(['read', 'pay']);
  });
});

describe('riskyScopes (confirmation before granting, rule 10)', () => {
  const tools = [
    tool('read', { risk: 'READ' }),
    tool('pay', { risk: 'WRITE' }),
    tool('refund', { risk: 'DESTRUCTIVE' }),
  ];
  const names = (list: McpTool[]) => list.map((t) => t.name);

  it('picks only the chosen scopes that can change state', () => {
    expect(names(riskyScopes(tools, ['read', 'pay', 'refund']))).toEqual(['pay', 'refund']);
    expect(names(riskyScopes(tools, ['read']))).toEqual([]);
    expect(names(riskyScopes(tools, []))).toEqual([]);
  });
});

describe('allDenyAccess (switching on before there is a token grants nothing)', () => {
  const tools = [tool('read', { default_access: 'ALLOW' }), tool('pay', { default_access: 'DENY' })];

  it('denies every tool explicitly, including the ones that are on by default', () => {
    expect(allDenyAccess(tools)).toEqual([{ tool: 'read', access: 'DENY' }, { tool: 'pay', access: 'DENY' }]);
  });

  it('leaves no scope: nothing is usable even with the merchant switched on', () => {
    expect(savedScopes(tools, allDenyAccess(tools))).toEqual([]);
  });

  it('is empty for an empty catalogue', () => {
    expect(allDenyAccess([])).toEqual([]);
  });
});

describe('findNewGrants (switching a merchant on re-activates saved risky scopes)', () => {
  const tools = [
    tool('read', { risk: 'READ', default_access: 'ALLOW' }),
    tool('pay', { risk: 'WRITE', default_access: 'DENY' }),
    tool('refund', { risk: 'DESTRUCTIVE', default_access: 'DENY' }),
  ];
  const inherit: ChoiceMap = { read: 'INHERIT', pay: 'INHERIT', refund: 'INHERIT' };
  const names = (list: McpTool[]) => list.map((t) => t.name);

  it('flags saved ALLOW overrides that become live when the merchant is switched on', () => {
    const stored: ChoiceMap = { ...inherit, pay: 'ALLOW', refund: 'ALLOW' };
    expect(names(findNewGrants(tools, { enabled: false, choices: stored }, { enabled: true, choices: stored }))).toEqual(['pay', 'refund']);
  });

  it('does not flag a read tool, a grant already in effect, or a revoke', () => {
    const allowed: ChoiceMap = { ...inherit, pay: 'ALLOW' };
    expect(names(findNewGrants(tools, { enabled: false, choices: inherit }, { enabled: true, choices: inherit }))).toEqual([]);
    expect(names(findNewGrants(tools, { enabled: true, choices: allowed }, { enabled: true, choices: allowed }))).toEqual([]);
    expect(names(findNewGrants(tools, { enabled: true, choices: allowed }, { enabled: true, choices: inherit }))).toEqual([]);
  });

  it('does not flag an ALLOW on a globally disabled tool, since nothing becomes usable', () => {
    const disabled = [tool('pay', { risk: 'WRITE', default_access: 'DENY', status: 'DISABLED' })];
    expect(names(findNewGrants(disabled, { enabled: false, choices: { pay: 'ALLOW' } }, { enabled: true, choices: { pay: 'ALLOW' } }))).toEqual([]);
  });
});

describe('isNewTool', () => {
  const now = new Date('2026-10-29T12:00:00Z').getTime();
  const daysAgo = (days: number) => new Date(now - days * 24 * 60 * 60 * 1000).toISOString();

  it('is true within 7 days and false after', () => {
    expect(isNewTool(tool('a', { createdAt: daysAgo(2) }), now)).toBe(true);
    expect(isNewTool(tool('a', { createdAt: daysAgo(7) }), now)).toBe(true);
    expect(isNewTool(tool('a', { createdAt: daysAgo(8) }), now)).toBe(false);
  });

  it('is false with no or an unparseable createdAt, or one in the future', () => {
    expect(isNewTool(tool('a'), now)).toBe(false);
    expect(isNewTool(tool('a', { createdAt: 'not-a-date' }), now)).toBe(false);
    expect(isNewTool(tool('a', { createdAt: daysAgo(-1) }), now)).toBe(false);
  });
});

describe('getKeyState (token states)', () => {
  it('is NONE when there is no key, or no data yet', () => {
    expect(getKeyState({ has_key: false, key_revoked_at: null })).toBe('NONE');
    expect(getKeyState(null)).toBe('NONE');
  });

  it('is ACTIVE when a key exists and has not been revoked', () => {
    expect(getKeyState({ has_key: true, key_revoked_at: null })).toBe('ACTIVE');
  });

  it('is REVOKED once key_revoked_at is set', () => {
    expect(getKeyState({ has_key: true, key_revoked_at: '2026-10-29T10:00:00Z' })).toBe('REVOKED');
  });

  it('is NONE when there is no key even if a stale revoked date is present', () => {
    expect(getKeyState({ has_key: false, key_revoked_at: '2026-10-29T10:00:00Z' })).toBe('NONE');
  });
});

describe('maskKey', () => {
  it('shows only the public id, never a secret', () => {
    expect(maskKey('3f9a1c07d2b84e55')).toBe('vmcp_3f9a1c07d2b84e55_••••••••');
  });

  it('is empty when there is no key', () => {
    expect(maskKey(null)).toBe('');
  });
});

describe('getTokenFormBlocker (allow, then name, then scopes, then generate)', () => {
  const ready = { hasMid: true, enabled: true, name: 'Chatbot production', scopeCount: 2 };

  it('is null when the merchant is allowed, the token is named and scopes are chosen', () => {
    expect(getTokenFormBlocker(ready)).toBeNull();
  });

  it('blocks when the merchant has no MID', () => {
    expect(getTokenFormBlocker({ ...ready, hasMid: false })).toMatch(/Assign a MID/);
  });

  it('blocks when MCP access is off: the toggle is the permission to create a token', () => {
    expect(getTokenFormBlocker({ ...ready, enabled: false })).toMatch(/Turn on MCP access/);
  });

  it('blocks with no name, or a name that is only whitespace', () => {
    expect(getTokenFormBlocker({ ...ready, name: '' })).toMatch(/Enter a token name/);
    expect(getTokenFormBlocker({ ...ready, name: '   \t ' })).toMatch(/Enter a token name/);
  });

  it('allows the longest name and blocks one character more', () => {
    expect(getTokenFormBlocker({ ...ready, name: 'a'.repeat(MAX_TOKEN_NAME_LENGTH) })).toBeNull();
    expect(getTokenFormBlocker({ ...ready, name: 'a'.repeat(MAX_TOKEN_NAME_LENGTH + 1) })).toMatch(/longer than/);
  });

  it('blocks with no scope selected', () => {
    expect(getTokenFormBlocker({ ...ready, scopeCount: 0 })).toMatch(/at least one scope/);
  });

  it('reports the earliest thing to fix, in the order MID, allow, name, scopes', () => {
    const nothing = { hasMid: false, enabled: false, name: '', scopeCount: 0 };
    expect(getTokenFormBlocker(nothing)).toMatch(/MID/);
    expect(getTokenFormBlocker({ ...nothing, hasMid: true })).toMatch(/Turn on MCP access/);
    expect(getTokenFormBlocker({ ...nothing, hasMid: true, enabled: true })).toMatch(/token name/);
    expect(getTokenFormBlocker({ ...nothing, hasMid: true, enabled: true, name: 'x' })).toMatch(/at least one scope/);
  });
});

describe('getRegenerateBlocker', () => {
  const ready = { hasMid: true, enabled: true, savedEnabled: true, savedScopeCount: 3 };

  it('is null when the merchant is on, saved as on, and the token has scopes', () => {
    expect(getRegenerateBlocker(ready)).toBeNull();
  });

  it('blocks when the switch is off', () => {
    expect(getRegenerateBlocker({ ...ready, enabled: false })).toMatch(/Turn on MCP access/);
  });

  it('blocks while the switch is still being saved, because regenerating works on the saved state', () => {
    expect(getRegenerateBlocker({ ...ready, savedEnabled: false })).toMatch(/still being switched on/);
  });

  it('blocks when the token has no scopes left', () => {
    expect(getRegenerateBlocker({ ...ready, savedScopeCount: 0 })).toMatch(/no scopes/);
  });

  it('blocks without a MID', () => {
    expect(getRegenerateBlocker({ ...ready, hasMid: false })).toMatch(/MID/);
  });
});

describe('getRevealBlocker (when the token cannot be shown or copied)', () => {
  it('is null when the user may edit and a stored copy exists', () => {
    expect(getRevealBlocker({ canEdit: true, canReveal: true })).toBeNull();
  });

  it('asks for the Edit permission, because showing the token is as sensitive as generating it', () => {
    expect(getRevealBlocker({ canEdit: false, canReveal: true })).toMatch(/Edit permission/);
  });

  it('says to regenerate a token that was created before tokens could be shown', () => {
    expect(getRevealBlocker({ canEdit: true, canReveal: false })).toMatch(/Regenerate/);
  });

  it('names the permission first when both apply', () => {
    expect(getRevealBlocker({ canEdit: false, canReveal: false })).toMatch(/Edit permission/);
  });
});

describe('getScopesBlocker (when the scopes of an active token cannot be saved)', () => {
  const saved = ['get_status', 'refund_payment'];

  it('is null for a different, non-empty selection while MCP access is on', () => {
    expect(getScopesBlocker({ enabled: true, selected: ['get_status'], saved })).toBeNull();
    expect(getScopesBlocker({ enabled: true, selected: ['get_status', 'refund_payment', 'create_payment_intent'], saved })).toBeNull();
  });

  it('blocks while MCP access is off', () => {
    expect(getScopesBlocker({ enabled: false, selected: ['get_status'], saved })).toMatch(/Turn on MCP access/);
  });

  it('blocks an empty selection: a token must keep at least one scope', () => {
    expect(getScopesBlocker({ enabled: true, selected: [], saved })).toMatch(/at least one scope/);
  });

  it('blocks a selection equal to what is saved, in any order', () => {
    expect(getScopesBlocker({ enabled: true, selected: ['refund_payment', 'get_status'], saved })).toMatch(/No changes/);
  });

  it('accepts a Set as the selection', () => {
    expect(getScopesBlocker({ enabled: true, selected: new Set(['get_status']), saved })).toBeNull();
    expect(getScopesBlocker({ enabled: true, selected: new Set(saved), saved })).toMatch(/No changes/);
  });
});

describe('newToolsToAdd (new tools the token does not cover yet)', () => {
  const NOW = Date.parse('2026-11-13T00:00:00.000Z');
  const recent = '2026-11-10T00:00:00.000Z';
  const old = '2026-09-01T00:00:00.000Z';

  it('lists active tools first seen this week that the token does not cover', () => {
    const tools = [
      tool('covered_new', { createdAt: recent }),
      tool('open_new', { createdAt: recent }),
      tool('open_old', { createdAt: old }),
    ];
    expect(newToolsToAdd(tools, ['covered_new'], NOW).map((t) => t.name)).toEqual(['open_new']);
  });

  it('skips a new tool PayFlow has disabled, which cannot be a scope', () => {
    expect(newToolsToAdd([tool('off', { createdAt: recent, status: 'DISABLED' })], [], NOW)).toEqual([]);
  });

  it('is empty when nothing is new', () => {
    expect(newToolsToAdd([tool('a', { createdAt: old }), tool('b')], [], NOW)).toEqual([]);
  });
});
