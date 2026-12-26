import '@angular/compiler';
import { Injector, runInInjectionContext } from '@angular/core';
import { Observable, Subject, of, throwError } from 'rxjs';
import { McpAccessComponent } from './mcp-access.component';
import { McpAccessData, McpTool, savedScopes } from './mcp-access.utils';
import { ApiService } from '../../../../../shared/services/api.service';
import { SimpleAccessService } from '../../../../../shared/services/simpleaccess.service';

/**
 * The tab's flow, the way creating a personal access token works: allow it (the switch), name the
 * token, choose its scopes, generate. There is no Save button: every action takes effect as it is made.
 * The token can be shown, hidden and copied as often as needed, and its scopes can be edited (for
 * example to add a tool that shipped later) without changing the token.
 *
 * The class is exercised directly with the API and the permission service stubbed, so no DOM is needed.
 * The templates are checked by the Angular compiler.
 */

const TOKEN = 'vmcp_3f9a1c07d2b84e55_' + 'a'.repeat(64);

const TOOLS: McpTool[] = [
  { name: 'get_status', title: 'Get status', description: 'Read a transaction.', group: 'status', risk: 'READ', mutating: false, status: 'ACTIVE', default_access: 'ALLOW' },
  { name: 'create_payment_intent', title: 'Create payment intent', description: 'Create an order.', group: 'payments', risk: 'WRITE', mutating: true, status: 'ACTIVE', default_access: 'DENY' },
  { name: 'refund_payment', title: 'Refund payment', description: 'Refund money.', group: 'refunds', risk: 'DESTRUCTIVE', mutating: true, status: 'ACTIVE', default_access: 'DENY' },
  { name: 'legacy_report', title: 'Legacy report', description: 'Old report.', group: 'reports', risk: 'READ', mutating: false, status: 'DISABLED', default_access: 'ALLOW' },
];

const payload = (overrides: Partial<McpAccessData> = {}): McpAccessData => ({
  mid: 'MID_001', exists: false, enabled: false, notes: '', updated_by: '', updatedAt: null,
  tool_access: [], retired_overrides: [], tools: TOOLS, allowed_tools: [],
  has_key: false, can_reveal: false, key_id: null, key_name: null, key_issued_at: null, key_revoked_at: null, key_issued_by: null,
  ...overrides,
});

/** What the server saves for a token with these scopes: ALLOW for each selected tool, DENY for every other. */
const accessFor = (scopes: string[]) => TOOLS.map((t) => ({ tool: t.name, access: scopes.includes(t.name) ? 'ALLOW' as const : 'DENY' as const }));

const activeToken = (scopes: string[], overrides: Partial<McpAccessData> = {}): McpAccessData => payload({
  exists: true, enabled: true, tool_access: accessFor(scopes), allowed_tools: scopes, updatedAt: '2026-10-29T10:00:00.000Z',
  has_key: true, can_reveal: true, key_id: '3f9a1c07d2b84e55', key_name: 'Chatbot production', key_issued_at: '2026-10-29T09:00:00.000Z', key_issued_by: 'Asha',
  ...overrides,
});

interface Call { method: 'get' | 'post' | 'put'; path: string; body?: any }

class FakeApi {
  calls: Call[] = [];
  responses = new Map<string, any>();
  failures = new Set<string>();

  get(url: string) { return this.respond('get', url); }
  post(url: string, body: any) { return this.respond('post', url, body); }
  put(url: string, body: any) { return this.respond('put', url, body); }

  /** Calls that change something. Showing the token again is a POST but changes nothing, so it is not one. */
  writes() { return this.calls.filter((c) => c.method !== 'get' && c.path !== '/key/reveal'); }
  /** Only the calls that ask the server to show the token again. */
  reveals() { return this.calls.filter((c) => c.path === '/key/reveal'); }
  /** Only the token calls (generate, regenerate, revoke, edit scopes). */
  keyWrites() { return this.writes().filter((c) => c.path.startsWith('/key')); }
  /** Only the calls that changed the switch. */
  switchWrites() { return this.calls.filter((c) => c.method === 'put' && c.path === ''); }

  private respond(method: Call['method'], url: string, body?: any) {
    const path = url.replace(/^.*\/merchant\/mcp-access\/byid\/[^/]+/, '');
    this.calls.push({ method, path, body });
    const key = `${method} ${path}`;
    if (this.failures.has(key)) return throwError(() => new Error('boom'));
    const response = this.responses.get(key);
    if (response instanceof Observable) return response;
    return of(typeof response === 'function' ? response(body) : response);
  }
}

function setup(initial: McpAccessData, { canEdit = true }: { canEdit?: boolean } = {}) {
  const api = new FakeApi();
  api.responses.set('get ', { status: true, data: initial });
  // The server's answer to changing the switch: it saves what it is sent.
  api.responses.set('put ', (body: any) => ({
    status: true,
    data: {
      ...initial,
      exists: true,
      enabled: body.enabled,
      tool_access: body.tool_access,
      allowed_tools: body.enabled ? savedScopes(TOOLS, body.tool_access) : [],
      updatedAt: '2026-10-29T12:00:00.000Z',
    },
  }));
  const injector = Injector.create({
    providers: [
      { provide: ApiService, useValue: api },
      { provide: SimpleAccessService, useValue: { getData: () => of({ access: canEdit ? ['View', 'Edit'] : ['View'] }) } },
    ],
  });
  const component = runInInjectionContext(injector, () => new McpAccessComponent());
  component.merchantId = '64b0f0f0f0f0f0f0f0f0f0f0';
  component.ngOnInit();
  return { api, component };
}

