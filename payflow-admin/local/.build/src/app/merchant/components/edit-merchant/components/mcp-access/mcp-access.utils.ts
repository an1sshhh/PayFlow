/**
 * Pure helpers for the MCP Access tab. No Angular, no HTTP, so the rules can be unit-tested on their own.
 *
 * The tab works like creating a personal access token: allow it, name the token, choose its scopes
 * (one scope per MCP tool), generate. `resolveEffectiveAccess` mirrors the MCP server's own rule
 * (handoff §5, `mcp/toolPolicy.js` in the hosted-page repo) and the server copy in
 * `server/utils/mcp-policy.js`. Keep the three in step.
 */

export type McpRisk = 'READ' | 'WRITE' | 'DESTRUCTIVE';
export type McpToolStatus = 'ACTIVE' | 'DISABLED';
export type McpAccess = 'ALLOW' | 'DENY';
/** A stored per-tool decision, or INHERIT for "no entry" (never stored). */
export type McpChoice = McpAccess | 'INHERIT';

export interface McpTool {
  name: string;
  title: string;
  description: string;
  group: string;
  risk: McpRisk;
  mutating: boolean;
  status: McpToolStatus;
  default_access: McpAccess;
  createdAt?: string;
  last_synced_at?: string;
}

export interface McpToolAccessEntry {
  tool: string;
  access: McpAccess;
}

export interface McpAccessData {
  mid: string;
  exists: boolean;
  enabled: boolean;
  notes: string;
  updated_by: string;
  updatedAt: string | null;
  tool_access: McpToolAccessEntry[];
  retired_overrides: string[];
  tools: McpTool[];
  /** Names of the tools this merchant can use as SAVED: the scopes its token has. */
  allowed_tools: string[];
  // The merchant's MCP token. The server never sends the hash or the stored copy of the token. The full token
  // arrives only in the response that generates or regenerates it (McpKeyResult.token), or when it is shown again.
  has_key: boolean;
  /** True while the active token has a stored copy, so it can be shown and copied. Older tokens must be regenerated. */
  can_reveal: boolean;
  key_id: string | null;
  key_name: string | null;
  key_issued_at: string | null;
  key_revoked_at: string | null;
  key_issued_by: string | null;
}

/** Response of generating or regenerating a token: the usual state plus the new token. */
export type McpKeyResult = McpAccessData & { token?: string };

export type McpKeyState = 'NONE' | 'ACTIVE' | 'REVOKED';

export type EffectiveSource =
  | 'NOT_ENROLLED'
  | 'GLOBALLY_DISABLED'
  | 'OVERRIDE_ALLOW'
  | 'OVERRIDE_DENY'
  | 'DEFAULT_ALLOW'
  | 'DEFAULT_DENY';

export interface EffectiveAccess {
  allowed: boolean;
  source: EffectiveSource;
  /** Operator-facing reason, using the labels suggested in the handoff. */
  label: string;
}

export interface ToolGroup {
  group: string;
  tools: McpTool[];
}

export type ChoiceMap = Record<string, McpChoice>;

/** Longest token name. Mirrors the server (server/utils/mcp-token.js). */
export const MAX_TOKEN_NAME_LENGTH = 60;

const SOURCE_LABELS: Record<EffectiveSource, string> = {
  NOT_ENROLLED: 'Not enrolled',
  GLOBALLY_DISABLED: 'Globally disabled',
  OVERRIDE_ALLOW: 'Override: allow',
  OVERRIDE_DENY: 'Override: deny',
  DEFAULT_ALLOW: 'Default (allow)',
  DEFAULT_DENY: 'Default (deny)',
};

const NEW_TOOL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const result = (allowed: boolean, source: EffectiveSource): EffectiveAccess =>
  ({ allowed, source, label: SOURCE_LABELS[source] });

/** What a merchant effectively gets for one tool. */
export function resolveEffectiveAccess(enabled: boolean, tool: McpTool, choice: McpChoice): EffectiveAccess {
  if (!enabled) return result(false, 'NOT_ENROLLED');
  if (tool.status !== 'ACTIVE') return result(false, 'GLOBALLY_DISABLED');
  if (choice === 'ALLOW') return result(true, 'OVERRIDE_ALLOW');
  if (choice === 'DENY') return result(false, 'OVERRIDE_DENY');
  return tool.default_access === 'ALLOW' ? result(true, 'DEFAULT_ALLOW') : result(false, 'DEFAULT_DENY');
}

/** The choice for every tool in the catalogue, taken from the stored entries. */
export function toChoiceMap(tools: McpTool[], overrides: McpToolAccessEntry[]): ChoiceMap {
  const stored = new Map(overrides.map((entry) => [entry.tool, entry.access]));
  const choices: ChoiceMap = {};
  for (const tool of tools) {
    choices[tool.name] = stored.get(tool.name) ?? 'INHERIT';
  }
  return choices;
}

/** Groups in catalogue order (the server sorts by group, then name). */
export function groupTools(tools: McpTool[]): ToolGroup[] {
  const groups: ToolGroup[] = [];
  const byName = new Map<string, ToolGroup>();
  for (const tool of tools) {
    const key = tool.group || 'other';
    let entry = byName.get(key);
    if (!entry) {
      entry = { group: key, tools: [] };
      byName.set(key, entry);
      groups.push(entry);
    }
    entry.tools.push(tool);
  }
  return groups;
}

/**
 * The scopes a token has as saved: the tools its access list lets through, whether or not the
 * merchant is switched on right now. This is what the scope picker is pre-filled with when editing.
 */
export function savedScopes(tools: McpTool[], toolAccess: McpToolAccessEntry[]): string[] {
  const choices = toChoiceMap(tools, toolAccess);
  return tools.filter((tool) => resolveEffectiveAccess(true, tool, choices[tool.name]).allowed).map((tool) => tool.name);
}

