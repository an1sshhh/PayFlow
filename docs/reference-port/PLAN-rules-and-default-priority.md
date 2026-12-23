# Plan: merchant Webhooks and Smart Routing tabs (rules + default manual priority)

Session 6, 2026-12-20. Status: built (PROGRESS.md, session 6b).

## 1. What the user asked for

- Webhooks tab: remove **Send Custom Webhook**.
- Smart Routing tab: keep **only the rules, the rule engine, and a default manual priority** that
  is used when no rule matches or no rule is configured. Remove **Post Pay Rule**, the routing
  **email notifications**, **Today's Acquirer Stats** and the **Auto Routing / Priority Mode**
  (strategy and weights).

## 2. How routing works today (`vpay2/src/modules/routing/engine.js` 78-88)

The strategy of a payment is taken from, in order:

1. the payment request's `routing.strategy` (REQUEST_OVERRIDE);
2. the matching rule's `strategy` (RULE);
3. the merchant's `settings.routing.defaultStrategy` (MERCHANT_DEFAULT; model default SUCCESS_RATE);
4. `config.routing.defaultStrategy` (PLATFORM_DEFAULT; `ROUTING_DEFAULT_STRATEGY`, SUCCESS_RATE).

So today a merchant without a matching rule is routed by **success rate**, not by its acquirer
priority. `PRIORITY` already exists: it orders by the rule's `preferredGateways`, then by the
merchant's acquirer `priority` (Acquirers tab).

Rules made on the merchant tab are already `PRIORITY` with one forced acquirer. The PayFlow-only
page Configurations > Routing Rules can also create SUCCESS_RATE / LOWEST_COST / WEIGHTED rules.
Configurations > Merchant Configuration also edits `defaultStrategy` and `weights`.

## 3. Proposed change

**API**
- Steps 3 and 4 become fixed: with no matching rule, the strategy is always `PRIORITY` (the
  merchant's acquirer priority). New source value `MERCHANT_PRIORITY` replaces `MERCHANT_DEFAULT`
  and `PLATFORM_DEFAULT` in new decisions (stored decisions keep their old value).
- Remove `settings.routing.defaultStrategy` and `settings.routing.weights` (model, Joi schema,
  OpenAPI, CONTRACT). A boot migration `$unset`s them, the same as `routing.enabledGateways`.
  A PUT that still sends them gets 400 (unknown field).
- Remove `ROUTING_DEFAULT_STRATEGY` from `config.js` and `.env.example`.
- `fallbackEnabled` and `maxAttempts` stay: on failure, the next acquirer in priority order is
  tried.
- Tests: no rule -> PRIORITY order by acquirer priority, whatever the gateways' success rates;
  a matching rule still wins.

**Panel**
- Webhooks tab: remove the Send Custom Webhook switch and its planned calls.
- Smart Routing tab:
  - Keep the Routing Rules List and the rule editor unchanged.
  - Replace the Auto Routing card with a **Default Priority** card: the merchant's active
    acquirers in priority order (read from `GET /core/merchants/:id/acquirers`, edited on the
    Acquirers tab), with the line "Used when no rule matches", plus Automatic fallback and Attempts
    per payment.
  - Delete Post Pay Rule, `routing-insights/` (notifications and stats) and the strategy / weights
    controls.
- Configurations > Merchant Configuration: remove the default strategy and weights fields.
- The pending-API banner leaves both tabs (nothing on them waits on an API any more).

## 4. Decisions for the user

1. Rule strategies: should rules keep SUCCESS_RATE / LOWEST_COST / WEIGHTED (Configurations >
   Routing Rules), or become manual only (`PRIORITY` with forced / preferred / blocked acquirers)?
2. The merchant API's per-payment override `routing.strategy`: keep it, or remove it?
3. Automatic fallback and Attempts per payment: keep them on the Default Priority card?

## 5. Decisions (user, 2026-12-20)

1. Rules are **manual only**: every rule is `PRIORITY` (forced / preferred / blocked acquirers).
   SUCCESS_RATE, LOWEST_COST and WEIGHTED are removed from the engine, the rule API and the panel.
   A boot migration sets `strategy: PRIORITY` on existing rules and unsets `weights`.
2. The payment request's `routing.strategy` is **removed** (400 when sent); the simulator loses
   its strategy override as well. `routing.preferredGateway` and `routing.excludeGateways` stay
   (not asked).
3. **Automatic fallback** and **Attempts per payment** stay, on the Default Priority card.

Consequences:
- `RoutingSource` for new decisions: `RULE` or `MERCHANT_PRIORITY`. Stored decisions keep their
  old strings; the panel shows unknown values as they are.
- Gateway metrics keep being collected: health, the circuit breaker and the Acquirer
  Configuration Performance tab use them. Candidate reasons still list success rate, fee and
  latency as information; they no longer change the order.
- The order is strictly the priority position. A DEGRADED gateway's score penalty no longer
  reorders candidates (it could before: score x `degradedPenalty`). DOWN gateways and open circuits
  are still rejected, and circuit probes still go after the healthy gateways.