const flip = (c: McpAccessComponent, value: boolean) => c.form.controls.enabled.setValue(value);
const typeName = (c: McpAccessComponent, value: string) => c.form.controls.name.setValue(value);
const tool = (name: string) => TOOLS.find((t) => t.name === name) as McpTool;
const pick = (c: McpAccessComponent, ...names: string[]) => names.forEach((n) => c.toggleScope(tool(n), true));

/** The server's answer to generating or regenerating: the saved state plus the one-time token. */
const generateResponse = (body: any) => ({
  status: true,
  data: { ...activeToken(body.scopes ?? ['get_status'], { key_name: body.name ?? 'Chatbot production' }), token: TOKEN },
});

describe('McpAccessComponent: step 1, allowed to create a token (the switch)', () => {
  it('starts with the token form locked while MCP access is off', () => {
    const { component } = setup(payload());
    expect(component.enabled()).toBe(false);
    expect(component.tokenFormVisible()).toBe(true);
    expect(component.formEditable()).toBe(false);
    expect(component.form.controls.name.disabled).toBe(true);
    expect(component.formBlocker()).toMatch(/Turn on MCP access/);
  });

  it('ignores scope clicks while MCP access is off', () => {
    const { component } = setup(payload());
    pick(component, 'get_status');
    expect(component.selected().size).toBe(0);
  });

  it('turning the switch on takes effect at once, with no Save button, and unlocks the name and scopes', () => {
    const { api, component } = setup(payload());
    flip(component, true);
    expect(api.switchWrites().length).toBe(1);
    expect(component.data()?.enabled).toBe(true);
    expect(component.formEditable()).toBe(true);
    expect(component.form.controls.name.enabled).toBe(true);
    expect(component.formBlocker()).toMatch(/Enter a token name/);
    expect(component.toast()?.message).toMatch(/MCP access turned on/);
  });

  it('switching on with no token yet grants nothing: every tool is saved as denied', () => {
    const { api, component } = setup(payload());
    flip(component, true);
    expect(api.switchWrites()[0].body.enabled).toBe(true);
    expect(api.switchWrites()[0].body.tool_access).toEqual(TOOLS.map((t) => ({ tool: t.name, access: 'DENY' })));
    expect(component.tokenScopes().length).toBe(0);
  });

  it('still grants nothing after a token was revoked: the old scopes are not re-activated', () => {
    const { api, component } = setup(activeToken(['get_status', 'refund_payment'], { enabled: false, allowed_tools: [], key_revoked_at: '2026-10-29T11:00:00.000Z' }));
    flip(component, true);
    expect(api.switchWrites()[0].body.tool_access.every((e: any) => e.access === 'DENY')).toBe(true);
    expect(component.confirmAction()).toBeNull();
  });

  it('turning it off with no token also takes effect at once, and locks the form but keeps what was typed', () => {
    const { api, component } = setup(payload());
    flip(component, true);
    typeName(component, 'Chatbot');
    pick(component, 'get_status');
    flip(component, false);
    expect(api.switchWrites().length).toBe(2);
    expect(api.switchWrites()[1].body.enabled).toBe(false);
    expect(component.formEditable()).toBe(false);
    expect(component.name()).toBe('Chatbot');
    expect(component.selected().has('get_status')).toBe(true);
    expect(component.formBlocker()).toMatch(/Turn on MCP access/);
  });

  it('the switch is locked while a change is being saved', () => {
    const { api, component } = setup(payload());
    const pending = new Subject<any>();
    api.responses.set('put ', pending);
    flip(component, true);
    expect(component.isSaving()).toBe(true);
    expect(component.form.controls.enabled.disabled).toBe(true);
    pending.next({ status: true, data: payload({ exists: true, enabled: true }) });
    pending.complete();
    expect(component.isSaving()).toBe(false);
    expect(component.form.controls.enabled.disabled).toBe(false);
  });

  it('flipping to the value that is already saved sends nothing', () => {
    const { api, component } = setup(payload());
    flip(component, false);
    expect(api.switchWrites().length).toBe(0);
  });

  it('a user without the Edit permission cannot change the switch, unlock the form or submit anything', () => {
    const { api, component } = setup(payload(), { canEdit: false });
    flip(component, true);
    expect(component.enabled()).toBe(false);
    expect(component.form.controls.enabled.value).toBe(false);
    expect(component.canEdit()).toBe(false);
    expect(component.formEditable()).toBe(false);
    pick(component, 'get_status');
    component.submitToken();
    expect(component.selected().size).toBe(0);
    expect(api.writes().length).toBe(0);
  });

  it('a merchant with no MID cannot be switched on or given a token', () => {
    const { api, component } = setup(payload({ mid: '' }));
    flip(component, true);
    expect(component.enabled()).toBe(false);
    expect(component.formBlocker()).toMatch(/Assign a MID/);
    component.submitToken();
    expect(api.writes().length).toBe(0);
  });
});

