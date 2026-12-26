# PayFlow Card Vault & Tokenization — System Design

**Status:** Design proposal (nothing built yet)
**Audience:** Engineers who know how to code but are new to payments and cryptography
**Goal:** Design a card vault and tokenization service at the level Stripe, Razorpay, Juspay and card networks run, and explain _why_ every piece exists

---

## Part 0 — How to read this document

This doc is written to teach, not just to specify. It goes in this order:

| Part | What it covers                                            | Read it when                          |
| ---- | --------------------------------------------------------- | ------------------------------------- |
| 1    | Payments vocabulary — what card data actually is          | First. Everything else depends on it  |
| 2    | What a "vault" and a "token" really are                   | Before any design discussion          |
| 3    | Threat model — who we are defending against               | Before making security decisions      |
| 4    | Key management — the heart of the whole system            | This is the part most teams get wrong |
| 5    | The search problem — finding a card without decrypting it | When you design the dedupe logic      |
| 6    | System architecture — the components                      | When you start planning services      |
| 7    | Network and deployment — the CDE                          | When you plan infrastructure          |
| 8    | Data model                                                | When you write migrations             |
| 9    | API contracts                                             | When you write the service            |
| 10   | End-to-end flows                                          | When you wire it into PayFlow           |
| 11   | Collecting the card in the browser safely                 | When you rebuild the checkout page    |
| 12   | Scale and performance                                     | When you size infrastructure          |
| 13   | Audit, monitoring, alerting                               | Before your first audit               |
| 14   | PCI DSS mapping                                           | When the assessor arrives             |
| 15   | Failure modes and disaster recovery                       | Before go-live                        |
| 16   | Migrating off the current card token tables               | When you plan the cutover             |
| 17   | Build roadmap                                             | For planning sprints                  |
| 18   | Glossary                                                  | Any time a term confuses you          |

If a term is unfamiliar, jump to Part 18 first.

---

## Part 1 — Payments 101: what card data actually is

### The pieces of a card

When a customer types their card into a checkout page, they give you several distinct things. They are **not** equally sensitive, and the rules about each are different.

```
   ┌───────────────────────────────────────┐
   │  VISA                                 │
   │                                       │
   │  4111 1111 1111 1111    ← PAN         │
   │  ▲▲▲▲▲▲▲▲         ▲▲▲▲                │
   │  BIN (first 8)    last 4              │
   │                                       │
   │  VALID THRU  12/28      ← expiry      │
   │  JOHN SMITH             ← cardholder  │
   │                              name     │
   │                    123  ← CVV (back)  │
   └───────────────────────────────────────┘
```

| Piece                       | Real name                                  | What it is                                                                     | Can you store it?                                                 |
| --------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `4111111111111111`          | **PAN** (Primary Account Number)           | The card number. 13–19 digits                                                  | **Yes — but only encrypted or hashed.** Never in plain text       |
| `41111111`                  | **BIN / IIN** (Bank Identification Number) | First 6–8 digits. Identifies the issuing bank, card scheme, card type, country | **Yes, freely.** Not sensitive on its own                         |
| `1111`                      | **Last four**                              | Last 4 digits                                                                  | **Yes, freely.** Used to show the customer which card it is       |
| `12/28`                     | **Expiry date**                            | When the card stops working                                                    | **Yes** — sensitive, but allowed to be stored (encrypt it anyway) |
| `JOHN SMITH`                | **Cardholder name**                        | Name embossed on the card                                                      | **Yes** — it is PII, so encrypt it                                |
| `123`                       | **CVV / CVV2 / CVC2 / CID**                | 3–4 digit security code                                                        | **NEVER. Not even encrypted.** This is the hard rule              |
| magnetic stripe / chip data | **Track 1 / Track 2 data**                 | Full magnetic stripe contents                                                  | **NEVER**                                                         |
| PIN / PIN block             |                                            | The customer's PIN                                                             | **NEVER**                                                         |

### The one rule you must never break

PCI DSS calls CVV, track data and PIN **Sensitive Authentication Data (SAD)**.

> **SAD must not be stored after authorisation completes. Ever. Encryption does not make it OK.**

You may hold CVV in memory for the few hundred milliseconds it takes to send it to the acquirer. After that it must be gone. It must never be written to a database, a log file, a cache, a message queue, a crash dump, or an APM trace.

This is not a "best practice" you can negotiate. Storing CVV is the single fastest way to fail an audit and lose your ability to process cards.

**Why does this rule exist?** The PAN alone is not enough to make a fraudulent online purchase — most gateways require the CVV too. So the industry deliberately splits the card into "the part that can be stored" and "the part that proves the human has the physical card in their hand." If one database leak gave attackers both, card-not-present fraud would be trivial. Keeping CVV unstored means a vault breach leaks a _less useful_ asset.

### What "masked PAN" means

When you show a card back to a customer or a support agent, you show a **masked** version:

```
Full PAN:   4111 1111 1111 1111
Masked:     411111 ****** 1111       ← first 6 + last 4  (the default)
Masked:     41111111 **** 1111       ← first 8 + last 4  (only if you genuinely need the 8-digit BIN,
                                        and you have documented why)
```

PCI DSS says first six and last four is the **maximum** you may display. Anything more needs a documented business justification and must be restricted to people whose job requires it.

### Who is who in a card transaction

You need these five roles clear in your head, because the vault design depends on them.

```
   ┌──────────┐   card details    ┌──────────┐   auth request   ┌──────────┐
   │ Customer │ ────────────────▶ │  PayFlow   │ ───────────────▶ │ Acquirer │
   │(cardholder)                  │(gateway) │                  │  (bank)  │
   └──────────┘                   └──────────┘                  └────┬─────┘
                                                                     │
                                                                     ▼
                                                              ┌─────────────┐
                                                              │  Card       │
                                                              │  Network    │
                                                              │(Visa/MC)    │
                                                              └──────┬──────┘
                                                                     │
                                                                     ▼
                                                              ┌─────────────┐
                                                              │  Issuer     │
                                                              │(customer's  │
                                                              │  bank)      │
                                                              └─────────────┘
```

| Role              | Who                                                | What they do                                       |
| ----------------- | -------------------------------------------------- | -------------------------------------------------- |
| **Cardholder**    | The customer                                       | Owns the card                                      |
| **Merchant**      | PayFlow's client                                     | Sells something                                    |
| **Gateway / PSP** | **PayFlow — this is us**                             | Collects card data, routes to an acquirer          |
| **Acquirer**      | The merchant's bank (Ngenius, Razorpay, HyperPay…) | Submits the transaction to the network             |
| **Card Network**  | Visa, Mastercard, Amex, RuPay                      | Routes between acquirer and issuer, sets the rules |
| **Issuer**        | The customer's bank                                | Approves or declines, holds the money              |

Because PayFlow touches raw PAN, PayFlow is in scope for PCI DSS as a **Service Provider**. That is a stricter category than a merchant. It means annual on-site assessment by a QSA, quarterly network scans, and segmentation testing every six months.

### The CDE — the most important term in this doc

**CDE = Cardholder Data Environment.** It is every system that stores, processes or transmits cardholder data, _plus_ every system that can reach those systems.

That last clause is what kills people. If your main Express app can open a TCP connection to the vault database, your main Express app is in the CDE. If your CI runner can deploy to the vault, your CI runner is in the CDE. If a developer's laptop can SSH into the vault host, that laptop is in the CDE.

The entire architecture in this document exists to make the CDE **as small as humanly possible**. Small CDE = cheaper audit, smaller blast radius, faster shipping on everything outside it.

```
   ┌───────────────────────────────────────────────────────────┐
   │  OUT OF SCOPE (most of PayFlow)                             │
   │                                                           │
   │  Express app, order service, reporting, admin UI,         │
   │  merchant dashboard, MongoDB (orders)                     │
   │                                                           │
   │  Sees only: tokens, BIN, last4, scheme                    │
   │  Never sees: PAN, CVV, encryption keys                    │
   │                                                           │
   │        │                                                  │
   │        │ mTLS, token-in / token-out only                  │
   └────────┼──────────────────────────────────────────────────┘
            │
   ┌────────▼──────────────────────────────────────────────────┐
   │  ██  CDE — CARD VAULT (isolated)  ██                      │
   │                                                           │
   │  Vault API · Crypto Service · Vault DB · HSM/KMS          │
   │  Separate VPC · separate cloud account · no internet in   │
   │                                                           │
   │  This is the only place plain PAN ever exists,            │
   │  and only in memory, never on disk.                       │
   └───────────────────────────────────────────────────────────┘
```

---

## Part 2 — What a vault and a token actually are

### The vault

A **card vault** is a small, heavily isolated service whose only job is:

1. Accept a card number
2. Encrypt it and store the ciphertext
3. Hand back a meaningless reference string — the **token**
4. Later, when a legitimate caller asks, use the card to make a payment

That is it. It does not know about orders, merchants' business logic, points, refunds or reporting. A vault that grows features grows attack surface. Keep it boring.

### The token

A **token** is a random string that stands in for the card number. It carries no mathematical relationship to the PAN — you cannot reverse it, brute-force it, or derive anything from it. The only way to get from token back to card is to ask the vault, and the vault will only answer to a caller it trusts.

```
   PAN:    4111 1111 1111 1111       ← secret, regulated, dangerous
   Token:  tok_live_9fK2mQ7xR4nB8vT  ← safe to store anywhere, log, put in a URL
```

**Why this is such a big deal:** once your main application only ever handles tokens, the main application is no longer holding cardholder data. It falls out of PCI scope. You have taken a 300-page compliance problem and squeezed it into one small service. This is called **scope reduction** and it is the entire commercial reason vaults exist.

### Three kinds of token — pick deliberately

| Kind                                   | What it looks like                           | Reversible?                     | Use it for                                                                         |
| -------------------------------------- | -------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------- |
| **Random token** (what we will build)  | `tok_live_9fK2mQ7xR4nB8vT`                   | Yes, only inside the vault      | Card-on-file, repeat payments. **Our primary design**                              |
| **Format-Preserving Encryption (FPE)** | `4111119983331111` — looks like a card       | Yes, with the key               | Legacy systems whose database columns demand 16 digits. Avoid unless forced        |
| **Network token** (EMVCo)              | A real-looking PAN issued by Visa/Mastercard | Only the network can reverse it | Card-on-file where the network provides it. **Strongly preferred where available** |

A note on FPE: it uses NIST-approved modes AES-FF1 or AES-FF3-1. It is genuinely useful when a downstream system has a `CHAR(16)` column you cannot change. But it means your token _looks_ like a card number, which confuses humans and tooling into treating it as one. If you use FPE, always generate tokens under a non-routable BIN so the token can never accidentally be submitted to a network as a real card. Our design uses random tokens; FPE is noted here only so you know what it is.

### Network tokens — why the big players lean on these