/** The chosen scopes that can change state (WRITE or DESTRUCTIVE): the ones to confirm before generating. */
export function riskyScopes(tools: McpTool[], selected: Iterable<string>): McpTool[] {
  const chosen = new Set(selected);
  return tools.filter((tool) => chosen.has(tool.name) && tool.risk !== 'READ');
}

/**
 * An access list that lets nothing through: DENY for every tool. Switching a merchant on before it has a
 * token saves this, so "allowed to create a token" never quietly opens the tools that are on by default.
 * The scopes only arrive with the token (see mcp-token.js on the server).
 */
export function allDenyAccess(tools: McpTool[]): McpToolAccessEntry[] {
  return tools.map((tool) => ({ tool: tool.name, access: 'DENY' as const }));
}

/**
 * Tools that would newly become usable by switching the merchant on, with the scopes already saved,
 * that can change state. Switching on re-activates them, so it needs the same explicit yes.
 */
export function findNewGrants(
  tools: McpTool[],
  before: { enabled: boolean; choices: ChoiceMap },
  after: { enabled: boolean; choices: ChoiceMap }
): McpTool[] {
  return tools.filter((tool) => {
    if (tool.risk === 'READ') return false;
    const wasAllowed = resolveEffectiveAccess(before.enabled, tool, before.choices[tool.name] ?? 'INHERIT').allowed;
    const isAllowed = resolveEffectiveAccess(after.enabled, tool, after.choices[tool.name] ?? 'INHERIT').allowed;
    return isAllowed && !wasAllowed;
  });
}

/** True when the tool was first seen within the last 7 days: how operators notice a newly shipped tool. */
export function isNewTool(tool: McpTool, now: number = Date.now()): boolean {
  if (!tool.createdAt) return false;
  const created = new Date(tool.createdAt).getTime();
  return !Number.isNaN(created) && now - created >= 0 && now - created <= NEW_TOOL_WINDOW_MS;
}

export function getKeyState(data: Pick<McpAccessData, 'has_key' | 'key_revoked_at'> | null): McpKeyState {
  if (!data?.has_key) return 'NONE';
  return data.key_revoked_at ? 'REVOKED' : 'ACTIVE';
}

/** How a token is shown on screen: the public id, never the secret. */
export function maskKey(keyId: string | null): string {
  return keyId ? `vmcp_${keyId}_••••••••` : '';
}

export interface TokenFormInput {
  hasMid: boolean;
  /** The "allow" switch as it is on screen right now. */
  enabled: boolean;
  name: string;
  scopeCount: number;
}

/**
 * Why the token form cannot be submitted yet, or null when it can. The order is the order the form is
 * filled in: allowed, name, scopes. The server enforces the same rules, so this only guides.
 */
export function getTokenFormBlocker(input: TokenFormInput): string | null {
  if (!input.hasMid) return 'Assign a MID before creating a token.';
  if (!input.enabled) return 'Turn on MCP access above to create a token.';
  const name = input.name.replace(/\s+/g, ' ').trim();
  if (!name) return 'Enter a token name.';
  if (name.length > MAX_TOKEN_NAME_LENGTH) return `The token name cannot be longer than ${MAX_TOKEN_NAME_LENGTH} characters.`;
  if (input.scopeCount === 0) return 'Select at least one scope.';
  return null;
}

export interface RegenerateInput {
  hasMid: boolean;
  /** The "allow" switch as it is on screen right now. */
  enabled: boolean;
  /** The switch as saved. A token is regenerated against the saved state, which lags the screen only while a change is being saved. */
  savedEnabled: boolean;
  savedScopeCount: number;
}

/** Why the active token cannot be regenerated right now, or null when it can. */
export function getRegenerateBlocker(input: RegenerateInput): string | null {
  if (!input.hasMid) return 'Assign a MID first.';
  if (!input.enabled) return 'Turn on MCP access to regenerate the token.';
  if (!input.savedEnabled) return 'MCP access is still being switched on. Try again in a moment.';
  if (input.savedScopeCount === 0) return 'This token has no scopes. Edit its scopes first.';
  return null;
}

export interface RevealInput {
  /** The user may edit merchants. Showing the token needs the same permission as generating it. */
  canEdit: boolean;
  /** The server keeps a copy of the active token that can be shown. */
  canReveal: boolean;
}

/** Why the active token cannot be shown or copied, or null when it can. */
export function getRevealBlocker(input: RevealInput): string | null {
  if (!input.canEdit) return 'You need the Edit permission to show or copy the token.';
  if (!input.canReveal) return 'This token was created before tokens could be shown again. Regenerate it to get a token you can show and copy.';
  return null;
}

export interface ScopesInput {
  /** The "allow" switch as it is on screen right now. */
  enabled: boolean;
  selected: Iterable<string>;
  /** The scopes the token has as saved. */
  saved: string[];
}

/** Why the edited scopes of the active token cannot be saved yet, or null when they can. The server enforces the same rules. */
export function getScopesBlocker(input: ScopesInput): string | null {
  if (!input.enabled) return 'Turn on MCP access to change the scopes.';
  const selected = new Set(input.selected);
  if (selected.size === 0) return 'Select at least one scope.';
  const same = selected.size === input.saved.length && input.saved.every((name) => selected.has(name));
  if (same) return 'No changes to save.';
  return null;
}

/** Tools first seen this week that the token does not cover yet: the ones an operator is likely to want to add. */
export function newToolsToAdd(tools: McpTool[], covered: Iterable<string>, now: number = Date.now()): McpTool[] {
  const has = new Set(covered);
  return tools.filter((tool) => tool.status === 'ACTIVE' && isNewTool(tool, now) && !has.has(tool.name));
}