describe('McpAccessComponent: the switch when a token exists', () => {
  const withToken = (scopes: string[], overrides: Partial<McpAccessData> = {}) => {
    const ctx = setup(activeToken(scopes, overrides));
    return ctx;
  };

  it('turning it off asks first, and only then sends it, with the saved scopes untouched', () => {
    const { api, component } = withToken(['get_status']);
    flip(component, false);
    expect(api.switchWrites().length).toBe(0);
    expect(component.confirmConfig().title).toMatch(/Turn off MCP access/);
    component.onConfirmed();
    expect(api.switchWrites().length).toBe(1);
    expect(api.switchWrites()[0].body.enabled).toBe(false);
    expect(api.switchWrites()[0].body.tool_access).toEqual(accessFor(['get_status']));
    expect(component.data()?.enabled).toBe(false);
  });

  it('saying no puts the switch back on and sends nothing', () => {
    const { api, component } = withToken(['get_status']);
    flip(component, false);
    component.onConfirmVisibleChange(false);
    expect(api.switchWrites().length).toBe(0);
    expect(component.form.controls.enabled.value).toBe(true);
    expect(component.enabled()).toBe(true);
    expect(component.confirmAction()).toBeNull();
  });

  it('turning it on with read-only scopes needs no confirmation and keeps the saved scopes', () => {
    const { api, component } = withToken(['get_status'], { enabled: false, allowed_tools: [] });
    flip(component, true);
    expect(component.confirmAction()).toBeNull();
    expect(api.switchWrites()[0].body.tool_access).toEqual(accessFor(['get_status']));
    expect(component.data()?.enabled).toBe(true);
  });

  it('turning it on asks first when the saved scopes include tools that can change state', () => {
    const { api, component } = withToken(['get_status', 'refund_payment'], { enabled: false, allowed_tools: [] });
    flip(component, true);
    expect(api.switchWrites().length).toBe(0);
    expect(component.confirmConfig().message).toContain('Refund payment');
    expect(component.confirmConfig().message).not.toContain('Get status');
    component.onConfirmed();
    expect(api.switchWrites().length).toBe(1);
    expect(component.data()?.enabled).toBe(true);
  });

  it('declining that confirmation leaves the switch off', () => {
    const { api, component } = withToken(['refund_payment'], { enabled: false, allowed_tools: [] });
    flip(component, true);
    component.onConfirmVisibleChange(false);
    expect(api.switchWrites().length).toBe(0);
    expect(component.form.controls.enabled.value).toBe(false);
    expect(component.enabled()).toBe(false);
  });

  it('dismissing the dialog after agreeing does not undo the change', () => {
    const { component } = withToken(['get_status']);
    flip(component, false);
    component.onConfirmed();
    component.onConfirmVisibleChange(false);
    expect(component.data()?.enabled).toBe(false);
    expect(component.form.controls.enabled.value).toBe(false);
  });

  it('a failed change flips the switch back and says so', () => {
    const { api, component } = withToken(['get_status']);
    api.failures.add('put ');
    flip(component, false);
    component.onConfirmed();
    expect(component.toast()?.type).toBe('error');
    expect(component.form.controls.enabled.value).toBe(true);
    expect(component.enabled()).toBe(true);
    expect(component.isSaving()).toBe(false);
    expect(component.confirmAction()).toBeNull();
  });

  it('a refusal from the server flips the switch back and shows its message', () => {
    const { api, component } = setup(payload());
    api.responses.set('put ', { status: false, message: 'MCP access was changed by someone else. Reload and try again.', data: null });
    flip(component, true);
    expect(component.toast()?.message).toMatch(/changed by someone else/);
    expect(component.form.controls.enabled.value).toBe(false);
    expect(component.enabled()).toBe(false);
    expect(component.formEditable()).toBe(false);
  });

  it('sends the timestamp it loaded, so another admin\'s change is not overwritten', () => {
    const { api, component } = withToken(['get_status'], { enabled: false, allowed_tools: [] });
    flip(component, true);
    expect(api.switchWrites()[0].body.expected_updated_at).toBe('2026-10-29T10:00:00.000Z');
  });
});

describe('McpAccessComponent: steps 2 and 3, name the token and choose its scopes', () => {
  const unlocked = () => {
    const ctx = setup(payload());
    flip(ctx.component, true);
    return ctx;
  };

  it('needs a name, then at least one scope, in that order', () => {
    const { component } = unlocked();
    expect(component.formBlocker()).toMatch(/Enter a token name/);
    typeName(component, '   ');
    expect(component.formBlocker()).toMatch(/Enter a token name/);
    typeName(component, 'Chatbot production');
    expect(component.formBlocker()).toMatch(/at least one scope/);
    pick(component, 'get_status');
    expect(component.formBlocker()).toBeNull();
  });

  it('nothing is pre-selected: scopes are chosen, not inherited from defaults', () => {
    const { component } = unlocked();
    expect(component.selected().size).toBe(0);
  });

  it('a tool PayFlow has disabled cannot be selected', () => {
    const { component } = unlocked();
    expect(component.isSelectable(tool('legacy_report'))).toBe(false);
    component.toggleScope(tool('legacy_report'), true);
    expect(component.selected().has('legacy_report')).toBe(false);
  });

  it('selecting and unselecting a scope', () => {
    const { component } = unlocked();
    pick(component, 'get_status', 'refund_payment');
    expect(component.selected().size).toBe(2);
    expect(component.isSelected(tool('get_status'))).toBe(true);
    component.toggleScope(tool('refund_payment'), false);
    expect(component.selected().size).toBe(1);
    expect(component.isSelected(tool('refund_payment'))).toBe(false);
  });

  it('groups the tools for the scope picker, and labels each risk in words', () => {
    const { component } = unlocked();
    expect(component.scopeGroups().map((g) => g.group)).toEqual(['status', 'payments', 'refunds', 'reports']);
    expect(component.riskLabel('READ')).toBe('Read');
    expect(component.riskLabel('WRITE')).toBe('Write');
    expect(component.riskLabel('DESTRUCTIVE')).toBe('Destructive');
    expect(component.riskBadge('DESTRUCTIVE')).toBe('danger');
  });
});

