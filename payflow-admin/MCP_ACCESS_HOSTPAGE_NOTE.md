# MCP Access: Admin Panel Note for the Hosted-Page MCP Server

**Ref:** VTL-ENG-MCP-2026-001 | **Date:** 13 November 2026 | **Revision:** 2 (replaces the 3 November version) | **Classification:** Internal | **Admin panel branch:** `feature/stable-mcp`

---

## 1. In short

- The admin panel configures MCP access per merchant: an on/off switch and one access token with named scopes. Everything is written to the shared `mcpMerchantAccess` collection.
- **What changed since the 3 November note:**
  1. **IP whitelisting and spend limits are gone from the MCP tab and from `mcpMerchantAccess`.** MCP requests are expected to use the merchant's existing **Velocity & Monitoring** settings, so each setting has one home. The earlier instructions to read `ip_whitelist` and `limits` no longer apply.
  2. **The token can be shown, hidden and copied as often as needed.** The admin panel now keeps an encrypted copy of the token in `key_token_enc`. Only the admin panel opens it. The MCP server must not read it.
  3. **The scopes of an active token can be edited**, for example to add a tool that shipped later. The token itself does not change.
- **No change is needed for authentication.** The MCP server still looks the key up by `key_id`, compares `sha256(secret)` with `key_hash`, refuses a revoked key, and resolves tools from `enabled` and `tool_access`.
- **Needs work in the hosted-page repo:** applying the merchant's Velocity & Monitoring IP whitelist and transaction limits to MCP requests, and keeping the model copy identical (`key_name`, `key_token_enc`). Section 4 has the detail.
- The MCP server has not been started against these changes and no end-to-end run has been done. Section 6 gives the steps and the checks.

## 2. What the admin panel does

Where: Merchant Management, Edit Merchant, **MCP Access** (the last tab). There is no Save button; every action takes effect immediately.

| Feature | Behaviour | Stored in |
|---|---|---|
| MCP access switch | Master switch. Off means the merchant cannot use the MCP server. Turning it off keeps the scopes and the token. | `enabled` |
| Access token | Created like a GitHub personal access token: name, choose scopes, generate. One token per merchant. Regenerate keeps the name and scopes; Revoke kills it. | `key_id`, `key_hash`, `key_token_enc`, `key_issued_at`, `key_name`, `key_revoked_at` |
| Show, hide, copy | The token is masked by default. Show and Copy fetch it from the server on demand; Hide drops it from the page. A new token is shown straight after it is generated. Every view is recorded in Admin Logs as a "View" entry. Needs the Edit permission. | `key_token_enc` (admin panel only) |
| Scopes | One scope is one MCP tool (from `mcpTools`, ACTIVE and in code). Saving writes an explicit ALLOW for each chosen tool and an explicit DENY for every other tool, so a later change to a tool's default cannot widen the token. | `tool_access` |
| Edit scopes | Changes which tools the active token covers, on the same token. New tools are flagged "New", and a hint lists new tools the token does not cover. Adding a Write or Destructive tool asks for confirmation. A token must keep at least one scope. The name is fixed. | `tool_access` |
| Audit | Every change writes an Admin Logs entry under module "MCP Access" (who, what, before and after). The token is never logged. | Admin Logs |
| Safe concurrent edits | Writes are compare-and-set on `updatedAt` and `key_id`. A stale screen gets a 409 instead of overwriting. | - |
| Permission | Every write, and showing the token, needs the "Edit" permission on Merchant List, checked on the server. | - |

## 3. Data contract

Collection `mcpMerchantAccess`, one document per merchant, joined on `mid`. The admin panel writes it; the MCP server only reads it.

| Field | Type | What the MCP server does with it |
|---|---|---|
| `mid` | string | Joins `merchants.mid`. |
| `enabled` | boolean | Missing or false: deny everything. Unchanged rule. |
| `tool_access` | `[{ tool, access: ALLOW \| DENY }]` | Resolve per the existing effective-access rule (`toolPolicy`). Unchanged. |
| `key_id`, `key_hash` | string, string | Look up by `key_id`; compare `sha256(secret half)` with `key_hash`. Unchanged. |
| `key_revoked_at` | Date | Set means the key is dead. Unchanged. |
| `key_name`, `key_issued_at` | string, Date | Informational. The MCP server ignores them. |
| **`key_token_enc`** (new) | string | **Never read, write or log.** The full token, encrypted by the admin panel. Removed when the key is revoked; absent on keys issued before this change. |
| `updated_by`, `updatedAt`, `notes` | string, Date, string | Bookkeeping. Not needed for enforcement. |