Visa (VTS), Mastercard (MDES) and Amex run **Token Service Providers**. You send them a PAN once, they give you a **DPAN** (a token PAN) that you use for all future transactions. Benefits:

- **Automatic lifecycle.** Customer's card gets reissued after expiry or loss? The network updates the DPAN behind the scenes. Your saved card keeps working. This alone kills a large chunk of involuntary churn for subscription merchants.
- **Higher approval rates.** Issuers see network tokens as lower risk, typically a few percentage points better on auth rate.
- **Domain restriction.** A DPAN can be locked to one merchant. Stolen, it is useless elsewhere.
- **Cryptogram per transaction.** Each use carries a one-time cryptogram (TAVV), so a replayed DPAN fails.

**Regulatory point you must not miss:** in India, the RBI Card-on-File Tokenisation mandate means payment aggregators and gateways are **not permitted** to store customer card numbers at all. Only issuers and card networks may. If PayFlow processes Indian card-on-file transactions, network tokenisation is not an optional optimisation — it is the only lawful path, and your own vault cannot legally hold those PANs.

So the honest architecture is a **hybrid**:

```
Card arrives
     │
     ▼
Is a network token available for this card + region + scheme?
     │
     ├── YES ──▶ Provision a DPAN from Visa/MC. Store the DPAN reference.
     │           Our vault holds only the reference + metadata, no PAN.
     │           (Mandatory for India card-on-file.)
     │
     └── NO  ──▶ Store the PAN in our own vault, encrypted.
                 (Needed for acquirers/regions without network token support,
                  and this is what gives us portability across our 42+ acquirers.)
```

Build the vault. It is the fallback and the portability layer. But route through network tokens whenever the scheme and region support it.

---

## Part 3 — Threat model: who are we defending against?

Design security by asking "what happens _when_ this fails," not "how do I stop it failing." Assume every single layer will eventually be breached. That mindset is called **assume-breach**, and it is why the key hierarchy in Part 4 looks the way it does.

| #   | Attacker                                | How they get in                                                         | What stops them                                                                                                                                     |
| --- | --------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | External attacker with a stolen DB dump | Backup left in a public bucket, SQL injection, compromised replica      | PAN is encrypted with keys that are **not in the database**. A dump alone is worthless                                                              |
| T2  | External attacker with app-server RCE   | Vulnerable dependency, deserialisation bug                              | App can only ask the vault for _operations_, never for keys. Vault rate-limits and logs every request. Detokenisation is denied to the app entirely |
| T3  | **Malicious or compromised insider**    | A developer or DBA with production access                               | Split knowledge and dual control on keys. No single human can decrypt. Every access is logged to an append-only store the insider cannot edit       |
| T4  | Attacker in the browser                 | XSS on the checkout page, malicious npm package, Magecart-style skimmer | Card fields live in a **cross-origin iframe** served by the vault. PayFlow's JavaScript cannot read them, so PayFlow's XSS cannot steal cards           |
| T5  | Network attacker                        | MITM, DNS hijack, rogue service in the VPC                              | mTLS everywhere. Vault verifies client certificates. No plaintext hop, ever                                                                         |
| T6  | Compromised merchant credentials        | Leaked API key                                                          | Tokens are scoped to one merchant. Merchant A can never use Merchant B's token. Per-merchant rate limits and anomaly detection                      |
| T7  | Accidental self-inflicted leak          | PAN in a log line, an APM trace, an error message, a Kibana index       | Structural: PAN never enters a loggable object. Enforced by code review, a redacting logger, and CI grep rules                                      |
| T8  | Cloud provider / physical access        | Stolen disk, hypervisor compromise                                      | Encryption at rest with keys in an HSM the provider cannot read. FIPS 140-2 Level 3 hardware                                                        |

T3 and T7 are the ones that actually get people. External attackers are the movie plot; insiders and accidents are the reality.

### What "good" looks like

If an attacker walks away with a full copy of the vault database and nothing else, they should have: a pile of AES-GCM ciphertexts, a pile of HMAC digests, some BINs and last-fours. No way to recover a single card number, and no way to even confirm whether a specific card is present, because the HMAC key lives inside the HSM.

That is the bar. Every design decision below is in service of it.

---

## Part 4 — Key management: the heart of the system

If you only read one part of this document, read this one. Encryption is easy. **Key management is the whole problem.** Anyone can call `crypto.createCipheriv`. Almost nobody gets the key lifecycle right.

### The core insight

> Encrypting data does not protect it. It **moves** the problem — from "protect a million card numbers" to "protect one key." That is a much better problem, because you can put one key in a tamper-resistant box. But if the key sits next to the data, you have achieved nothing.

Our current code has exactly this bug: `config.merchant_aes_key` comes from an env var, so the key lives in the same environment as the database credentials. One server compromise gives you both. Fixing that is the point of everything below.

### Crypto primitives, explained properly

Before the hierarchy, you need three concepts clear.

**1. AES-256-GCM.** A symmetric cipher (same key encrypts and decrypts) in an _authenticated_ mode. It produces three outputs, and you need all three to decrypt:

```
                 ┌──────────────┐
plaintext ──────▶│              │──▶ ciphertext   (the encrypted bytes)
key       ──────▶│  AES-256-GCM │──▶ auth tag     (16 bytes — proves nothing was tampered with)
nonce/IV  ──────▶│              │
AAD       ──────▶│              │
                 └──────────────┘
```

- **nonce** (also called IV): 12 random bytes. **It must be unique for every single encryption under a given key.** Reuse a nonce with the same key in GCM and you do not just weaken it — an attacker can recover the plaintext XOR and forge messages. Catastrophic, not gradual.
- **auth tag**: 16 bytes that prove the ciphertext was not modified. **If you do not store it and pass it back on decrypt, you have unauthenticated encryption.** An attacker can flip bits in your ciphertext and you will never know.
- **AAD** (Additional Authenticated Data): extra context that is authenticated but not encrypted. We bind each ciphertext to its own `card_id` and `merchant_id`. This stops an attacker from copying Merchant A's ciphertext row into Merchant B's row — the tag check fails because the AAD no longer matches.

> **The two bugs in PayFlow's current card encryption.** `cipher.getAuthTag()` is never called, so the tag is thrown away — the ciphertext is unauthenticated. And `merchantInfo.aes_salt` is reused as the IV for every card belonging to that merchant — a fixed nonce, which is the one thing GCM absolutely forbids. Both are fixed by the design below.

**2. HMAC-SHA256.** A _keyed_ hash. Same input plus same key always gives the same output, and you cannot reverse it. We use this for lookups (Part 5). The important word is _keyed_: a plain `SHA256(PAN)` is trivially brute-forced, because there are only about 10⁹ possible cards under a known BIN. A modern GPU chews through that in seconds. The key (we call it a **pepper**) is what makes it safe, and it must live somewhere an attacker with the database cannot reach.

**3. Envelope encryption.** Instead of encrypting all data with one key, you encrypt each item with its own **DEK** (Data Encryption Key), then encrypt the DEK with a **KEK** (Key Encryption Key). You store the encrypted DEK next to the data. The KEK never leaves the HSM.

```
   Plain card number
        │
        │ encrypted with ──▶  DEK  (unique to this one card)
        ▼
   Ciphertext ────────────┐
                          │  stored together in the vault DB
   Wrapped DEK ───────────┘
        ▲
        │ the DEK itself was encrypted with ──▶  KEK  (lives in HSM, never extracted)
```

Why bother with per-item DEKs? Three concrete wins:

- **Crypto-shredding.** To permanently delete one card — GDPR erasure request, customer closes account — you delete that card's DEK. The ciphertext becomes mathematically unrecoverable, instantly, even in backups you cannot rewrite. This is the only honest way to "delete" data from immutable backups.
- **Nonce safety is automatic.** One key encrypting one message means nonce reuse is structurally impossible.
- **Rotation is cheap.** To rotate the KEK, you re-wrap the DEKs — a few hundred bytes each — instead of decrypting and re-encrypting every card in the database. Rotating a KEK over 50 million cards takes minutes instead of days.

### The key hierarchy

```
        ┌──────────────────────────────────────────────────────────┐
        │  LEVEL 0 — ROOT / MASTER KEY                             │
        │  Lives: inside HSM (FIPS 140-2 Level 3 hardware)         │
        │  Never leaves the hardware boundary. Not even for backup │
        │  — backup is via encrypted key shares held by custodians │
        │  Created in a documented "key ceremony" (see below)      │
        │  Rotation: every 2–3 years, or on suspected compromise   │
        └───────────────────────────┬──────────────────────────────┘
                                    │ wraps
        ┌───────────────────────────▼──────────────────────────────┐
        │  LEVEL 1 — KEK  (Key Encryption Key)                     │
        │  Lives: in HSM/KMS. Used only to wrap and unwrap DEKs.   │
        │  One KEK per region + per environment.                   │
        │  Versioned: kek_v1, kek_v2, kek_v3 …                     │
        │  Rotation: every 12 months (annual cryptoperiod)          │
        └───────────────────────────┬──────────────────────────────┘
                                    │ wraps
        ┌───────────────────────────▼──────────────────────────────┐
        │  LEVEL 2 — DEK  (Data Encryption Key)                    │
        │  ONE PER CARD. 32 random bytes.                          │
        │  Stored in the vault DB, but only in wrapped form.        │
        │  Plain form exists in vault-service memory for the       │
        │  milliseconds of one operation, then is zeroed.           │
        │  Rotation: on re-encryption, or destroyed on deletion    │
        └───────────────────────────┬──────────────────────────────┘
                                    │ encrypts
        ┌───────────────────────────▼──────────────────────────────┐
        │  LEVEL 3 — THE ACTUAL CARD DATA                          │
        │  AES-256-GCM(PAN + expiry + holder name)                 │
        └──────────────────────────────────────────────────────────┘

        ┌──────────────────────────────────────────────────────────┐
        │  SEPARATE KEY — HMAC PEPPER (for the lookup index)       │
        │  Lives: inside HSM. HMAC is computed INSIDE the HSM,     │
        │  so the pepper never enters application memory at all.   │
        │  Rotation: rarely — rotating means recomputing every     │
        │  index. Treat as a 5-year key.                            │
        └──────────────────────────────────────────────────────────┘
```

### Which HSM?

| Option                                    | What it is                                              | Use for us                                                                                                                               |
| ----------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Cloud KMS** (AWS KMS, GCP KMS)          | Multi-tenant managed keys, FIPS 140-2 Level 2/3 backing | **Good enough for the KEK.** Cheap, simple, audited. Start here                                                                          |
| **Cloud HSM** (AWS CloudHSM, Thales Luna) | Single-tenant hardware you control                      | **Recommended for the root key and HMAC pepper.** You control the partition; the cloud provider cannot read it                           |
| **Payment HSM** (Thales payShield)        | PCI PTS certified, speaks payment-specific commands     | Only needed for PIN translation, EMV key derivation, or if you become a token service provider yourself. **Not needed for card storage** |