describe('McpAccessComponent: step 4, generate the token', () => {
  const ready = () => {
    const ctx = setup(payload());
    ctx.api.responses.set('post /key', generateResponse);
    flip(ctx.component, true);
    typeName(ctx.component, '  Chatbot production  ');
    // Count only what generating does from here.
    ctx.api.calls.length = 0;
    return ctx;
  };

  it('does nothing, and says why, while the form is incomplete', () => {
    const { api, component } = ready();
    component.submitToken();
    expect(api.writes().length).toBe(0);
    expect(component.toast()?.type).toBe('warning');
    expect(component.toast()?.message).toMatch(/at least one scope/);
  });

  it('sends the trimmed name, the chosen scopes, and the key this screen is showing (none)', () => {
    const { api, component } = ready();
    pick(component, 'get_status');
    component.submitToken();
    expect(api.writes().length).toBe(1);
    expect(api.writes()[0].method).toBe('post');
    expect(api.writes()[0].path).toBe('/key');
    expect(api.writes()[0].body).toEqual({ name: 'Chatbot production', scopes: ['get_status'], expected_key_id: null });
  });

  it('shows the new token in the token card, outside of the saved state', () => {
    const { component } = ready();
    pick(component, 'get_status');
    component.submitToken();
    expect(component.revealedToken()).toBe(TOKEN);
    expect(component.tokenVisible()).toBe(true);
    expect(JSON.stringify(component.data())).not.toContain(TOKEN);
    expect(component.keyState()).toBe('ACTIVE');
    expect(component.data()?.key_name).toBe('Chatbot production');
    expect(component.tokenScopes().map((t) => t.name)).toEqual(['get_status']);
    expect(component.toast()?.message).toMatch(/works immediately/);
  });

  it('clears the form and hides it once the token exists, so it cannot be generated twice', () => {
    const { component } = ready();
    pick(component, 'get_status');
    component.submitToken();
    expect(component.name()).toBe('');
    expect(component.selected().size).toBe(0);
    expect(component.tokenFormVisible()).toBe(false);
  });

  it('shows MCP access as on once the token exists', () => {
    const { component } = ready();
    pick(component, 'get_status');
    component.submitToken();
    expect(component.data()?.enabled).toBe(true);
    expect(component.enabled()).toBe(true);
  });

  it('asks first when a scope can change state, and sends nothing until the operator agrees', () => {
    const { api, component } = ready();
    pick(component, 'get_status', 'create_payment_intent');
    component.submitToken();
    expect(api.writes().length).toBe(0);
    expect(component.confirmAction()).not.toBeNull();
    expect(component.confirmConfig().message).toContain('Create payment intent (WRITE)');
    expect(component.confirmConfig().message).not.toContain('Get status');
    component.onConfirmed();
    expect(api.writes().length).toBe(1);
    expect(api.writes()[0].body.scopes).toEqual(['get_status', 'create_payment_intent']);
    expect(component.confirmAction()).toBeNull();
  });

  it('declining the confirmation sends nothing and keeps the form as it was', () => {
    const { api, component } = ready();
    pick(component, 'refund_payment');
    component.submitToken();
    component.onConfirmVisibleChange(false);
    expect(component.confirmAction()).toBeNull();
    expect(api.writes().length).toBe(0);
    expect(component.selected().has('refund_payment')).toBe(true);
    // The field keeps exactly what was typed; the name is only trimmed when it is sent.
    expect(component.name()).toBe('  Chatbot production  ');
  });

  it('a failure shows the server message, reveals no token, and keeps the form so the operator can retry', () => {
    const { api, component } = ready();
    pick(component, 'get_status');
    api.failures.add('post /key');
    component.submitToken();
    expect(component.toast()?.type).toBe('error');
    expect(component.revealedToken()).toBeNull();
    expect(component.keyBusy()).toBe(false);
    expect(component.keyState()).toBe('NONE');
    expect(component.selected().has('get_status')).toBe(true);
  });

  it('an error reply from the server is shown and reveals no token', () => {
    const { api, component } = ready();
    pick(component, 'get_status');
    api.responses.set('post /key', { status: false, message: 'Select at least one scope', data: null });
    component.submitToken();
    expect(component.toast()?.message).toBe('Select at least one scope');
    expect(component.revealedToken()).toBeNull();
  });

  it('hiding the token forgets it, and the copied label is reset', () => {
    const { component } = ready();
    pick(component, 'get_status');
    component.submitToken();
    component.hideToken();
    expect(component.revealedToken()).toBeNull();
    expect(component.tokenVisible()).toBe(false);
    expect(component.keyCopied()).toBe(false);
  });

  it('while a request is running a second generate is ignored', () => {
    const { api, component } = ready();
    pick(component, 'get_status');
    component.keyBusy.set(true);
    component.submitToken();
    expect(api.writes().length).toBe(0);
  });
});