Token format: `vmcp_<16 hex key_id>_<64 hex secret>`. It is sent as the `Authorization` bearer value and recognised by the `vmcp_` prefix (`isMerchantKey` in `mcp/merchantKey.js`).

**Security note.** Before this change only `sha256(secret)` was stored, so a database leak could not reveal a token. For tokens issued from now on, the token is also stored encrypted (AES-256, with the admin panel's `AES_SECRET`) so an admin can show it again. Anyone with read access to the database **and** that secret can recover a live token. Revoking a token deletes its encrypted copy. Keep `AES_SECRET` out of the MCP server's environment, and keep the MCP server's reads on explicit projections so the copy never leaves the database.

## 4. What the MCP server must change

### 4.1 Keep authentication as it is

- The existing projections (`'mid key_id key_hash key_revoked_at'` in `mcp/merchantKey.js`, `'mid enabled tool_access'` in `mcp/policyService.js`) already leave `key_token_enc` out. Keep them explicit. Never select the whole row, and never return or log one.
- Add `key_name` and `key_token_enc` to the hosted-page model copy (`mcp/lib/database/models/mcpMerchantAccess.js`) so the two copies of the schema stay identical. Do not add `ip_whitelist` or `limits`. A grep of the hosted-page `mcp/` folder on 3 November found neither field there.

### 4.2 Apply Velocity & Monitoring to MCP requests

The admin panel no longer stores MCP-specific IP or limit rules. Decide, in the hosted-page repo, how the merchant's existing Velocity & Monitoring settings apply to MCP traffic. Points to carry over from the earlier work:

- **IP whitelist.** The existing rule is `monitoring.whitelistipaddress`: Active entries are the allow-list, Inactive entries are blocked addresses, and no Active entries means no restriction. Do **not** reuse `isIPInWhitelist` from `src/middleware/intent.js` as it is: it compares octet by octet and rejects `10.0.0.250` inside `10.0.0.200` to `10.0.1.50`. Compare ranges as 32-bit numbers.
- **Caller address.** Use `req.ip`. `server.js` already does, through `sourceIpOf`. Never read the first `X-Forwarded-For` value; the caller controls it. Convert IPv4-mapped IPv6 (`::ffff:a.b.c.d`) to plain IPv4 first. An IPv6 caller cannot be listed, so it is refused once any Active entry exists.
- **Where.** After the key is verified and before any tool runs. Suggested refusal: the same generic 403 as a non-enrolled merchant, plus a DENIED row in `mcpAudit` that records the blocked address.
- **Transaction limits.** The MCP tools take amounts as whole numbers in minor units (paise, fils, cents): `5000000` for INR is INR 50,000.00. This note has not checked what unit the Velocity & Monitoring limits are stored in. Confirm it before comparing. If the MCP server keeps a daily total, update it atomically (parallel calls must not overspend) and share it across MCP instances.
- Recommendation: if a counter store is unavailable, refuse the payment rather than allow it.

### 4.3 Deployment setting

`MCP_TRUST_PROXY` (default `false`, trust nothing) must equal the real number of reverse-proxy hops in front of the MCP server. Behind a load balancer with the default, `req.ip` is the balancer's address and every IP check is wrong. With too high a value, callers can spoof their address.

### 4.4 Freshness of changes

The merchant policy is cached for `MCP_POLICY_CACHE_TTL_MS` (default 30000 ms). A switch change or a scope edit made in the admin panel can take up to 30 seconds to apply. The panel tells operators the same.

## 5. Validation the panel already applies

Shapes in the collection can be trusted, but the database is shared, so validate defensively and refuse anything malformed.

| Setting | Rule |
|---|---|
| Token | Name 1 to 60 characters, no control characters. Scopes: at least one, each an ACTIVE tool in code, no duplicates. |
| Edit scopes | Same scope rules. Needs an active token and MCP access switched on. Refused if the token or the access list changed since the screen loaded. |
| Show token | Needs the Edit permission and a stored copy. The copy is opened only if it matches the stored hash, so what is shown is exactly what authenticates. Refused for a revoked token. |
| Tool list | Only tools the MCP server has registered (`mcpTools.in_code`) are offered. Overrides for retired tools are dropped on the next save. |

## 6. How to use it and test it

### Set up

1. Point the admin panel (`server/.env`) and the MCP server (`mcp/.env`, `SIT_DB_*`) at the **same database**. Do not paste credentials into tickets or chat.
2. Start the MCP server once (`npm run start:dev` in `mcp/`). It syncs its tool catalogue into `mcpTools`; until then the Scopes list in the admin panel is empty.
3. Start the admin panel and open Merchant Management, Edit Merchant, **MCP Access** for a merchant that has a MID.

### Configure a merchant

1. Turn **MCP access** on.
2. Under **Generate New Token**, enter a name, tick the scopes, generate. The token appears in the Access Token card.
3. Use **Show**, **Hide** and **Copy Token** whenever the token is needed. Tokens created before this change cannot be shown; **Regenerate** them once.
4. When the MCP server ships a new tool, restart it so it appears, then open the token and use **Edit Scopes**. Tick the tool and save. The token does not change.
5. Call the MCP server with `Authorization: Bearer vmcp_...`. Headers and tool calls are otherwise as in `docs/MCP_USAGE.md`.

### Checks for the MCP server work

| Case | Expected |
|---|---|
| No record, or `enabled: false` | 403, generic message. |
| Revoked key; wrong secret; unknown `key_id` | Rejected. |
| Tool not in the token's scopes | Not listed, not callable. |
| Scope added with Edit Scopes | Callable within the policy cache TTL, with the same token. |
| Scope removed with Edit Scopes | Not callable within the policy cache TTL. |
| Token regenerated | Old token rejected, new token works. |
| Velocity & Monitoring: one Active IP entry, caller outside it | Refused, with a DENIED audit row (once wired). |
| Range `10.0.0.200` to `10.0.1.50`, caller `10.0.0.250` | Allowed (numeric compare). |
| Caller `::ffff:1.2.3.4`, entry `1.2.3.4` Active | Allowed. A true IPv6 caller with any Active entry: refused. |
| Amount above a merchant limit, in the right unit | Refused (once wired). |

## 7. Status

| Area | State |
|---|---|
| Admin panel | Built and tested. Server tests: 634 pass, 1 failing test unrelated to MCP (`ga4-tags`, failing before this work). 131 MCP tab specs pass. Angular compile and development build pass. |
| Hosted-page changes | **Not started:** model mirror, applying Velocity & Monitoring to MCP requests. |
| End-to-end run | **Not done:** the MCP server has not been run against these changes. |
| Git | The changes are not committed or pushed. |

## 8. Decisions for the hosted-page side

- Which Velocity & Monitoring rules apply to MCP requests: IP whitelist, transaction limits, or both.
- The unit and the "day" of the existing transaction limits, so MCP amounts compare like with like.
- Where a shared counter lives, so every MCP instance sees the same total.

## Appendix: admin panel endpoints

For reference. The MCP server never calls these. All writes, and showing the token, require the Edit permission on Merchant List.

| Method | Path (under the merchant API) | Purpose |
|---|---|---|
| GET | `/mcp-access/byid/:id` | Read config, tool catalogue, token status (never the hash or the stored copy). |
| PUT | `/mcp-access/byid/:id` | Switch access on or off. |
| POST | `/mcp-access/byid/:id/key` | Generate a token (name + scopes) or regenerate the active one. Returns the token. |
| POST | `/mcp-access/byid/:id/key/reveal` | Show the active token again. Audited, not cached or logged. |
| PUT | `/mcp-access/byid/:id/key/scopes` | Change the scopes of the active token. The token does not change. |
| POST | `/mcp-access/byid/:id/key/revoke` | Revoke the active token and delete its encrypted copy. |

---

*Internal — Vernost Tech Ventures Pvt. Ltd. | VTL-ENG-MCP-2026-001*