Practical recommendation: **CloudHSM for root key + HMAC pepper, cloud KMS for KEK wrapping.** You get hardware isolation where it matters and managed simplicity where it does not. Do not start with a payment HSM — it is expensive, operationally heavy, and solves a problem you do not have.

### The key ceremony

A **key ceremony** is a scripted, witnessed, video-recorded procedure for creating a root key. It sounds theatrical. It exists because your assessor will ask "who could have copied this key at birth?" and "nobody, and here is the evidence" is the only good answer.

The procedure:

1. Three to five **key custodians** are appointed. Different people, different teams, ideally different reporting lines. At least one from security, none of them the same person who administers the database.
2. Everyone enters a room with no phones and no network. The ceremony is video-recorded.
3. The HSM generates the root key **internally**. No human ever sees it — this is the point of hardware key generation.
4. The key's backup is split into **shares** (M-of-N, e.g. any 3 of 5 can reconstruct — Shamir's Secret Sharing). Each custodian takes one share on a smartcard, sealed in a tamper-evident numbered bag.
5. Shares go into separate safes in separate physical locations. No custodian holds enough to act alone.
6. A **KCV** (Key Check Value) is recorded — a short digest that lets you verify later that you loaded the right key, without revealing the key.
7. Everyone signs the ceremony log. It is filed as audit evidence.

The two principles this implements:

- **Split knowledge** — no single person knows the whole key.
- **Dual control** — no single person can perform a key operation alone.

These are PCI DSS requirements for any manual clear-text key operation, and they are also the only real defence against threat T3 (the malicious insider).

### Rotation

**Cryptoperiod** is the fixed lifetime of a key. Keys expire on a schedule, not on vibes.

| Key         | Cryptoperiod               | How rotation works                                                                                                      |
| ----------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Root        | 2–3 years                  | New ceremony. Re-wrap all KEKs                                                                                          |
| KEK         | 12 months                  | Generate `kek_v(n+1)`. Unwrap each DEK with the old KEK, re-wrap with the new one. **Card ciphertext is never touched** |
| DEK         | Per card, on demand        | Only rotated if a card is re-encrypted. Destroyed on card deletion                                                      |
| HMAC pepper | ~5 years, or on compromise | Expensive: every lookup index must be recomputed. Run dual-index during migration                                       |

The crucial detail: **every wrapped DEK row records which KEK version wrapped it.** That is what makes rotation a background job instead of a maintenance window:

```
card_secrets row: { wrapped_dek: "...", kek_version: "kek_v3", ... }
```

Rotation walks the table, re-wraps `kek_v3` → `kek_v4`, updates the field. Zero downtime. Reads keep working throughout because the vault can unwrap with whichever version a row names.

### Rules for keys, in plain language

1. A key never appears in source code. Not once, not "temporarily."
2. A key never appears in an environment variable. Env vars leak through crash dumps, `/proc`, process listings, container inspect output, and CI logs.
3. A key never appears in a log line, an error message, or an APM trace.
4. Production keys are never used in staging or test. Different keys, different HSM partitions, no exceptions — otherwise your staging environment is in the CDE.
5. A plain DEK exists in memory for one operation, then the buffer is zeroed.
6. Every key operation is logged: who, when, which key version, which card, what result.
7. Nobody can extract a key from the HSM. Not the CTO, not the DBA, not you. If a human _can_ extract it, your assessor will assume a human _did_.

---

## Part 5 — The search problem: finding a card without decrypting it

Here is a problem that trips up everyone building their first vault.

You need to answer: _"Have we seen this card before?"_ You need it for deduplication (do not create five tokens for the same card), for velocity fraud checks (this card was tried on 40 merchants in an hour), and for blocklists (this card is barred).

But proper encryption is **randomised** — the same PAN encrypted twice gives completely different ciphertext, because the nonce differs. That is a feature, not a bug: it means an attacker cannot tell which rows hold the same card. But it also means `WHERE encrypted_pan = ?` can never work.

### The wrong answers

| Approach                                 | Why it fails                                                                                                                                                                                                     |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Decrypt every row and compare            | 50 million decrypt operations per lookup. Absurd                                                                                                                                                                 |
| Deterministic encryption (fixed IV)      | Works for lookups, but now identical cards produce identical ciphertext — an attacker learns the _structure_ of your data. And in GCM a fixed nonce is fatal. **This is the bug in PayFlow's current `card_hash`** |
| `SHA256(PAN)`                            | Unkeyed. Only ~10⁹ candidate PANs under a known BIN. A GPU brute-forces the whole space in seconds                                                                                                               |
| `SHA256(PAN + salt)` with salt in the DB | The salt is in the same dump as the hash. Attacker has both. No better than the line above                                                                                                                       |

### The right answer: a blind index

A **blind index** is `HMAC-SHA256(PAN, pepper)` where the **pepper lives inside the HSM and the HMAC is computed inside the HSM.**

```
  PAN ──────▶│ HSM │──────▶ 32-byte digest  ──▶  store as lookup_hash (indexed)
             │     │
   pepper ───┘ (never leaves the hardware)
```

Properties:

- **Deterministic** — same card always gives the same digest, so `WHERE lookup_hash = ?` works with a normal B-tree index. O(log n).
- **Irreversible** — you cannot get the PAN back out of the digest.
- **Unbreakable from a DB dump alone** — without the pepper, brute force is impossible. And because the HMAC is computed _inside_ the HSM, the pepper is never in application memory, so app-server RCE (threat T2) does not leak it either.
- **Rate-limitable** — the HSM is the only oracle. Cap HMAC operations per second and alert on spikes. An attacker who somehow gets the ability to call the HSM still cannot enumerate cards faster than you allow.

The trade-off, stated honestly: the index _is_ deterministic, so an attacker who obtains **both** the database and a live HMAC oracle could test specific guessed PANs. That is why the pepper stays in hardware and HMAC calls are rate-limited and alerted. Accepting this small, bounded leak is what buys you an indexed lookup, and every real vault makes the same trade.

### Storing BIN metadata separately

PayFlow already needs BIN data for routing, card restrictions, EMI eligibility and scheme rules — look at `binLookup.js` and `validateCardRestriction`. Those checks must **not** require detokenisation.

So at tokenisation time, the vault extracts and returns non-sensitive metadata, and the main app stores it alongside the token:

```json
{
	"token": "tok_live_9fK2mQ7xR4nB8vT",
	"bin": "41111111",
	"last4": "1111",
	"scheme": "VISA",
	"card_type": "CREDIT",
	"issuer": "HDFC Bank",
	"country": "IN",
	"expiry_month": 12,
	"expiry_year": 2028,
	"fingerprint": "fp_a1b2c3d4e5f6"
}
```

Now every routing decision, restriction check and BIN rule in the main app runs on this metadata. **The main app never needs to ask for a PAN.** That is what keeps it out of the CDE.

Note `fingerprint`: a truncated, differently-peppered HMAC that is safe to expose outside the CDE. It lets the main app answer "is this the same card the customer used last month?" without ever holding the lookup hash or the PAN. Use a _different_ pepper from the internal `lookup_hash` so that leaking a fingerprint tells an attacker nothing about the internal index.

---

## Part 6 — System architecture

