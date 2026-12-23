# Plan: acquirer services and payment methods (MOP)

Status: approved on 2026-12-18 with the user's decisions below; done and verified (see PROGRESS.md, session 3c). Based on a read of the reference admin panel, its server, its
hosted payment page, and PayFlow's API and panel today.

## What the reference does

- **Masters** (Masters > Payment Methods): flat lists of debit cards and credit cards (by
  network), UPI apps, banks and wallets. Each has a code, name, logo and status. There is also a
  BIN mapping list (country, bank, card type, BIN range) and a read-only BIN list.
- **Acquirer services** (Acquirer Configuration):
  - Basic Information switches each service on: credit cards, debit cards, UPI, wallets, net
    banking.
  - Services Mapping ticks the individual banks and wallets.
  - MOP Settings gives the acquirer's own code (`mopcode`) for each bank and wallet.
  - When an acquirer is loaded, the server merges every active master into it, so new banks
    appear ticked.
- **Merchant services** (Merchant > Bank Services): switches per service, and checkboxes per
  bank and wallet.
- **At payment time** almost none of this is enforced:
  - The acquirer is picked by the merchant's priority, not by method.
  - The acquirer MOP codes are never read.
  - Turning every service off for a merchant does not block payments.
  - The BIN mapping master is never read.

## PayFlow today

- Methods are a fixed list: card, upi, netbanking, wallet, plus card networks. There are no
  masters, no BIN table, no per-bank or per-wallet support on a gateway, and no per-merchant
  method switches.
- A gateway has `supportedMethods`, a fee per method and limits. Routing refuses a method the
  gateway doesn't support.
- A payment's `bankCode` and `walletProvider` are free text.
- The hosted checkout opens Razorpay Checkout with no method restriction. The method actually
  paid is never checked.

## Proposal

1. **Masters** at `/core/payment-methods/:kind`, where kind is `cards`, `upi`, `banks`, `wallets`
   or `bins`:
   - Fields: code, name, logo, active. Cards also have a card type (credit or debit) and a
     network. Banks have a "popular" flag.
   - BIN mapping adds CSV upload.
   - No hard delete: an entry is deactivated instead. Codes are unique per kind.
   - Seeded at boot with the common Indian banks, wallets, UPI apps and card networks. Insert
     only; admin edits are never overwritten.
   - The 4 top-level methods (card, upi, netbanking, wallet) stay as they are, because fees,
     routing rules and metrics use them.
2. **Acquirer services**, on the gateway (one setup per integration):
   - Per service: on or off.
   - Per bank and wallet: ticked or not, plus the acquirer's own code and a description.
   - `GET/PUT /core/gateways/:code/services`. The GET merges active masters in, so new banks
     appear ticked, as in the reference.
   - `supportedMethods` is derived from it, so routing keeps working as today.
   - If the acquirer's own code is left blank, the master code is used.
   - The Basic Information, Services Mapping and MOP Settings tabs use this.
3. **Merchant payment methods** (Bank Services):
   - `GET/PUT /core/merchants/:id/payment-methods` stores
     `{ card, upi, netbanking: { enabled, banks: 'all' | [codes] }, wallet: { enabled, wallets: 'all' | [codes] } }`.
   - Existing merchants default to everything on, so nothing changes today.
   - Merchant Acquirer Copy copies it too.
4. **At payment time** (the reference does not enforce this; decision 1 below):
   - Creating a payment with a method, bank or wallet that is off for the merchant, or inactive
     in the masters, gives `422 METHOD_NOT_ENABLED`.
   - Routing skips a gateway that doesn't carry the requested bank or wallet. The new rejection
     reason shows in the Routing Simulator.
   - `bankCode` and `walletProvider` are checked against the masters instead of free text.
5. **Hosted checkout** (decision 2 below):
   - Razorpay Checkout is opened with only the methods allowed for this payment: what the
     merchant has enabled, what the acquirer has selected, and, if the payment declared a method,
     only that method.
   - Master codes are translated to the acquirer's own codes.
   - The method actually paid is recorded on the payment. If it differs from the declared one,
     the outcome is kept and an event is logged.
6. **BINs:** data only (mapping CRUD, CSV upload, and the BIN list). No BIN-based routing,
   because PayFlow never sees the card number: card entry happens inside the acquirer's checkout.
7. **Not ported:** pay-out services (NEFT, IMPS, RTGS), the INDIA-only checkbox gate, and several
   acquirer setups per integration.

## Decisions (user, 2026-12-18)

1. **Merchant methods are stored only, like the reference.**
   - No `422 METHOD_NOT_ENABLED` at payment creation.
   - No routing rejection by bank or wallet.
   - `bankCode` and `walletProvider` stay free text.
   - Point 4 above is therefore dropped. The merchant's switches are used only to narrow the
     hosted checkout (point 5).
2. **Razorpay Checkout is restricted** to the methods allowed for the payment: merchant enabled,
   acquirer selected, and the declared method if there is one.
   - If that leaves nothing, the checkout is not restricted. A warning and an event are logged,
     so a payment is never blocked by this.
   - The paid method is recorded. A mismatch is logged, and the outcome is kept.