describe('McpAccessComponent: the token that exists', () => {
  const existing = (overrides: Partial<McpAccessData> = {}) => {
    const ctx = setup(activeToken(['get_status', 'create_payment_intent'], overrides));
    ctx.api.responses.set('post /key', generateResponse);
    ctx.api.responses.set('post /key/revoke', {
      status: true,
      data: activeToken(['get_status', 'create_payment_intent'], { key_revoked_at: '2026-10-29T11:00:00.000Z' }),
    });
    ctx.api.responses.set('post /key/reveal', { status: true, data: { key_id: '3f9a1c07d2b84e55', token: TOKEN } });
    return ctx;
  };

  it('shows the token card with its name, status and scopes, and no creation form', () => {
    const { component } = existing();
    expect(component.keyState()).toBe('ACTIVE');
    expect(component.tokenFormVisible()).toBe(false);
    expect(component.maskedKey()).toBe('vmcp_3f9a1c07d2b84e55_••••••••');
    expect(component.tokenScopes().map((t) => t.name)).toEqual(['get_status', 'create_payment_intent']);
    expect(component.regenerateBlocker()).toBeNull();
  });

  it('Regenerate asks first, then sends only the key it was showing: no name or scopes', () => {
    const { api, component } = existing();
    component.askRegenerate();
    expect(api.writes().length).toBe(0);
    expect(component.confirmConfig().title).toMatch(/Regenerate/);
    component.onConfirmed();
    expect(api.writes()[0]).toEqual({ method: 'post', path: '/key', body: { expected_key_id: '3f9a1c07d2b84e55' } });
    expect(component.revealedToken()).toBe(TOKEN);
  });

  it('Regenerate replaces a token that is on screen with the new one', () => {
    const { api, component } = existing();
    component.toggleToken();
    expect(component.revealedToken()).toBe(TOKEN);
    const NEW_TOKEN = 'vmcp_9999999999999999_' + 'b'.repeat(64);
    api.responses.set('post /key', { status: true, data: { ...activeToken(['get_status'], { key_id: '9999999999999999' }), token: NEW_TOKEN } });
    component.askRegenerate();
    component.onConfirmed();
    expect(component.revealedToken()).toBe(NEW_TOKEN);
  });

  it('Revoke asks first, then marks the token revoked and offers a fresh form', () => {
    const { api, component } = existing();
    component.askRevoke();
    expect(api.writes().length).toBe(0);
    component.onConfirmed();
    expect(api.writes()[0].path).toBe('/key/revoke');
    expect(component.keyState()).toBe('REVOKED');
    expect(component.tokenFormVisible()).toBe(true);
    expect(component.revealedToken()).toBeNull();
  });

  it('Revoke hides a token that was on screen: a dead token is not kept in the page', () => {
    const { component } = existing();
    component.toggleToken();
    expect(component.tokenVisible()).toBe(true);
    component.askRevoke();
    component.onConfirmed();
    expect(component.revealedToken()).toBeNull();
    expect(component.tokenVisible()).toBe(false);
  });

  it('after a revoke, a new token needs a name and scopes again', () => {
    const { api, component } = existing();
    component.askRevoke();
    component.onConfirmed();
    expect(component.formBlocker()).toMatch(/Enter a token name/);
    typeName(component, 'Second');
    pick(component, 'get_status');
    component.submitToken();
    const last = api.writes()[api.writes().length - 1];
    expect(last.body).toEqual({ name: 'Second', scopes: ['get_status'], expected_key_id: '3f9a1c07d2b84e55' });
  });

  it('Regenerate is blocked while MCP access is off, but Revoke is not', () => {
    const { api, component } = existing({ enabled: false, allowed_tools: [] });
    expect(component.regenerateBlocker()).toMatch(/Turn on MCP access/);
    component.askRegenerate();
    expect(component.confirmAction()).toBeNull();
    component.askRevoke();
    expect(component.confirmAction()).not.toBeNull();
    component.onConfirmed();
    expect(api.writes()[0].path).toBe('/key/revoke');
  });

  it('Regenerate becomes available once the switch is back on', () => {
    const { component } = setup(activeToken(['get_status'], { enabled: false, allowed_tools: [] }));
    expect(component.regenerateBlocker()).toMatch(/Turn on MCP access/);
    flip(component, true);
    expect(component.regenerateBlocker()).toBeNull();
  });

  it('a stale screen is refused by the server and the operator is told', () => {
    const { api, component } = existing();
    api.failures.add('post /key');
    component.askRegenerate();
    component.onConfirmed();
    expect(component.toast()?.type).toBe('error');
    expect(component.revealedToken()).toBeNull();
    expect(component.confirmAction()).toBeNull();
    expect(component.keyBusy()).toBe(false);
  });
});