### Components at a glance

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│  BROWSER (customer's device)                                                     │
│                                                                                  │
│   PayFlow checkout page (payflow.com)                                                │
│   ┌────────────────────────────────────────────────────────────┐                 │
│   │  Amount, order summary, points UI  — PayFlow's own JS         │                 │
│   │                                                             │                 │
│   │  ┌───────────────────────────────────────────────────┐     │                 │
│   │  │ IFRAME — origin: vault.payflow.com                  │     │                 │
│   │  │                                                    │     │  ◀── card fields│
│   │  │  [Card number] [MM/YY] [CVV] [Name]               │     │      live HERE,  │
│   │  │                                                    │     │      cross-origin│
│   │  │  PayFlow's JavaScript CANNOT read these fields.      │     │                 │
│   │  │  Same-Origin Policy enforces it at browser level.  │     │                 │
│   │  └──────────────────────┬────────────────────────────┘     │                 │
│   └─────────────────────────┼──────────────────────────────────┘                 │
└─────────────────────────────┼────────────────────────────────────────────────────┘
                              │ HTTPS/TLS 1.3 direct to vault
                              │ (PAN never passes through PayFlow's app servers)
                              ▼
╔══════════════════════════════════════════════════════════════════════════════════╗
║  ██████  CDE — CARD VAULT ENVIRONMENT  ██████                                    ║
║  Separate AWS account · separate VPC · no inbound internet except the two        ║
║  endpoints below · no outbound internet except acquirer allowlist                ║
║                                                                                  ║
║   ┌──────────────────────┐         ┌─────────────────────────────────────┐      ║
║   │  1. COLLECTOR        │         │  2. VAULT API                       │      ║
║   │  (public, tiny)      │         │  (private, mTLS only)               │      ║
║   │                      │         │                                     │      ║
║   │ Serves the iframe    │         │  POST /v1/tokens                    │      ║
║   │ Serves hosted-fields │────────▶│  GET  /v1/tokens/:id                │      ║
║   │   JS SDK             │         │  DELETE /v1/tokens/:id              │      ║
║   │ Accepts card POST    │         │  POST /v1/proxy/charge   ◀── key API│      ║
║   │ Zero business logic  │         │  POST /v1/network-tokens            │      ║
║   │ Zero DB access       │         │                                     │      ║
║   └──────────────────────┘         └────┬───────────────┬────────────────┘      ║
║                                          │               │                       ║
║                    ┌─────────────────────▼──┐   ┌───────▼──────────────────┐   ║
║                    │  3. CRYPTO SERVICE     │   │  4. VAULT DB             │   ║
║                    │                        │   │  (PostgreSQL)            │   ║
║                    │  Only component that   │   │                          │   ║
║                    │  talks to the HSM.     │   │  card_secrets            │   ║
║                    │                        │   │  card_metadata           │   ║
║                    │  wrapDek / unwrapDek   │   │  tokens                  │   ║
║                    │  hmacLookup            │   │  network_tokens          │   ║
║                    │  encrypt / decrypt     │   │  audit_log (append-only) │   ║
║                    │                        │   │                          │   ║
║                    │  Stateless. No DB.     │   │  TDE at rest.            │   ║
║                    └───────────┬────────────┘   │  Reachable ONLY from     │   ║
║                                │                 │  Vault API + Crypto.     │   ║
║                    ┌───────────▼────────────┐   └──────────────────────────┘   ║
║                    │  5. HSM / KMS          │                                   ║
║                    │  CloudHSM: root key,   │   ┌──────────────────────────┐   ║
║                    │    HMAC pepper         │   │  6. ACQUIRER CONNECTOR   │   ║
║                    │  KMS: KEK wrapping     │   │                          │   ║
║                    │                        │   │  Makes the actual S2S    │   ║
║                    │  Keys never leave.     │   │  call with real PAN.     │   ║
║                    │  FIPS 140-2 Level 3.   │   │  Egress allowlist only.  │   ║
║                    └────────────────────────┘   └──────────┬───────────────┘   ║
║                                                             │                   ║
╚═════════════════════════════════════════════════════════════┼═══════════════════╝
                              ▲                               │
                              │ mTLS, tokens only             │ TLS
                              │ (never PAN, never keys)       ▼
┌─────────────────────────────┴──────────────┐      ┌────────────────────────┐
│  OUT OF SCOPE — PayFlow main application     │      │  Acquirer (Ngenius,    │
│                                            │      │  Razorpay, HyperPay…)  │
│  Express app · order service · MongoDB     │      └────────────────────────┘
│  Kibana · reporting · merchant dashboard   │
│                                            │      ┌────────────────────────┐
│  Holds: token, BIN, last4, scheme,         │      │  Network TSP           │
│         fingerprint, expiry                │◀────▶│  Visa VTS / MC MDES    │
│  Holds: NO PAN, NO CVV, NO keys            │      └────────────────────────┘
└────────────────────────────────────────────┘
```

### What each component does, and why it is separate

**1. Collector (public edge)**

The only publicly reachable part of the CDE. It serves the iframe HTML and the hosted-fields SDK, and it accepts the card POST from the browser. Deliberately tiny — a few hundred lines. No database access, no business logic, no ability to read anything back out. If it is compromised, an attacker can capture cards _going forward_ (which is bad) but cannot read a single stored card (which would be much worse).

Keeping it separate from the Vault API means the internet-facing surface and the data-access surface are different processes with different privileges.

**2. Vault API (private)**

The brain. Enforces authentication, authorisation, scoping and rate limits. Reachable only over mTLS from inside the VPC. Every request must present a client certificate the vault recognises.

**3. Crypto Service**

The only component with credentials to talk to the HSM. It exposes a deliberately narrow interface — `wrapDek`, `unwrapDek`, `hmacLookup`, `encrypt`, `decrypt` — and nothing else. It is stateless and has no database connection at all.

Why separate it from the Vault API? Because it lets you enforce that the HSM can only be reached from one small, auditable codebase. If the Vault API has a bug, it still cannot issue arbitrary HSM commands. This also gives you one place to put HSM rate limiting and one place to log every crypto operation.

**4. Vault DB**

PostgreSQL, not MongoDB. Reasons, honestly:

- Real foreign keys and constraints on relationships that must never break
- Column-level grants — the vault service role can `INSERT` into `card_secrets` but has **no** `SELECT` on the ciphertext column outside a specific stored path
- Append-only audit tables enforced by triggers and revoked `UPDATE`/`DELETE`
- Mature transparent-disk-encryption and row-level-security stories that assessors already know how to evaluate

Your orders stay in MongoDB. The vault is a different database with different guarantees. It is a small schema — a handful of tables — so the operational cost of a second engine is low.

**5. HSM / KMS**

Covered in Part 4.

**6. Acquirer Connector**

This is the component that makes the design genuinely strong, so read this carefully.

The naive design is: main app asks vault for the PAN, main app calls the acquirer. **Do not do this.** The moment the main app receives a PAN, the main app is in the CDE and your entire scope-reduction effort is dead.

Instead the vault **makes the acquirer call itself**. The main app sends a "charge this token" request; the connector inside the CDE detokenises internally, builds the acquirer payload, calls the acquirer, and returns only the _result_.

```
   Main app:   POST /v1/proxy/charge { token, amount, currency, acquirer: "ngenius" }
                   │
   Vault:          ├── unwrap DEK, decrypt PAN (in memory only)
                   ├── build Ngenius payload
                   ├── call Ngenius over TLS
                   ├── zero the PAN buffer
                   └── return { success, acquirer_txn_id, status, 3ds_data }
                   │
   Main app:   ◀───┘  never saw a digit of the card
```

This is exactly the model Stripe and Basis Theory use, and it is the difference between "we reduced scope" and "we moved the problem."

**Raw detokenisation** — an endpoint that literally returns a PAN — should exist for genuine edge cases (a bank mandating a settlement file, a migration to another provider). It must be locked down hard: separate scope, allowlisted client certificates, dual approval, hard rate limit, an alert to the security channel on every single call, and a documented business justification per use.

---

## Part 7 — Network and deployment: building the CDE

### Isolation, layer by layer

| Layer             | Control                                                                                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cloud account** | Separate AWS/GCP account. Separate billing, separate IAM, separate CloudTrail. No cross-account role that lets main-app infrastructure reach vault infrastructure    |
| **Network**       | Dedicated VPC. **No** VPC peering to the main app VPC. Connection is via PrivateLink / a private endpoint exposing _only_ the Vault API port                         |
| **Subnets**       | Collector in a public subnet behind WAF + ALB. Vault API, Crypto, DB, HSM all in private subnets with **no** route to an internet gateway                            |
| **Egress**        | Default deny. Explicit allowlist of acquirer and TSP domains only. No package installs at runtime, no telemetry, no outbound DNS to anything unlisted                |
| **Transport**     | TLS 1.3 externally. **mTLS** for every internal hop. Certificates rotated automatically, short-lived                                                                 |
| **Compute**       | Immutable containers. Read-only root filesystem. No shell in the image. No SSH, no bastion. Debugging happens through logs and metrics, never by connecting to a box |
| **Secrets**       | Workload identity (IRSA / GCP Workload Identity) to authenticate to KMS. No long-lived credentials anywhere                                                          |
| **Access**        | No standing human access to production. Break-glass only: time-boxed, dual-approved, fully recorded, auto-revoked                                                    |
| **Data at rest**  | Postgres TDE plus our own application-layer envelope encryption. Two independent layers — disk theft alone gives nothing                                             |
| **Backups**       | Encrypted with a separate backup KEK. Restore tested quarterly. Backups can never be restored into a lower environment                                               |

### Why "no SSH" is not paranoia

Every human who can reach a shell in the CDE is a human your assessor must evaluate, whose laptop is in scope, and whose account is a path to your card data. Removing shell access removes an entire category of audit findings and an entire category of insider risk. It forces you to build proper observability, which you wanted anyway.

### Deployment topology

```
                        ┌──────────────┐
   Internet ───────────▶│  WAF + CDN   │  Rate limit, bot rules, geo rules
                        └──────┬───────┘
                               ▼
                        ┌──────────────┐
                        │     ALB      │  TLS 1.3 termination, cert pinning
                        └──────┬───────┘
                               ▼
   ┌───────────────────────────────────────────────────────────────┐
   │  PUBLIC SUBNET (only the collector lives here)                │
   │      ┌────────────┐  ┌────────────┐  ┌────────────┐          │
   │      │ Collector  │  │ Collector  │  │ Collector  │  (3+ AZ) │
   │      └─────┬──────┘  └─────┬──────┘  └─────┬──────┘          │
   └────────────┼───────────────┼───────────────┼─────────────────┘
                └───────────────┼───────────────┘
                                ▼ mTLS
   ┌───────────────────────────────────────────────────────────────┐
   │  PRIVATE SUBNET — APPLICATION TIER                            │
   │      ┌────────────┐        ┌────────────────┐                 │
   │      │ Vault API  │◀──────▶│ Crypto Service │                 │
   │      │  (N pods)  │        │    (N pods)    │                 │
   │      └─────┬──────┘        └────────┬───────┘                 │
   │            │                        │                          │
   │      ┌─────▼──────────────┐         │                          │
   │      │ Acquirer Connector │         │                          │
   │      └─────┬──────────────┘         │                          │
   └────────────┼────────────────────────┼──────────────────────────┘
                │                        │
   ┌────────────┼────────────────────────┼──────────────────────────┐
   │  PRIVATE SUBNET — DATA TIER (no internet route at all)         │
   │      ┌─────▼──────┐          ┌──────▼──────┐                   │
   │      │ Postgres   │          │  CloudHSM   │  (HA cluster,     │
   │      │ primary +  │          │  + KMS      │   multi-AZ)       │
   │      │ 2 replicas │          └─────────────┘                   │
   │      └────────────┘                                            │
   └───────────────────────────────────────────────────────────────┘
```

---

## Part 8 — Data model

Five tables. Small on purpose.

### `card_secrets` — the encrypted card

The only place ciphertext lives. Most restricted grants in the system.

```sql
CREATE TABLE card_secrets (
    card_id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    -- The encrypted payload: PAN + expiry + holder name as one JSON blob.
    -- One blob rather than separate columns, so an attacker cannot correlate
    -- individual fields across rows.
    ciphertext        BYTEA        NOT NULL,
    nonce             BYTEA        NOT NULL,   -- 12 bytes, unique per encryption
    auth_tag          BYTEA        NOT NULL,   -- 16 bytes. NEVER omit this.
    aad               TEXT         NOT NULL,   -- binds ciphertext to card_id|merchant_id

    -- Envelope encryption
    wrapped_dek       BYTEA        NOT NULL,   -- this card's DEK, encrypted by the KEK
    kek_version       TEXT         NOT NULL,   -- 'kek_v3' — makes rotation a background job
    dek_algo          TEXT         NOT NULL DEFAULT 'AES-256-GCM',

    -- Blind index (Part 5). HMAC computed inside the HSM.
    lookup_hash       BYTEA        NOT NULL,
    lookup_key_version TEXT        NOT NULL,

    created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
    -- Crypto-shredding: setting this and destroying the DEK makes the row
    -- permanently unrecoverable, including in backups.
    dek_destroyed_at  TIMESTAMPTZ,

    CONSTRAINT nonce_len    CHECK (octet_length(nonce) = 12),
    CONSTRAINT auth_tag_len CHECK (octet_length(auth_tag) = 16)
);

CREATE UNIQUE INDEX idx_card_secrets_lookup ON card_secrets (lookup_hash);
```

Note there is **no CVV column.** There is no place to put one. That is deliberate — you cannot accidentally persist what has no home.

### `card_metadata` — the safe, queryable parts

Freely readable. This is what the main app is allowed to see.

```sql
CREATE TABLE card_metadata (
    card_id        UUID PRIMARY KEY REFERENCES card_secrets(card_id) ON DELETE CASCADE,

    bin            TEXT NOT NULL,        -- first 8 digits
    last4          TEXT NOT NULL,
    scheme         TEXT NOT NULL,        -- VISA | MASTERCARD | AMEX | RUPAY | DISCOVER
    card_type      TEXT,                 -- CREDIT | DEBIT | PREPAID
    card_category  TEXT,                 -- CLASSIC | GOLD | PLATINUM | CORPORATE
    issuer_name    TEXT,
    issuer_country CHAR(2),              -- ISO 3166-1 alpha-2
    expiry_month   SMALLINT NOT NULL CHECK (expiry_month BETWEEN 1 AND 12),
    expiry_year    SMALLINT NOT NULL,

    -- Safe-to-export identifier. Different pepper from lookup_hash on purpose,
    -- so leaking this tells an attacker nothing about the internal index.
    fingerprint    TEXT NOT NULL,

    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_card_metadata_fingerprint ON card_metadata (fingerprint);
CREATE INDEX idx_card_metadata_bin         ON card_metadata (bin);
```

### `tokens` — the merchant-facing references

**One card can have many tokens.** This is the key design decision for a multi-acquirer, multi-merchant gateway: the same physical card saved by three merchants gets three different tokens. Merchant A's token is useless to Merchant B, so a leak at one merchant does not expose customers elsewhere.

```sql
CREATE TABLE tokens (
    token          TEXT PRIMARY KEY,     -- 'tok_live_9fK2mQ7xR4nB8vT' — 256 bits of CSPRNG
    card_id        UUID NOT NULL REFERENCES card_secrets(card_id),

    merchant_id    TEXT NOT NULL,        -- scoping: token is valid ONLY for this merchant
    customer_ref   TEXT,                 -- merchant's own customer id
    environment    TEXT NOT NULL,        -- 'live' | 'test' — never interchangeable

    status         TEXT NOT NULL DEFAULT 'ACTIVE',
                                         -- ACTIVE | SUSPENDED | EXPIRED | DELETED
    usage_type     TEXT NOT NULL,        -- SINGLE_USE | CARD_ON_FILE | SUBSCRIPTION
    max_uses       INTEGER,              -- NULL = unlimited
    use_count      INTEGER NOT NULL DEFAULT 0,

    expires_at     TIMESTAMPTZ,          -- single-use tokens should expire in minutes
    last_used_at   TIMESTAMPTZ,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at     TIMESTAMPTZ,

    -- consent for card-on-file, required by network rules and most regulators
    consent_ref    TEXT,
    consent_at     TIMESTAMPTZ
);

CREATE INDEX idx_tokens_merchant_customer ON tokens (merchant_id, customer_ref)
    WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX idx_tokens_dedupe ON tokens (merchant_id, card_id, environment)
    WHERE status = 'ACTIVE';
```

That last partial unique index is the deduplication guarantee: one active token per card per merchant per environment.

### `network_tokens` — EMVCo DPAN references

```sql
CREATE TABLE network_tokens (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    card_id            UUID REFERENCES card_secrets(card_id),   -- NULL where law forbids PAN storage

    tsp                TEXT NOT NULL,     -- VISA_VTS | MC_MDES | AMEX | RUPAY
    tsp_token_ref      TEXT NOT NULL,     -- the reference the TSP gave us
    dpan_last4         TEXT,
    token_expiry_month SMALLINT,
    token_expiry_year  SMALLINT,
    status             TEXT NOT NULL,     -- ACTIVE | SUSPENDED | DELETED
    par                TEXT,              -- Payment Account Reference: links all tokens
                                          -- for the same underlying card, across TSPs

    provisioned_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_lifecycle_at  TIMESTAMPTZ        -- when the TSP last told us the card changed
);
```

`card_id` is nullable on purpose. In India, RBI rules mean you hold the DPAN reference and **no** PAN — so there is no `card_secrets` row to point at.

`par` (Payment Account Reference) is worth understanding: it is a network-issued identifier shared by every token for the same underlying card. It lets you recognise "this is the same card" across network tokens and your own vault without ever comparing PANs.

### `audit_log` — append-only

```sql
CREATE TABLE audit_log (
    id             BIGSERIAL PRIMARY KEY,
    occurred_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

    actor_type     TEXT NOT NULL,   -- SERVICE | HUMAN | SYSTEM
    actor_id       TEXT NOT NULL,   -- client cert CN, or human identity
    source_ip      INET,

    action         TEXT NOT NULL,   -- TOKENIZE | PROXY_CHARGE | DETOKENIZE_RAW
                                    -- | DELETE | KEY_ROTATE | LOOKUP
    card_id        UUID,
    token          TEXT,
    merchant_id    TEXT,
    request_id     TEXT NOT NULL,   -- correlates to the main app's reqId

    outcome        TEXT NOT NULL,   -- SUCCESS | DENIED | ERROR
    denial_reason  TEXT,
    kek_version    TEXT,
    justification  TEXT,            -- mandatory for DETOKENIZE_RAW

    prev_hash      BYTEA,           -- hash chain: each row commits to the previous
    row_hash       BYTEA NOT NULL   -- tamper-evident, so an insider cannot rewrite history
);

REVOKE UPDATE, DELETE ON audit_log FROM PUBLIC;
```

The `prev_hash` / `row_hash` chain matters for threat T3. An insider with database write access can insert rows, but cannot silently _remove_ or _alter_ one, because doing so breaks the chain and a periodic verifier job will detect it. Ship the chain head to a separate append-only store (S3 Object Lock in WORM mode) hourly, and even the insertion window closes.

---

## Part 9 — API design

### Authentication model

Two different callers, two different mechanisms.

| Caller                 | Auth                                                                                                                                                                                        | Can do                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| **Browser** (iframe)   | Short-lived, single-use **session token** minted by the Vault API and handed to the main app, which embeds it in the iframe URL. Valid ~10 minutes, bound to one order, one origin, one use | Tokenise one card. Nothing else                             |
| **PayFlow main app**     | **mTLS client certificate** + a scoped JWT. Certificate identifies the service; JWT carries scopes                                                                                          | Read metadata, proxy-charge, delete. **Not** raw detokenise |
| **Settlement/ops job** | mTLS with a _different_ certificate + `detokenize:raw` scope + dual approval                                                                                                                | Raw detokenise, with justification logged                   |

Scopes are explicit and narrow:

```
tokens:create          tokens:read       tokens:delete
proxy:charge           proxy:refund
detokenize:raw         ← granted to almost nobody, alerts on every use
network_token:provision
```

### `POST /v1/tokens` — tokenise a card

Called by the **browser iframe only**. The main app can never call this, because the main app should never hold a PAN.

```http
POST /v1/tokens
Authorization: Bearer <session_token>
Content-Type: application/json
Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000

{
  "card_number": "4111111111111111",
  "expiry_month": 12,
  "expiry_year": 2028,
  "cardholder_name": "JOHN SMITH",
  "cvv": "123",
  "usage_type": "CARD_ON_FILE",
  "customer_ref": "cust_88213",
  "consent": { "given": true, "text_version": "cof-v2-en", "at": "2026-08-18T10:22:31Z" }
}
```

Response — note what comes back and what does not:

```json
{
	"token": "tok_live_9fK2mQ7xR4nB8vT",
	"card": {
		"bin": "41111111",
		"last4": "1111",
		"scheme": "VISA",
		"card_type": "CREDIT",
		"issuer_name": "HDFC Bank",
		"issuer_country": "IN",
		"expiry_month": 12,
		"expiry_year": 2028,
		"fingerprint": "fp_a1b2c3d4e5f6"
	},
	"network_token": { "available": true, "status": "PROVISIONED", "par": "V0010013820..." },
	"created_at": "2026-08-18T10:22:31Z"
}
```

Server-side steps, in order:

1. Validate the session token — unused, unexpired, origin matches.
2. Validate the card **structurally**: Luhn checksum, length per scheme, expiry in the future, CVV length matches scheme (3 for most, 4 for Amex).
3. Compute `lookup_hash` via the HSM.
4. If a card with that hash exists → reuse the existing `card_id`. Otherwise create one.
5. Generate a fresh DEK (32 CSPRNG bytes) and a fresh nonce (12 CSPRNG bytes).
6. Encrypt `{pan, expiry, name}` with AES-256-GCM. Store ciphertext, nonce, **and auth tag**.
7. Wrap the DEK with the current KEK. Store wrapped DEK + KEK version.
8. Extract and store metadata. Compute the fingerprint.
9. Mint the token, scoped to `(merchant_id, environment)`.
10. If the scheme and region support it, kick off async network-token provisioning.
11. **Zero every buffer that held PAN or CVV.** The CVV is passed straight to the acquirer if this is a pay-now flow and is _never_ written anywhere.
12. Write the audit row.
13. Invalidate the session token.

`Idempotency-Key` is mandatory. A retried request must return the identical token, never create a second one.

### `POST /v1/proxy/charge` — the endpoint that matters

This is how a payment actually happens. The main app never touches a PAN.

```http
POST /v1/proxy/charge
X-Client-Cert: <mTLS>
Authorization: Bearer <scoped-jwt: proxy:charge>
Idempotency-Key: <uuid>

{
  "token": "tok_live_9fK2mQ7xR4nB8vT",
  "merchant_id": "MID_10023",
  "amount": 150000,
  "currency": "AED",
  "acquirer": { "name": "ngenius", "mode": "seamless", "credential_ref": "cred_ng_10023" },
  "cvv_session": "cvvs_7yH2...",
  "three_ds": { "required": true, "return_url": "https://payflow.com/core/payment/response/667f..." },
  "order_ref": "667f1a2b3c4d5e6f",
  "request_id": "b7e2c1a4-..."
}
```

```json
{
	"success": true,
	"acquirer_transaction_id": "ngn_p_9812371",
	"status": "PENDING_3DS",
	"three_ds": { "action_url": "https://acs.bank.com/...", "form_fields": { "...": "..." } },
	"network_token_used": true,
	"request_id": "b7e2c1a4-..."
}
```

Two things to notice.

**`credential_ref`, not credentials.** The main app sends a _reference_. Acquirer credentials are stored inside the CDE, so a compromise of the main app does not leak the keys to 42 acquirers. Today PayFlow writes `acquirer_info: acquirer.credential` onto the order document — that should move behind a reference too.

**`cvv_session`, not `cvv`.** When a returning customer re-enters their CVV for a saved card, the CVV goes browser → vault directly, and the vault holds it in an encrypted in-memory store (Redis with TTL, or process memory) under a short-lived handle for 5–10 minutes. The main app receives only the handle. The CVV is never persisted and the handle dies on use or timeout.

The connector zeroes the PAN buffer in a `finally` block, so it happens even when the acquirer call throws.

### `GET /v1/tokens/:token` — metadata only

```json
{
	"token": "tok_live_9fK2mQ7xR4nB8vT",
	"status": "ACTIVE",
	"card": { "bin": "41111111", "last4": "1111", "scheme": "VISA", "expiry_month": 12, "expiry_year": 2028 },
	"usage": { "type": "CARD_ON_FILE", "use_count": 7, "last_used_at": "2026-08-14T09:11:00Z" }
}
```

Never returns a PAN. There is no query parameter, header or flag that makes it return a PAN. If someone asks you to add one, the answer is `/v1/proxy/charge`.

### `DELETE /v1/tokens/:token` — and real deletion

Deleting a token marks it `DELETED` and it stops working. The card row survives, because other merchants may hold their own tokens for the same card.

When the **last** token for a card is deleted, or a regulatory erasure request arrives, do a **crypto-shred**:

```http
POST /v1/cards/:card_id/shred
Authorization: Bearer <scoped-jwt: cards:shred>
{ "reason": "GDPR_ERASURE_REQUEST", "ticket_ref": "SEC-4412", "approver_id": "u_9931" }
```

The vault destroys that card's DEK and sets `dek_destroyed_at`. The ciphertext stays in the table and in every backup, and is now permanently undecryptable — by us, by an attacker, by anyone. This is the only honest way to delete data that already exists in immutable backups, and it is a genuinely useful thing to be able to demonstrate to a regulator.

### `POST /v1/network-tokens` — provision a DPAN

```json
{ "card_id": "…", "merchant_id": "MID_10023", "tsp": "VISA_VTS" }
```

Also needs an inbound webhook for TSP lifecycle events — card reissued, card suspended, card closed. When Visa tells you a customer's card was replaced, you update `network_tokens` and the saved card silently keeps working. That is the feature customers never notice and merchants pay for.

### Errors

Uniform envelope. Deliberately vague externally, precise in the audit log.

```json
{
	"success": false,
	"error": { "code": "TOKEN_NOT_FOUND", "message": "Token not found or not accessible", "request_id": "b7e2c1a4-..." }
}
```

| Code                    | HTTP | Note                                                                                   |
| ----------------------- | ---- | -------------------------------------------------------------------------------------- |
| `INVALID_CARD`          | 400  | Luhn / length / expiry failure                                                         |
| `SESSION_TOKEN_INVALID` | 401  | Expired, reused, or wrong origin                                                       |
| `SCOPE_DENIED`          | 403  | Audited as `DENIED`                                                                    |
| `TOKEN_NOT_FOUND`       | 404  | **Also returned when the token belongs to another merchant** — never confirm existence |
| `TOKEN_EXPIRED`         | 409  | Single-use token reused                                                                |
| `RATE_LIMITED`          | 429  | Per merchant, per certificate, per IP                                                  |
| `HSM_UNAVAILABLE`       | 503  | Fail closed. Never fall back to software crypto                                        |

That 404-instead-of-403 detail matters: returning 403 for another merchant's token confirms the token exists, which is an enumeration oracle.

And `HSM_UNAVAILABLE` must **fail closed**. If the HSM is down, refuse to process. A "temporary software fallback" is how vaults quietly end up with unprotected keys in production.

---

## Part 10 — End-to-end flows

### Flow A — First payment, new card, no saved card

```
Customer            PayFlow App           Collector/Vault         Acquirer
   │                    │                      │                   │
   │  opens checkout    │                      │                   │
   │───────────────────▶│                      │                   │
   │                    │ POST /v1/sessions    │                   │
   │                    │─────────────────────▶│                   │
   │                    │◀─── session_token ───│                   │
   │  page + iframe     │                      │                   │
   │◀───────────────────│                      │                   │
   │                    │                      │                   │
   │  types card into the iframe                │                   │
   │  (PayFlow's JS cannot read these fields)     │                   │
   │                                            │                   │
   │  POST /v1/tokens  (card goes DIRECT to vault, skipping PayFlow)  │
   │───────────────────────────────────────────▶│                   │
   │                                            │ encrypt, store    │
   │◀──── token + bin + last4 + fingerprint ────│                   │
   │                    │                      │                   │
   │  postMessage(token, metadata) to parent page                   │
   │───────────────────▶│                      │                   │
   │                    │                      │                   │
   │                    │ BIN checks, routing, points — all on      │
   │                    │ metadata. No PAN needed.                  │
   │                    │                      │                   │
   │                    │ POST /v1/proxy/charge│                   │
   │                    │─────────────────────▶│                   │
   │                    │                      │ decrypt in memory │
   │                    │                      │──────────────────▶│
   │                    │                      │◀─── 3DS required ─│
   │                    │                      │ zero PAN buffer   │
   │                    │◀── {3ds action_url} ─│                   │
   │  3DS challenge     │                      │                   │
   │◀───────────────────│                      │                   │
   │  … authenticate, return to /core/payment/response/:id …        │
```

The single most important line: **the card goes from the browser straight to the vault.** It never transits PayFlow's Express app, load balancer logs, or Kibana.

### Flow B — Returning customer, saved card

```
Customer            PayFlow App              Vault              Acquirer
   │  checkout          │                    │                   │
   │───────────────────▶│                    │                   │
   │                    │ GET tokens for customer_ref            │
   │                    │───────────────────▶│                   │
   │                    │◀── [VISA ••1111,  ─│                   │
   │                    │     MC   ••4444]   │                   │
   │  "VISA ending 1111"│                    │                   │
   │◀───────────────────│                    │                   │
   │  picks it, types CVV in the vault iframe │                   │
   │───────────────────────────────────────▶ │                   │
   │◀──────── cvv_session handle ─────────── │                   │
   │  postMessage(handle)                     │                   │
   │───────────────────▶│                    │                   │
   │                    │ proxy/charge {token, cvv_session}      │
   │                    │───────────────────▶│                   │
   │                    │                    │ decrypt PAN,      │
   │                    │                    │ fetch CVV from    │
   │                    │                    │ TTL store, use,   │
   │                    │                    │ discard both      │
   │                    │                    │──────────────────▶│
   │                    │◀────── CAPTURED ───│◀───── approved ───│
```

### Flow C — Subscription / merchant-initiated (no customer present)

No CVV at all. Merchant-initiated transactions do not require one, and since you never stored it, there is nothing to be tempted by.

```
Scheduler ──▶ PayFlow App ──▶ POST /v1/proxy/charge
                            { token, amount, usage_type: SUBSCRIPTION,
                              mit_reason: "RECURRING",
                              initial_txn_ref: "ngn_p_first_payment_id" }
                                     │
                            Vault ──▶ Acquirer (with network token +
                                      stored-credential indicators)
```

`initial_txn_ref` is a network requirement for stored-credential transactions: you must reference the original customer-initiated payment so the issuer can see there was consent. Skipping it raises decline rates and can put you out of scheme compliance.

### Flow D — Acquirer failover, and why the vault makes it work

This is the payoff for owning your own vault. PayFlow's `tryAcquirer()` already fails over between acquirers. With acquirer-issued tokens, failover breaks — Razorpay's token is meaningless to Ngenius. With your own vault:

```
proxy/charge { token, acquirer: ngenius }
      │
      ├── decrypt PAN once, keep in memory
      ├── try Ngenius   → acquirer_down
      ├── try HyperPay  → approved       ← same PAN, different acquirer, one decrypt
      └── zero buffer in finally{}
```

One decryption, N attempts, and the customer never re-enters anything. This is the strongest engineering argument for building the vault at all.

---

## Part 11 — Collecting the card in the browser safely

### The problem with the current approach

Right now `captureOrder()` renders an EJS page and passes `dec_key` into the view. Card fields are plain inputs on `payflow.com`, PayFlow's own JavaScript reads them, encrypts them client-side, and POSTs the blob to `/api/payment/seamless/:orderId`.

The fatal weakness: **any script running on that page can read the card fields before your code encrypts them.** One XSS bug, one compromised npm dependency, one malicious tag manager script, and you have a Magecart skimmer. Client-side encryption does not help, because the attacker reads the input before encryption happens. And shipping a decryption-related key to the browser at all means the browser can be made to do things you did not intend.

### The fix: cross-origin iframe

```
   Page origin:  https://payflow.com
   ┌────────────────────────────────────────────────────────┐
   │  PayFlow's JS lives here. Can be XSS'd. Does not matter. │
   │                                                        │
   │  ┌──────────────────────────────────────────────┐      │
   │  │  iframe origin: https://vault.payflow.com      │      │
   │  │                                              │      │
   │  │   <input name="card_number">                 │      │
   │  │   <input name="cvv">                         │      │
   │  │                                              │      │
   │  │  Different origin ⇒ Same-Origin Policy means │      │
   │  │  the parent page cannot read these nodes,    │      │
   │  │  cannot attach listeners, cannot see values. │      │
   │  │  The browser enforces this, not your code.   │      │
   │  └──────────────────────────────────────────────┘      │
   └────────────────────────────────────────────────────────┘
```

The parent and iframe talk only via `postMessage`, and only in safe directions:

| Direction       | Allowed payload                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| Parent → iframe | "submit now", "set locale", "apply this theme", "show this validation error"                             |
| Iframe → parent | "field valid/invalid", "BIN detected: 411111" (BIN only, for routing UI), "here is the token + metadata" |

Always validate `event.origin` on both sides. A `postMessage` handler that does not check the origin is an open door.

### Hardening the iframe page

- **Strict CSP** on the vault origin: `default-src 'none'; script-src 'self'; style-src 'self'; frame-ancestors https://payflow.com https://*.merchant-domain.com;` — the `frame-ancestors` allowlist stops anyone else embedding your card form for a phishing page.
- **Subresource Integrity** on every script tag.
- **Zero third-party scripts.** No analytics, no tag manager, no chat widget, no font CDN, no session recorder. Session recording tools capturing keystrokes on a card field is a well-known real-world breach pattern.
- Own the whole dependency tree. Ideally the iframe ships with **no** runtime npm dependencies — plain JavaScript. Every dependency is a supply-chain path into your card form.
- `autocomplete="cc-number"` so browser autofill works properly; `inputmode="numeric"`.
- Never put card data in `sessionStorage`, `localStorage`, or a URL.

### PCI benefit

This pattern — cross-origin iframe or hosted fields, card data never touching your page's DOM — is what lets a _merchant_ using PayFlow qualify for the lightest PCI questionnaire (SAQ A). It is a feature you can sell. PayFlow itself remains a service provider under full assessment, but every merchant on your platform gets an easier compliance life, and that is a real reason for them to choose you.

### Accessibility

The iframe is a real form and must behave like one: `<label>` for every field, `aria-invalid` and `aria-describedby` wired to error text, errors announced via a polite live region, visible focus rings, full keyboard operation, and contrast meeting WCAG 2.2 AA. Card forms are where accessibility failures cost real money in abandoned checkouts. Full WCAG validation needs manual testing with screen readers and an expert review — automated checks are a floor, not proof.

---

## Part 12 — Scale and performance

### Latency budget

The vault sits in the middle of a checkout. Every millisecond costs conversion. Budget for `proxy/charge`, excluding the acquirer's own time:

| Step                     | Target          | Notes                                                                |
| ------------------------ | --------------- | -------------------------------------------------------------------- |
| mTLS handshake           | ~0 ms           | Connection pooling + session resumption. Never handshake per request |
| Auth + scope check       | < 1 ms          | In-process, no network call                                          |
| Token lookup (Postgres)  | < 2 ms          | Primary key hit, warm cache                                          |
| Unwrap DEK (KMS/HSM)     | 3–10 ms         | **The bottleneck.** See below                                        |
| AES-GCM decrypt          | < 0.1 ms        | AES-NI hardware instructions. Effectively free                       |
| Build acquirer payload   | < 1 ms          |                                                                      |
| **Vault overhead total** | **< 15 ms p99** | Acquirer round-trip is 200–2000 ms on top                            |

### The HSM is your bottleneck — plan for it

An HSM does maybe 1,000–10,000 crypto operations per second depending on model and operation. Cloud KMS has API rate limits. If every payment needs an unwrap call, the HSM caps your throughput.

Three mitigations, in order of preference:

**1. Cache unwrapped DEKs — carefully.** Keep plain DEKs in an in-process LRU cache with a hard TTL of 60 seconds, capped at a few thousand entries, memory-only, never written to disk or Redis. A customer paying twice in a minute reuses the DEK. This turns a burst of retries into one HSM call.

The rules are strict: memory only, short TTL, small cap, wiped on process signal, and the cache must be in the Crypto Service (inside the CDE) not in the Vault API. Document it for your assessor — caching plaintext keys is exactly the kind of thing that needs to be a deliberate, written decision rather than something they discover.

**2. Cache the KEK, not the DEKs.** Higher-throughput pattern: fetch the wrapped KEK once, keep it inside the HSM session, and do DEK unwrapping locally within the Crypto Service using an HSM-held key handle. Most HSM SDKs support operating on a key handle without re-fetching the key.

**3. Batch and pipeline.** Settlement jobs that need thousands of cards should batch unwrap requests rather than looping one at a time.

**Never** mitigate by moving keys out of the HSM into application config. That is the mitigation that defeats the whole design.

### Database scale

| Concern            | Approach                                                                                                                                                                                              |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Row count          | 50 M cards ≈ 60 GB with indexes. A single well-provisioned Postgres handles this comfortably                                                                                                          |
| Read scale         | Read replicas for metadata queries. **Ciphertext reads go to the primary only** — simpler audit story, and it keeps replicas out of the most sensitive path                                           |
| Write scale        | Tokenisation is bursty but modest. Table partitioning by `created_at` when you cross ~100 M rows                                                                                                      |
| Sharding           | Not needed before ~500 M cards. If you get there, shard by `card_id` hash. **Do not shard by merchant** — the same card must resolve to one `card_id` globally for dedupe and velocity checks to work |
| Connection pooling | PgBouncer in transaction mode. The vault has few, short transactions                                                                                                                                  |
| Hot rows           | A popular test card in staging will be a hot row. Fine — it is a PK lookup                                                                                                                            |

### Horizontal scaling

Collector, Vault API, Crypto Service and Acquirer Connector are all **stateless**. Scale them horizontally without ceremony. The stateful parts are Postgres (primary + replicas) and the HSM cluster, both of which need capacity planning rather than autoscaling.

Run at least three availability zones. An HSM cluster should span AZs with at least two members, because a single-HSM design means a single hardware failure stops all payments.

### Multi-region

If PayFlow needs UAE and India regions:

- **Separate vault per region.** Separate KEK, separate database, separate HSM partition. Do not replicate card data across borders.
- This is not only latency — it is data residency law. RBI requires Indian payment data to stay in India. UAE has its own requirements.
- The main app routes to the regional vault based on the merchant's region. Tokens carry a region prefix so misrouting is impossible: `tok_live_in_...` vs `tok_live_ae_...`.
- Accept the consequence: the same physical card tokenised in both regions produces two unrelated `card_id`s. Cross-region dedupe is impossible by design, and that is correct.

---

## Part 13 — Audit, monitoring and alerting

### What to log — and what never to log

| Always log                                    | Never log                                      |
| --------------------------------------------- | ---------------------------------------------- |
| `card_id`, token, `merchant_id`, `request_id` | PAN, in any form, ever                         |
| Action, actor identity, source IP, outcome    | CVV, in any form, ever                         |
| KEK version used                              | Any key, wrapped or plain                      |
| Timing and latency                            | Full request bodies from the tokenise endpoint |
| Denial reason for every rejected request      | `lookup_hash` (it is a card identifier)        |

**Structural enforcement, not discipline.** Relying on developers to remember is how PANs end up in Kibana. Instead:

1. The card object is a class with `toJSON()`, `toString()` and `util.inspect.custom` all overridden to return `[REDACTED]`. Even an accidental `logger.info({ card })` prints nothing useful.
2. A redacting log transport strips anything matching card-like patterns as a second line of defence.
3. A CI check greps the diff for card field names appearing inside logger calls and fails the build.
4. APM and error trackers are configured with explicit deny-lists for these fields, and the vault services do not ship request bodies to them at all.

PayFlow already has `maskSensitiveData.js` — the vault should reuse that idea but be stricter, because inside the CDE the raw values genuinely exist.

### Alerts that page a human

| Signal                                            | Why it matters                                                           |
| ------------------------------------------------- | ------------------------------------------------------------------------ |
| **Any** call to `detokenize:raw`                  | Should be near-zero. Every single one gets eyes on it                    |
| HMAC lookup rate above baseline                   | Someone may be enumerating cards                                         |
| Spike in `TOKEN_NOT_FOUND`                        | Token enumeration attempt                                                |
| Audit hash-chain verification failure             | Someone tampered with the audit log. Treat as a breach                   |
| `HSM_UNAVAILABLE`                                 | Payments are failing closed. Correct behaviour, urgent problem           |
| New client certificate seen                       | Either a legitimate deploy or an intrusion. Should always be explainable |
| Failed decrypt / auth-tag mismatch                | Either corruption or active tampering. Never ignore                      |
| Egress to a non-allowlisted domain                | Possible exfiltration in progress                                        |
| Same card tokenised across many merchants rapidly | Card-testing fraud pattern                                               |

### Retention

PCI DSS wants at least **12 months** of audit history, with the **most recent 3 months immediately available** for analysis. Ship audit rows to S3 with Object Lock in compliance mode so that not even a root account can delete them inside the retention window. That is the control that makes your audit log credible against an insider.

---

## Part 14 — PCI DSS mapping

Not a full assessment — a map from the big requirements to the design decisions that satisfy them, so you can see _why_ each choice was made.

| Req         | Plain-language ask             | How this design answers it                                                                                   |
| ----------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| **1**       | Segment the network            | Separate account + VPC, PrivateLink only, default-deny egress (Part 7)                                       |
| **2**       | No insecure defaults           | Immutable containers, read-only FS, no shell, no default credentials                                         |
| **3.2.1**   | **Never store SAD after auth** | No CVV column exists. CVV lives only in a TTL memory store, pre-auth                                         |
| **3.3**     | Mask PAN on display            | Only `bin` + `last4` ever leave the CDE                                                                      |
| **3.5**     | Render stored PAN unreadable   | AES-256-GCM envelope encryption; keys in HSM, not in the DB                                                  |
| **3.5.1.1** | Hashes must be **keyed**       | `lookup_hash` is HMAC-SHA256 with an HSM-resident pepper, not a bare SHA256                                  |
| **3.6**     | Protect keys                   | HSM, FIPS 140-2 L3. Keys never extractable                                                                   |
| **3.7.4**   | Rotate at end of cryptoperiod  | Versioned KEKs, background re-wrap, no downtime (Part 4)                                                     |
| **3.7.6**   | Split knowledge + dual control | M-of-N key shares, custodians, recorded ceremony                                                             |
| **4**       | Encrypt in transit             | TLS 1.3 external, mTLS internal, no plaintext hop                                                            |
| **6**       | Secure development             | Iframe isolation, CSP, SRI, dependency pinning, CI secret/PAN scanning                                       |
| **7**       | Least privilege                | Explicit narrow scopes; `detokenize:raw` granted to almost nobody                                            |
| **8**       | Identify every user            | mTLS client certs for services, SSO + MFA for humans, no shared accounts                                     |
| **9**       | Physical security              | Cloud provider attestation for data centres; safes for key shares                                            |
| **10**      | Log everything, protect logs   | Append-only hash-chained `audit_log`, WORM archive, 12-month retention                                       |
| **11**      | Test security regularly        | Quarterly ASV scans, annual pen test, **segmentation testing every 6 months** (service provider requirement) |
| **12**      | Policy and training            | Written key-management policy, incident response runbook, annual training                                    |

### Practical advice on the assessment

- Engage a **QSA** early, before you build, not after. A two-hour conversation about your design at the whiteboard stage saves months of rework.
- The assessor will ask "**show me** the key ceremony evidence," "**show me** who can call detokenise," "**show me** segmentation test results." Build the evidence trail as you go. Retrofitting evidence is far more painful than producing it continuously.
- As a **Level 1 Service Provider** you will need a **ROC** (Report on Compliance) and an **AOC** (Attestation of Compliance), annually.
- Do not forget the jurisdictional layer on top of PCI: RBI card-on-file rules in India, CBUAE requirements in the UAE, GDPR-style erasure rights. PCI compliance does not grant you permission to store PANs where local law forbids it.

---

## Part 15 — Failure modes and disaster recovery

| Failure                            | Impact                                  | Response                                                                                                                                                    |
| ---------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HSM unavailable**                | All tokenise and charge operations fail | **Fail closed** — return 503. Multi-AZ HSM cluster with ≥2 members makes this rare. Never fall back to software keys                                        |
| **Root key lost**                  | Total, unrecoverable data loss          | M-of-N shares in separate safes. **Test the restore annually** — an untested key backup is not a backup                                                     |
| **KEK compromised**                | Wrapped DEKs are at risk                | Rotate immediately. Re-wrap all DEKs under a new KEK. Ciphertext untouched, so this is hours not weeks                                                      |
| **Root key compromised**           | Everything is at risk                   | Full incident response. New ceremony, new key hierarchy, re-encrypt all cards, notify networks and regulators                                               |
| **Postgres primary lost**          | Writes stop                             | Synchronous replica, automatic failover. RPO 0, RTO under a minute                                                                                          |
| **Vault DB fully lost**            | Every saved card is gone                | PITR backups, encrypted with a separate backup KEK. **Restore tested quarterly.** Tokens are useless without the DB, so this is your worst non-key scenario |
| **Auth-tag mismatch on decrypt**   | One card undecryptable                  | Alert. Either corruption or tampering. Do not retry blindly. Ask the customer to re-enter                                                                   |
| **Token collision**                | Two cards share a token                 | Mathematically negligible with 256 bits of CSPRNG, but the DB unique constraint catches it. Regenerate and retry                                            |
| **Acquirer connector compromised** | Live cards leaking during transactions  | Egress allowlist limits destinations. Anomaly alert on unlisted egress. Rotate certs, rebuild from image                                                    |

### Backup rules

1. Backups are encrypted with a **different** KEK from live data, so a leaked live key does not unlock the archive.
2. Backups can **never** be restored into staging or development. Enforce with IAM policy, not with a wiki page.
3. Restore drills quarterly, in an isolated environment, with results written down.
4. Test key-share reassembly annually with the actual custodians and the actual safes. Discovering a corrupted smartcard during a real incident is the nightmare scenario.

---

## Part 16 — Migrating off the current card token tables

PayFlow already has `mst_card_token_details`, `mrt_card_token_details` and `card_token_audit`. Here is how the current model maps, and what has to change.

| Today                                         | Problem                                                                                  | New home                                                             |
| --------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `mst_card_token_details.enc_card_details`     | AES-GCM with no auth tag stored; IV is the merchant's fixed `aes_salt`                   | `card_secrets` — proper per-card DEK, random nonce, stored auth tag  |
| `mst_card_token_details.card_hash`            | Deterministic AES with a shared salt from `config_settings`; key derived from env config | `card_secrets.lookup_hash` — HMAC-SHA256 with an HSM-resident pepper |
| `mst_card_token_details.mask_card_details` | A pipe-joined holder/PAN/expiry string with a masked CVV appended — meaning CVV is handled just to build a stored value | `card_metadata` — structured fields, no CVV involvement anywhere |
| `mrt_card_token_details.card_token`           | 50-char alphanumeric from `generateAlphanumericKey()`                                    | `tokens.token` — 256-bit CSPRNG, prefixed, merchant-scoped           |
| `mrt_card_token_details.points`               | Loyalty points stored on the card record                                                 | Move to the main app. **The vault must not hold business data**      |
| `card_token_audit.enc_req` / `req`            | Stores request and response objects — high risk of containing card data                  | `audit_log` — identifiers only, never payloads                       |
| `config_settings.Card_token_AES256_algo_salt` | Crypto material in a normal collection                                                   | Delete. Lives in the HSM now                                         |

### Migration sequence

**Phase 0 — stop the bleeding (do this regardless of the vault project).** These are independent, cheap fixes worth shipping now:

1. Replace `utrModel.create({ ...decryptedData })` with an explicit field whitelist.
2. Move the card fields off `temp_order` into a separate variable that never goes near an `Order` write.
3. Capture and store `cipher.getAuthTag()`; use a random per-encryption IV. This is a **breaking format change**, so write a versioned envelope (`v2:nonce:tag:ciphertext`) and keep a `v1` read path during transition.
4. Audit `card_token_audit` for any historical rows containing PAN or CVV, and purge them.

These touch `src/shared/utils/crypt.js` and related security-critical files, so they need your explicit sign-off before I change anything.

**Phase 1 — dual write.** Vault runs alongside. Every new card goes to both old and new stores. Reads still come from the old path. Compare results in the background and alert on any mismatch.

**Phase 2 — backfill.** A job inside the CDE reads each `mst_card_token_details` row, decrypts with the legacy scheme, re-encrypts into `card_secrets`, computes the HMAC lookup hash, and creates `tokens` rows scoped per merchant. Rate-limited, resumable, fully audited. Old and new tokens both work.

**Phase 3 — cut over reads.** Main app switches to `/v1/proxy/charge`. Legacy code paths stay but are instrumented — any call to them alerts, so you can find the callers you missed.

**Phase 4 — decommission.** Once legacy paths have been silent for a full billing cycle, crypto-shred the old ciphertext, drop the columns, and remove the crypto material from `config_settings`. Then remove the main app from PCI scope and re-scope the assessment.

Expect Phase 2 to be the slow one. It is the only phase where a bug can lose customer cards, so it deserves the most testing and a reversible design.

---

## Part 17 — Build roadmap

| Phase | Deliverable                                                                              | Rough effort                                |
| ----- | ---------------------------------------------------------------------------------------- | ------------------------------------------- |
| **0** | Fix the current bugs (auth tag, fixed IV, utrModel spread, temp_order ordering)          | 1 week                                      |
| **1** | Infrastructure: CDE account, VPC, Postgres, CloudHSM, key ceremony                       | 3–4 weeks                                   |
| **2** | Crypto Service: wrap/unwrap, encrypt/decrypt, HMAC, unit tests with known-answer vectors | 2 weeks                                     |
| **3** | Vault API: tokenise, read metadata, delete, idempotency, scopes, audit                   | 3 weeks                                     |
| **4** | Collector + iframe SDK: hosted fields, postMessage protocol, CSP, accessibility          | 3 weeks                                     |
| **5** | Acquirer Connector: proxy/charge for the top 3 acquirers, then the rest                  | 4 weeks                                     |
| **6** | Network tokens: Visa VTS and Mastercard MDES, plus lifecycle webhooks                    | 4–6 weeks (TSP onboarding is the long pole) |
| **7** | Migration Phases 1–2                                                                     | 4 weeks                                     |
| **8** | Migration Phases 3–4, decommission legacy                                                | 3 weeks                                     |
| **9** | QSA engagement, pen test, remediation, ROC                                               | 8–12 weeks, overlapping                     |

Realistic total: **6–9 months** to a fully assessed vault, assuming a small dedicated team. The engineering is maybe half of it; infrastructure, ceremony, evidence and assessment are the rest. That ratio surprises people, and it is the main reason teams underestimate this project.

Two suggestions on sequencing. First, start the QSA conversation during Phase 1, not Phase 9 — their input changes your design cheaply at the start and expensively at the end. Second, start TSP onboarding early; Visa and Mastercard integration timelines are driven by their queues, not yours.

---

## Part 18 — Glossary

| Term                        | Meaning                                                                                             |
| --------------------------- | --------------------------------------------------------------------------------------------------- |
| **AAD**                     | Additional Authenticated Data. Context bound into a GCM ciphertext so it cannot be moved elsewhere  |
| **Acquirer**                | The merchant's bank, which submits transactions to the card network                                 |
| **AES-256-GCM**             | Symmetric authenticated encryption. Produces ciphertext + auth tag; needs a unique nonce every time |
| **AOC**                     | Attestation of Compliance. The signed summary of a PCI assessment                                   |
| **BIN / IIN**               | Bank Identification Number. First 6–8 digits of a PAN; identifies issuer, scheme, type, country     |
| **Blind index**             | A keyed hash of sensitive data that allows equality lookups without decryption                      |
| **CDE**                     | Cardholder Data Environment. Everything that touches card data, plus everything connected to it     |
| **CIT / MIT**               | Customer-Initiated / Merchant-Initiated Transaction. MITs need a reference to the original CIT      |
| **Cryptoperiod**            | The defined lifetime of a key before it must be rotated                                             |
| **Crypto-shredding**        | Deleting data by destroying its encryption key, making it unrecoverable even in backups             |
| **CVV / CVV2 / CVC2 / CID** | The 3–4 digit security code. **Must never be stored**                                               |
| **DEK**                     | Data Encryption Key. Encrypts the actual data. One per card in this design                          |
| **Detokenisation**          | Exchanging a token for the real PAN. Tightly restricted                                             |
| **DPAN**                    | Device/Token PAN. The card-like number a network token service issues                               |
| **Dual control**            | No single person can complete a sensitive key operation alone                                       |
| **Envelope encryption**     | Encrypt data with a DEK, then encrypt the DEK with a KEK                                            |
| **FPE**                     | Format-Preserving Encryption. Ciphertext keeps the shape of the input (AES-FF1 / FF3-1)             |
| **HSM**                     | Hardware Security Module. Tamper-resistant hardware that stores keys and performs crypto internally |
| **Issuer**                  | The customer's bank, which issued the card and approves or declines                                 |
| **KCV**                     | Key Check Value. A short digest proving you loaded the right key, without revealing it              |
| **KEK**                     | Key Encryption Key. Encrypts DEKs. Never leaves the HSM                                             |
| **Luhn**                    | The checksum algorithm that validates whether a card number is well-formed                          |
| **MDES / VTS**              | Mastercard and Visa's network tokenisation services                                                 |
| **mTLS**                    | Mutual TLS. Both client and server present certificates                                             |
| **Nonce / IV**              | A number used once. In GCM, reusing one with the same key is catastrophic                           |
| **PAN**                     | Primary Account Number. The card number itself                                                      |
| **PAR**                     | Payment Account Reference. Links all tokens for the same underlying card                            |
| **PCI DSS**                 | The card industry's security standard. PayFlow falls under it as a Service Provider                   |
| **Pepper**                  | A secret key mixed into a hash, stored separately from the data (in our case, in the HSM)           |
| **QSA**                     | Qualified Security Assessor. The auditor who signs off PCI compliance                               |
| **ROC**                     | Report on Compliance. The full assessment report                                                    |
| **SAD**                     | Sensitive Authentication Data — CVV, track data, PIN. Never storable after authorisation            |
| **SAQ**                     | Self-Assessment Questionnaire. SAQ A is the lightest; SAQ D the heaviest                            |
| **Scope reduction**         | Shrinking the set of systems subject to PCI DSS. The main commercial reason vaults exist            |
| **Split knowledge**         | No single person knows a complete key                                                               |
| **Token**                   | A meaningless reference that stands in for a PAN                                                    |
| **TSP**                     | Token Service Provider. The network service that issues network tokens                              |
| **WORM**                    | Write Once Read Many. Storage that cannot be altered or deleted within a retention window           |

---

## Appendix — Design decisions and their rationale

Kept together so you can defend each one in a review.

| Decision                            | Rationale                                                                                 | Rejected alternative                                                               |
| ----------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Random tokens, not FPE              | No mathematical link to the PAN; cannot be mistaken for a real card                       | FPE — only worth it for immovable legacy schemas                                   |
| One DEK per card                    | Enables crypto-shredding, makes nonce reuse structurally impossible, makes rotation cheap | One global key — a single point of total failure                                   |
| HMAC in the HSM for lookups         | Pepper never enters application memory, so app RCE does not enable brute force            | Deterministic encryption — leaks structure, and fixed nonces break GCM             |
| Postgres for the vault              | Column grants, real constraints, append-only triggers, familiar to assessors              | MongoDB — fine for orders, weaker for this                                         |
| Proxy-charge instead of detokenise  | Keeps the main app permanently out of PCI scope                                           | Return PAN to the app — undoes the entire benefit                                  |
| Cross-origin iframe for card entry  | Browser-enforced isolation; PayFlow XSS cannot reach card fields                            | Same-page inputs with client-side encryption — skimmable before encryption         |
| Tokens scoped per merchant          | A leak at one merchant does not expose another's customers                                | Global tokens — one leak affects everybody                                         |
| Fail closed when the HSM is down    | Refusing payments is bad; processing without proper key protection is worse               | Software crypto fallback — how keys end up in prod config                          |
| Hybrid with network tokens          | Legally required in India; better auth rates and free lifecycle management elsewhere      | Own vault only — non-compliant in India, and you rebuild card-updater yourself     |
| Vault holds no business data        | Smaller CDE, fewer reasons to change vault code, fewer people needing access              | Storing loyalty points on the card record, as today                                |
| Separate cloud account              | Hard IAM boundary; audit-friendly                                                         | Same account, different VPC — one IAM mistake collapses the boundary               |
| Per-card DEK cached ≤60 s in memory | Necessary for HSM throughput; bounded and documented                                      | No cache (HSM becomes the throughput ceiling) or long cache (unnecessary exposure) |
