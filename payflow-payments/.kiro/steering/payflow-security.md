---
inclusion: always
---

# PayFlow — Security Policy (HARD GATE)

These are non-negotiable constraints. Violation of any item below requires **explicit user approval** before proceeding.

## Files Requiring Explicit Approval to Modify

The following files/directories are security-critical. **STOP and ask the user** before making any edit:

- `src/shared/utils/crypt.js` — AES encryption/decryption
- `src/shared/utils/crypto.js` — crypto utilities
- `src/shared/utils/hash.js` — hashing functions
- `src/shared/utils/keystore.js` — key management
- `src/shared/middleware/rsaExpress.js` — RSA request/response encryption middleware
- `src/shared/middleware/rsaCrypto.js` — RSA crypto operations
- `src/middleware/intent.js` — merchant authentication (validateMerchant, validateMerchantHash)
- `src/middleware/securityHeader.js` — CSP/security headers
- `src/middleware/refund.js` — refund validation (money out)
- `src/middleware/refundAccess.js` — refund access control
- `src/modules/payment/order_calculations.js` — money math (fees, surcharge, TDR)
- `src/config.js` — contains crypto keys, CORS allow-lists, security config
- `.env` — secrets (never read, never commit)

## Hard Rules (Never Break)

1. **Never weaken authentication** — do not remove or bypass `validateMerchant`, `validateMerchantHash`, or any auth middleware from existing routes.
2. **Never expose encryption keys** — do not log, return in API responses, or hardcode keys. Reference by env var name only.
3. **Never disable CORS/CSP** — do not set `*` origins or remove CSP directives without explicit instruction.
4. **Never store raw card numbers in DB** — only masked format (`**** **** **** 1234`). Card data exists transiently in memory during processing only.
5. **Never skip refund validation** — refund endpoints must go through `validateRefund` + `checkRefundAccess` middleware.
6. **Never commit `.env`, credentials, or key files** — check `.gitignore` covers them.
7. **Money math changes need a test** — any change to `order_calculations.js` or fee/surcharge logic must include or update a Jest test proving correctness.
8. **Never reduce rate limiting** — if rate limiting is re-enabled, do not increase limits or remove it.
9. **Never weaken PII protection** — if `is_pii` flag is active, data must go through `encrypt()`/`decrypt()` from crypt.js.
10. **Input validation is mandatory** — every new endpoint must validate its input via Zod or Joi schema before processing. No unvalidated user input reaches business logic.

## When Reviewing Diffs

If a diff touches any of the security-critical files listed above:

- Summarize what changed and why
- Identify if the change weakens any security boundary
- Confirm the change does not expose secrets in logs/responses
- Verify encryption/decryption pairs remain consistent