describe('McpAccessComponent: show, hide and copy the token', () => {
  const existing = (overrides: Partial<McpAccessData> = {}, options: { canEdit?: boolean } = {}) => {
    const ctx = setup(activeToken(['get_status'], overrides), options);
    ctx.api.responses.set('post /key/reveal', { status: true, data: { key_id: '3f9a1c07d2b84e55', token: TOKEN } });
    return ctx;
  };
  /** Stands in for the browser clipboard, which needs a page. Collects what was copied. */
  const clipboard = (component: McpAccessComponent, { blocked = false }: { blocked?: boolean } = {}) => {
    const copied: string[] = [];
    (component as unknown as { writeClipboard: (text: string) => Promise<void> }).writeClipboard = async (text: string) => {
      if (blocked) throw new Error('blocked');
      copied.push(text);
    };
    return copied;
  };

  it('starts hidden: the card shows the masked token and the page holds no secret', () => {
    const { component, api } = existing();
    expect(component.tokenVisible()).toBe(false);
    expect(component.revealedToken()).toBeNull();
    expect(component.maskedKey()).toBe('vmcp_3f9a1c07d2b84e55_••••••••');
    expect(api.reveals().length).toBe(0);
  });

  it('Show asks the server for the token, naming the key it is showing, and displays it', () => {
    const { api, component } = existing();
    component.toggleToken();
    expect(api.reveals().length).toBe(1);
    expect(api.reveals()[0]).toEqual({ method: 'post', path: '/key/reveal', body: { expected_key_id: '3f9a1c07d2b84e55' } });
    expect(component.tokenVisible()).toBe(true);
    expect(component.revealedToken()).toBe(TOKEN);
    expect(JSON.stringify(component.data())).not.toContain(TOKEN);
  });

  it('Hide forgets the token, and Show asks the server again', () => {
    const { api, component } = existing();
    component.toggleToken();
    component.toggleToken();
    expect(component.tokenVisible()).toBe(false);
    expect(component.revealedToken()).toBeNull();
    component.toggleToken();
    expect(api.reveals().length).toBe(2);
    expect(component.revealedToken()).toBe(TOKEN);
  });

  it('a failed Show says so and keeps the token hidden', () => {
    const { api, component } = existing();
    api.failures.add('post /key/reveal');
    component.toggleToken();
    expect(component.toast()?.type).toBe('error');
    expect(component.revealedToken()).toBeNull();
    expect(component.keyBusy()).toBe(false);
  });

  it('shows the server\'s reason when it refuses', () => {
    const { api, component } = existing();
    api.responses.set('post /key/reveal', { status: false, message: 'This token was revoked. Generate a new token.', data: null });
    component.toggleToken();
    expect(component.toast()?.message).toBe('This token was revoked. Generate a new token.');
    expect(component.revealedToken()).toBeNull();
  });

  it('a token created before tokens could be shown cannot be shown, and says to regenerate it', () => {
    const { api, component } = existing({ can_reveal: false });
    expect(component.revealBlocker()).toMatch(/Regenerate/);
    component.toggleToken();
    expect(api.reveals().length).toBe(0);
    expect(component.revealedToken()).toBeNull();
  });

  it('a user without the Edit permission can neither show nor copy it', async () => {
    const { api, component } = existing({}, { canEdit: false });
    const copied = clipboard(component);
    expect(component.revealBlocker()).toMatch(/Edit permission/);
    component.toggleToken();
    await component.copyToken();
    expect(api.reveals().length).toBe(0);
    expect(copied).toEqual([]);
  });

  it('while a request is running a second Show is ignored', () => {
    const { api, component } = existing();
    component.keyBusy.set(true);
    component.toggleToken();
    expect(api.reveals().length).toBe(0);
  });

  it('Copy while hidden fetches the token and copies it, and does not display it', async () => {
    const { api, component } = existing();
    const copied = clipboard(component);
    await component.copyToken();
    expect(api.reveals().length).toBe(1);
    expect(copied).toEqual([TOKEN]);
    expect(component.keyCopied()).toBe(true);
    expect(component.tokenVisible()).toBe(false);
    expect(component.revealedToken()).toBeNull();
  });

  it('Copy while shown copies what is on screen without asking the server again', async () => {
    const { api, component } = existing();
    const copied = clipboard(component);
    component.toggleToken();
    await component.copyToken();
    expect(api.reveals().length).toBe(1);
    expect(copied).toEqual([TOKEN]);
  });

  it('can be copied as many times as needed', async () => {
    const { component } = existing();
    const copied = clipboard(component);
    component.toggleToken();
    await component.copyToken();
    await component.copyToken();
    await component.copyToken();
    expect(copied).toEqual([TOKEN, TOKEN, TOKEN]);
  });

  it('a blocked clipboard says so, and puts the token on screen so it can be selected by hand', async () => {
    const { component } = existing();
    clipboard(component, { blocked: true });
    await component.copyToken();
    expect(component.toast()?.type).toBe('warning');
    expect(component.keyCopied()).toBe(false);
    expect(component.revealedToken()).toBe(TOKEN);
  });

  it('a failed fetch while copying copies nothing and says so', async () => {
    const { api, component } = existing();
    const copied = clipboard(component);
    api.failures.add('post /key/reveal');
    await component.copyToken();
    expect(copied).toEqual([]);
    expect(component.toast()?.type).toBe('error');
    expect(component.keyCopied()).toBe(false);
  });

  it('the Token field shows the masked key while hidden and the real token while shown', () => {
    const { component } = existing();
    expect(component.tokenText()).toBe('vmcp_3f9a1c07d2b84e55_••••••••');
    component.toggleToken();
    expect(component.tokenText()).toBe(TOKEN);
    component.toggleToken();
    expect(component.tokenText()).toBe('vmcp_3f9a1c07d2b84e55_••••••••');
  });

  it('a token on screen is dropped when the screen reloads with a different key', () => {
    const { api, component } = existing();
    component.toggleToken();
    api.responses.set('get ', { status: true, data: activeToken(['get_status'], { key_id: 'ffffffffffffffff' }) });
    component.load();
    expect(component.revealedToken()).toBeNull();
  });

  it('a token on screen stays when the screen reloads with the same key', () => {
    const { component } = existing();
    component.toggleToken();
    component.load();
    expect(component.revealedToken()).toBe(TOKEN);
  });
});

describe('McpAccessComponent: edit the scopes of the active token', () => {
  const existing = (scopes: string[] = ['get_status'], overrides: Partial<McpAccessData> = {}, options: { canEdit?: boolean } = {}) => {
    const ctx = setup(activeToken(scopes, overrides), options);
    ctx.api.responses.set('put /key/scopes', (body: any) => ({
      status: true,
      data: activeToken(body.scopes, { updatedAt: '2026-10-29T13:00:00.000Z', ...overrides }),
    }));
    ctx.api.responses.set('post /key/reveal', { status: true, data: { key_id: '3f9a1c07d2b84e55', token: TOKEN } });
    return ctx;
  };
  const untick = (c: McpAccessComponent, ...names: string[]) => names.forEach((n) => c.toggleScope(tool(n), false));

  it('opens the picker pre-filled with the saved scopes, and offers every active tool', () => {
    const { component } = existing(['get_status']);
    component.startEditScopes();
    expect(component.editingScopes()).toBe(true);
    expect([...component.selected()]).toEqual(['get_status']);
    expect(component.isSelectable(tool('create_payment_intent'))).toBe(true);
    expect(component.isSelectable(tool('legacy_report'))).toBe(false);
  });

  it('tools can be ticked and unticked only while editing', () => {
    const { component } = existing(['get_status']);
    pick(component, 'create_payment_intent');
    expect(component.selected().size).toBe(0);
    component.startEditScopes();
    pick(component, 'create_payment_intent');
    expect([...component.selected()].sort()).toEqual(['create_payment_intent', 'get_status']);
    untick(component, 'get_status');
    expect([...component.selected()]).toEqual(['create_payment_intent']);
  });

  it('cannot be started while MCP access is off, without the Edit permission, or when there is no active token', () => {
    const off = existing(['get_status'], { enabled: false, allowed_tools: [] });
    off.component.startEditScopes();
    expect(off.component.editingScopes()).toBe(false);

    const viewOnly = existing(['get_status'], {}, { canEdit: false });
    viewOnly.component.startEditScopes();
    expect(viewOnly.component.editingScopes()).toBe(false);

    const revoked = setup(activeToken(['get_status'], { key_revoked_at: '2026-10-29T11:00:00.000Z' }));
    revoked.component.startEditScopes();
    expect(revoked.component.editingScopes()).toBe(false);
  });

  it('Cancel leaves everything as saved and sends nothing', () => {
    const { api, component } = existing(['get_status']);
    component.startEditScopes();
    pick(component, 'create_payment_intent');
    component.cancelEditScopes();
    expect(component.editingScopes()).toBe(false);
    expect(component.selected().size).toBe(0);
    expect(component.tokenScopes().map((t) => t.name)).toEqual(['get_status']);
    expect(api.writes().length).toBe(0);
  });

  it('Save is blocked, with the reason, until something changes and at least one scope remains', () => {
    const { api, component } = existing(['get_status']);
    component.startEditScopes();
    expect(component.scopesBlocker()).toMatch(/No changes/);
    component.saveScopes();
    expect(api.writes().length).toBe(0);
    expect(component.toast()?.message).toMatch(/No changes/);
    untick(component, 'get_status');
    expect(component.scopesBlocker()).toMatch(/at least one scope/);
    pick(component, 'create_payment_intent');
    expect(component.scopesBlocker()).toBeNull();
  });

  it('saves the chosen scopes for the same key, with the revision it loaded and nothing else', () => {
    const { api, component } = existing(['create_payment_intent']);
    component.startEditScopes();
    pick(component, 'get_status');
    component.saveScopes();
    expect(api.writes().length).toBe(1);
    expect(api.writes()[0]).toEqual({
      method: 'put',
      path: '/key/scopes',
      body: { scopes: ['create_payment_intent', 'get_status'], expected_key_id: '3f9a1c07d2b84e55', expected_updated_at: '2026-10-29T10:00:00.000Z' },
    });
  });

  it('leaves edit mode after saving, shows the new scopes, and says when it applies', () => {
    const { component } = existing(['create_payment_intent']);
    component.startEditScopes();
    pick(component, 'get_status');
    component.saveScopes();
    expect(component.editingScopes()).toBe(false);
    expect(component.selected().size).toBe(0);
    expect(component.tokenScopes().map((t) => t.name)).toEqual(['get_status', 'create_payment_intent']);
    expect(component.toast()?.type).toBe('success');
    expect(component.toast()?.message).toMatch(/30 seconds/);
  });

  it('keeps a token that is on screen: editing the scopes does not change the token', () => {
    const { api, component } = existing(['create_payment_intent']);
    component.toggleToken();
    component.startEditScopes();
    pick(component, 'get_status');
    component.saveScopes();
    expect(component.revealedToken()).toBe(TOKEN);
    expect(api.reveals().length).toBe(1);
    expect(component.data()?.key_id).toBe('3f9a1c07d2b84e55');
  });

  it('asks first when a newly added scope can change state, and sends nothing until the operator agrees', () => {
    const { api, component } = existing(['get_status']);
    component.startEditScopes();
    pick(component, 'refund_payment');
    component.saveScopes();
    expect(api.writes().length).toBe(0);
    expect(component.confirmAction()).not.toBeNull();
    expect(component.confirmConfig().message).toContain('Refund payment (DESTRUCTIVE)');
    expect(component.confirmConfig().message).not.toContain('Get status');
    component.onConfirmed();
    expect(api.writes().length).toBe(1);
    expect(api.writes()[0].body.scopes).toEqual(['get_status', 'refund_payment']);
  });

  it('declining the confirmation sends nothing and stays in edit mode with the selection', () => {
    const { api, component } = existing(['get_status']);
    component.startEditScopes();
    pick(component, 'refund_payment');
    component.saveScopes();
    component.onConfirmVisibleChange(false);
    expect(api.writes().length).toBe(0);
    expect(component.editingScopes()).toBe(true);
    expect(component.selected().has('refund_payment')).toBe(true);
  });

  it('removing a scope, or keeping one that was already granted, needs no confirmation', () => {
    const removing = existing(['get_status', 'refund_payment']);
    removing.component.startEditScopes();
    untick(removing.component, 'refund_payment');
    removing.component.saveScopes();
    expect(removing.component.confirmAction()).toBeNull();
    expect(removing.api.writes().length).toBe(1);

    const keeping = existing(['refund_payment']);
    keeping.component.startEditScopes();
    pick(keeping.component, 'get_status');
    keeping.component.saveScopes();
    expect(keeping.component.confirmAction()).toBeNull();
    expect(keeping.api.writes().length).toBe(1);
  });

  it('a failure shows the error and keeps the picker open with the selection, so it can be retried', () => {
    const { api, component } = existing(['get_status']);
    component.startEditScopes();
    pick(component, 'create_payment_intent');
    api.failures.add('put /key/scopes');
    component.saveScopes();
    component.onConfirmed();
    expect(component.toast()?.type).toBe('error');
    expect(component.editingScopes()).toBe(true);
    expect(component.selected().has('create_payment_intent')).toBe(true);
    expect(component.keyBusy()).toBe(false);
  });

  it('a refusal from the server, such as a stale screen, is shown and the picker stays open', () => {
    const { api, component } = existing(['get_status']);
    component.startEditScopes();
    pick(component, 'create_payment_intent');
    api.responses.set('put /key/scopes', { status: false, message: 'The MCP key was changed by someone else. Reload and try again.', data: null });
    component.saveScopes();
    component.onConfirmed();
    expect(component.toast()?.message).toMatch(/changed by someone else/);
    expect(component.editingScopes()).toBe(true);
  });

  it('while a request is running a second Save is ignored', () => {
    const { api, component } = existing(['get_status']);
    component.startEditScopes();
    pick(component, 'create_payment_intent');
    component.keyBusy.set(true);
    component.saveScopes();
    expect(api.writes().length).toBe(0);
  });

  it('revoking the token while editing its scopes leaves the editor', () => {
    const { api, component } = existing(['get_status']);
    api.responses.set('post /key/revoke', { status: true, data: activeToken(['get_status'], { key_revoked_at: '2026-10-29T11:00:00.000Z' }) });
    component.startEditScopes();
    component.askRevoke();
    component.onConfirmed();
    expect(component.editingScopes()).toBe(false);
  });

  it('points out new tools the token does not cover, and stops once they are added', () => {
    const fresh = new Date().toISOString();
    const tools = TOOLS.map((t) => (t.name === 'refund_payment' ? { ...t, createdAt: fresh } : t));
    const { component } = existing(['get_status'], { tools });
    expect(component.newToolsAvailable().map((t) => t.name)).toEqual(['refund_payment']);
    expect(component.newToolNames()).toBe('Refund payment');
    component.startEditScopes();
    pick(component, 'refund_payment');
    component.saveScopes();
    component.onConfirmed();
    expect(component.newToolsAvailable()).toEqual([]);
  });
});

describe('McpAccessComponent: loading', () => {
  it('shows the error and offers a retry when the load fails', () => {
    const api = new FakeApi();
    api.failures.add('get ');
    const injector = Injector.create({
      providers: [
        { provide: ApiService, useValue: api },
        { provide: SimpleAccessService, useValue: { getData: () => of({ access: ['Edit'] }) } },
      ],
    });
    const component = runInInjectionContext(injector, () => new McpAccessComponent());
    component.merchantId = 'abc';
    component.ngOnInit();
    expect(component.isLoading()).toBe(false);
    expect(component.loadError()).toBe('boom');
    expect(component.data()).toBeNull();
  });

  it('offers no scopes until the MCP server has published its tools', () => {
    const { component } = setup(payload({ tools: [] }));
    expect(component.scopeGroups()).toEqual([]);
  });
});
