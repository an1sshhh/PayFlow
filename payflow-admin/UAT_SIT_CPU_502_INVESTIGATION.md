# UAT / SIT: 100% CPU, slow admin panel, ELB health-check failures and 502s

| | |
|---|---|
| **Date** | 2026-10-30 |
| **Scope** | `payflow_new_admin_panel` (Angular 21 frontend + Express 5 API in `server/`) |
| **Server runtime** | Node v24.22.2 (as reported) |
| **Code inspected** | branch `feature/open-pr-merging` (`develop` = commit `dc9686ca`, the Node-upgrade merge) |
| **Method** | Static code and build review, a local rebuild of the server bundle, and micro-benchmarks. **No access to UAT/SIT servers, ELB or CloudWatch.** |

---

## 1. TL;DR

1. **The code review does not show a single smoking gun.** The Node-upgrade PR (#466) changed only `engines` and `.npmrc`. No code or dependency changed, so the upgrade did not introduce a code-level regression by itself.
2. **The server does a lot of synchronous CPU work on one event loop**, and the ELB health check shares that loop. When the loop is busy, `/health` times out, the target is marked unhealthy, it drains, and users get 502. This is load-dependent and does not depend on the Node version.
3. **Two things can fail the health check even with an idle CPU:** root disk usage at 85% or more (the endpoint returns 500), and Node's 5 s keep-alive timeout being shorter than the ELB's 60 s idle timeout (sporadic 502).
4. **One real Node 22+ break exists in the code:** `crypto.createCipher` / `createDecipher` were removed. This breaks OTP saving and one card-decrypt path. It is a functional bug, not a CPU cause.
5. **The root cause cannot be confirmed from code alone.** Section 8 is a runbook for the cloud-team call. A 30-second CPU profile during a spike will settle it.

---

## 2. Confidence map

| Statement | Status |
|---|---|
| Node-upgrade PR #466 changed no code or dependencies | **Verified** (git diff) |
| Angular 21 build is compatible with Node 24.22 | **Verified** (CLI `engines`: `^20.19 \|\| ^22.12 \|\| >=24`; output is static files) |
| node-cron next-run calculation is cheap on Node 24 | **Measured** (0.6–1.4 ms per call) |
| `crypto.createCipher` / `createDecipher` do not exist on Node 24 | **Verified** (`typeof` is `undefined` on v24.16.0) |
| Every authenticated request runs a synchronous 100k-iteration PBKDF2 | **Verified in code**; 34 ms measured on Node 24.16, 47 ms on Node 22.12 (one run each, one machine) |
| `/health` runs `execSync` and returns 500 at disk usage of 85% or more | **Verified in code** |
| The server runs the 62 MB development-mode bundle | **Inferred** from `build.sh`; confirm on the server |
| Any one of these is *the* root cause on UAT/SIT | **Not proven.** Needs server-side data (Section 8). |

---

## 3. Ruled out or low-risk

| Suspect | Result |
|---|---|
| Node-upgrade PR introduced a code regression | No. Only `engines` and `.npmrc` changed. |
| Node 24 makes the per-request crypto slower | No. PBKDF2 was faster on 24.16 (34 ms) than on 22.12 (47 ms) on the same machine. |
| node-cron schedulers burn CPU | No. 0.6–1.4 ms per next-run calculation. The per-minute checkers are cheap DB polls. |
| Angular build or SSR on Node 24 | No. `angular.json` has no SSR or prerender target. `src/server.ts` is unused. |
| Library use of removed APIs (`new Buffer`, `SlowBuffer`, `process.binding`, `util.isX`) | Low risk. Pattern hits are in libraries (`lodash`, `safe-buffer`, `node-forge`, `unzipper` and others) that usually feature-detect these. I did not check each one individually. |

---

## 4. Findings that can drive CPU saturation and 502s

### F1. Synchronous 100k-iteration PBKDF2 on every authenticated request (high likelihood)

- **Where:** `server/services/crypto.js` (`decrypt`, `decryptCached`), used from `middleware/auth.js:40` and `middleware/rateLimiter.js` (`generateRateLimitKey`).
- **What:** `Cryptr` derives its key with `crypto.pbkdf2Sync(secret, salt, 100000, 32, 'sha512')` on the main thread. The code comment says "~50ms". The cache is only per request, so every request pays the cost again.
- **Measured here (12-core dev machine):** 34 ms on Node 24.16, 47 ms on Node 22.12.
- **Implication:** one Node process handles roughly 20–30 authenticated requests per second at best. A small cloud VM will likely be lower (this is my estimate, not a measurement). While the hash runs, nothing else runs, including `/health`.
- **Why it looks periodic:** at least six report pages auto-refresh with `interval(20000)`:
  - `sftp-scheduler-report.component.ts:637`
  - `reports-server/reports/order-transaction-report:110`
  - `reports-server/reports/transaction-report:118`
  - `reports/transactions:230`
  - `reports/order-transaction-report:139`
  - `reports/payout-transaction:213`

  Several users and tabs make synchronized bursts every 20 s. Two more pages poll with `setInterval` (`transactions/transactions.component.ts:741`, `reconcillation.component.ts:86`).
- **Why local is fast:** one user, a fast CPU, and no contention.

### F2. The health endpoint is coupled to the busy event loop and to disk usage (high likelihood)

- **Where:** `server/services/healthCheck.service.js` and the `/health` route in `server/app.js`.
- **Sync spawn:** `checkDiskSpace()` runs `execSync("df / | tail -1 | awk ...")`. That blocks the loop while it spawns a shell and three processes.
- **Middleware stack:** `/health` sits behind the whole stack: logger, CORS, `express-session` (default MemoryStore with `saveUninitialized: true`, so every probe creates a session), helmet, and body parsers. A slow stack means a slow probe.
- **Disk gate:** it returns **HTTP 500 when `/` usage is at or above `DISK_USAGE_THRESHOLD` (default 85)** (`config.js:60`). The ELB then marks the target unhealthy and drains it.
- **Why it could start after the upgrade:** a Node upgrade on the server and Jenkins leaves old installs, npm cache and build workspaces behind, which can push `/` over 85%. Usage that hovers around 85% (report temp files, logs) gives intermittent failures.

### F3. Scheduled heavy jobs, including a Chrome process per PDF (medium likelihood)

- **Report scheduler:** `server/reports-server/scheduler/report-scheduler.js` launches Chrome per PDF (about lines 965–972), using `/usr/bin/google-chrome` or `CHROMIUM_PATH`, with `--no-sandbox`. Excel generation uses `exceljs`.
- **Other launch sites:** `reports-server/utils/summaryPdfHelper.js`, `services/transactionsReportExport.service.js`, `services/eod_report_email.service.js` and `controllers/base.controller.js` also call `puppeteer.launch`.
- **Hourly job:** `cron.schedule('0 * * * *')` in `app.js` runs PGP decryption over SFTP for all merchants.
- **Funnel reports:** per-merchant cron (default `0 0 * * *`) with up to 6 retries at 1, 3, 10, 30 and 60 minutes, which creates a retry cadence if PDF generation fails.
- **Cheap per-minute pollers:** `SchedulerEngine.js:240` and `report-scheduler.js:1537` only query the DB.

### F4. Sporadic 502s from keep-alive mismatch (medium likelihood, independent of CPU)

- `server/app.js` never sets `keepAliveTimeout` or `headersTimeout`. Node's default keep-alive is 5 s; the ELB idle timeout is usually 60 s.
- When the ELB reuses a connection that Node just closed, it returns a 502 with `HTTPCode_ELB_502_Count` rising and no matching target 5xx.

### F5. The server artifact differs from a local run (amplifier, not the trigger)

- **Local:** `npm start` runs `nodemon app.js`, which is unbundled.
- **Server (inferred):** `build.sh` runs `npm run build`, which is `webpack --mode development`, and zips `server/build/`.
- **Measured when I rebuilt it here:**
  - single file **62 MB** (64,760,334 bytes), **2,414 `eval()`-wrapped modules** (webpack `eval` devtool), `minimize: false`
  - webpack warned "Conflicting values for 'process.env.NODE_ENV'", and `.env` sets `NODE_ENV=dev`
- **Effect:** higher memory and startup cost, and development-mode code paths in bundled libraries. It also existed before the upgrade.

### F6. Cron task accumulation in the funnel scheduler (minor)

- `controllers/funnel_report_scheduler.controller.js:233` calls `refreshFunnelSchedules` every 5 minutes. It `stop()`s and re-creates every active job.
- node-cron v4 keeps tasks in a registry that is only cleared by `destroy()`, not `stop()`, so tasks accumulate slowly. This is a slow leak.

---

## 5. Node 24 incompatibility found in the code

`crypto.createCipher` and `crypto.createDecipher` were removed in Node 22. I confirmed `typeof` is `undefined` on Node 24.16.0.

| File | Line | Impact |
|---|---|---|
| `server/models/otp_store.js` | 21, 33 | `pre('save')` and `pre('updateOne')` hooks throw, so storing an OTP fails |
| `server/controllers/merchant_controller.js` | 379 | `decryptCreditCardNumber` throws |
| `server/middleware/crypt.js` | 53, 59 | Dead code (`aesGcmEncryptWithIV` is never called) |

The fix is not a simple rename. Data written by `createCipher` used an MD5-based key derivation (`EVP_BytesToKey`), so a shim is needed to stay compatible with existing data.

---

## 6. Timeline and confounder

| Date | Event |
|---|---|
| 2026-10-25/26 | `9fca2534` "Add node version strict enforcer", merged as PR #466 (`dc9686ca`). `develop` tip. |
| 2026-10-29 | About 30 open PRs merged into `feature/open-pr-merging` (PR #310 through #467). |
| 2026-10-30 | PRs #310, #326 and #334 reverted on this branch. |

`develop` is 0 commits ahead and the working branch is 123 commits ahead of it. If UAT/SIT run anything other than `develop`, a large code drop lands in the same window as the Node upgrade. **Ask the cloud team for the exact commit or artifact build number running on each environment.**

---

## 7. Where the time goes (mechanism)

```
Browser (several tabs, 20s auto-refresh)
   -> ELB -> Node process (ONE event loop)
        each /api request: sync pbkdf2 (~35-50 ms+) + DB + response encryption
        scheduled jobs: Chrome/PDF, Excel, SFTP/PGP
        /health: execSync df  (queued behind the work above)
   -> health probe times out OR disk >= 85%  => 500
   -> target UNHEALTHY -> drained -> remaining target overloaded -> 502
```

---

## 8. Runbook for the cloud-team call (run in this order)

### Step 1. Is it really Node 24? PM2 and systemd often keep the old binary

```bash
PID=$(pgrep -f 'app.js' | head -1)
readlink -f /proc/$PID/exe
/proc/$PID/exe -v
tr '\0' '\n' < /proc/$PID/environ | grep -E '^(NODE_ENV|NODE_OPTIONS|UV_THREADPOOL_SIZE|PORT)='
```

### Step 2. Disk gate (30 seconds)

```bash
df -h / ; df -i /
curl -s -w '%{http_code} %{time_total}s\n' -o /dev/null localhost:$PORT/health
```

Usage of 85% or more means `/health` returns 500.

### Step 3. Who is hot during a spike?

```bash
top -H -b -n1 | head -15
mpstat 1 5                                   # watch %steal and %iowait
ps -eo pid,pcpu,rss,comm --sort=-pcpu | head
```

### Step 4. Event-loop probe while it is slow

```bash
for i in $(seq 1 20); do curl -s -o /dev/null -w '%{time_total}\n' localhost:$PORT/health; sleep 1; done
```

### Step 5. Decisive CPU profile, no restart needed

```bash
kill -USR1 $PID        # opens the inspector on 127.0.0.1:9229
# from your laptop: ssh -L 9229:127.0.0.1:9229 <server>
# open chrome://inspect -> Profiler -> record 30 s during a spike
```

Look for `pbkdf2Sync`, `execSync`, or Chrome/Excel-related frames. The bundle's `eval` wrappers keep module names in the stack, so the frames stay readable.

### Step 6. ELB and CloudWatch

- `HTTPCode_ELB_502_Count` vs `HTTPCode_Target_5XX_Count`, `UnHealthyHostCount`, `TargetResponseTime`.
- Health-check path, interval, timeout, healthy and unhealthy thresholds, matcher, and the idle timeout.
- If the instance is a t-family type: `CPUCreditBalance`.

### Step 7. Application logs

Search for:
- `missed execution` and `Possible blocking IO or high CPU` (node-cron)
- `uncaughtException — server kept alive` and `unhandledRejection`
- `createCipher is not a function`

### How to read the results

| Observation | Meaning |
|---|---|
| node main thread at 100%, profile shows `pbkdf2Sync` | F1 confirmed |
| `df` shows `/` at 85% or more, `/health` returns 500 | F2 disk gate. Clean disk, then fix the gate. |
| `chrome` processes at 100% | F3, scheduled PDF reports |
| high `%steal` or `CPUCreditBalance` at 0 | Instance is throttled. Resize or change instance type. |
| `java` at 100% | Jenkins builds share the host |
| 502s with no CPU spike and no unhealthy hosts | F4 keep-alive mismatch |
| `/proc/$PID/exe` is not v24.22.2 | The service uses a different Node than expected |

---

## 9. Proposed fixes (none applied yet)

| # | Change | Effect | Risk |
|---|---|---|---|
| 1 | Cache decrypted tokens across requests (LRU with TTL, keyed by the token string) | Largest CPU reduction | Low. Does not invalidate existing tokens. |
| 2 | Make `/health` the first route and replace `execSync` with a cached `fs.statfs`. **The disk-usage gate stays** (it is an earlier requirement). | Removes the health-check coupling | Low |
| 3 | `server.keepAliveTimeout = 65000; server.headersTimeout = 66000` | Removes keep-alive 502s | Low |
| 4 | Turn off webpack's `eval` devtool (`devtool: false`). **Not** `--mode production`, because `NODE_ENV` is baked into the app code from `.env` (see Section 13). | Smaller memory and startup cost | Low |
| 5 | Replace `createCipher` / `createDecipher` with an `EVP_BytesToKey` shim | Fixes OTP and card-decrypt on Node 22+ | Medium. Must decrypt existing data. |
| 6 | Run at least 2 Node processes per host (cluster or PM2) | One blocked loop no longer fails the target | Medium. Check the in-memory state (`blockedUsers`, sessions). |
| 7 | Move PDF and Excel generation off the request process (worker or queue) | Removes periodic spikes | Higher effort |

---

## 10. Questions for the cloud team

1. Which commit or build is deployed on UAT and SIT right now?
2. Is Jenkins building on the same host as the app, or on a separate agent?
3. Instance type and size? Burstable (t-family)?
4. How is the app started (PM2, systemd, Docker)? Which `node` binary and which `NODE_OPTIONS`?
5. Health-check config: path, interval, timeout, thresholds, matcher.
6. Load balancer type and idle timeout.
7. When did `/` disk usage last change? What was cleaned up or added during the Node upgrade?
8. Does `/usr/bin/google-chrome` still exist after the upgrade?

---

## 11. Minor and hygiene items

- `server/package-lock.json` still records `engines: node >=20, npm >=10`. It was not regenerated after the engines change. This is harmless.
- `engines` requires `>=24.22.1` with `engine-strict=true`. Any machine on an older Node, including this dev machine on v24.16.0, fails a fresh `npm ci`.
- `express-session` uses the default MemoryStore with `saveUninitialized: true`. From reading the library's behavior (not measured), it creates a session for every cookie-less request, including health probes, and the default store is not meant for production.
- `console.log` is replaced with a no-op in `app.js`, so `console.log` diagnostics will not show. Use `console.error` when debugging on the server.
- `uncaughtException` / `unhandledRejection` handlers keep the process alive, which can hide repeated errors. Check the logs for them.

---

## 12. How the measurements were taken

| Item | Detail |
|---|---|
| Local Node | v24.16.0 (OpenSSL 3.5.6), ICU 78.3; 12 cores |
| Node 22 comparison | v22.12.0 (OpenSSL 3.0.15), installed in a scratch folder outside the repo |
| PBKDF2 | `crypto.pbkdf2Sync('secret', salt64, 100000, 32, 'sha512')`, 20 iterations after warm-up, one run per version |
| node-cron | `TimeMatcher.getNextMatch`, 300 calls per expression, timezone `Asia/Kolkata` |
| Bundle | `webpack --mode development` using the repo's `webpack.config.js`, written to a scratch folder (took about 7 s) |
| Not done | The app was not started (it would connect to the configured MongoDB and run seeds), and no load test was run |

The numbers come from a fast dev machine. Use them for relative comparison, not as server predictions.

---

## 13. Changes made on branch `bugfix/uat-sit-cpu-502-fixes`

Branch created from `feature/open-pr-merging`. Nothing is pushed.

| # | Change | Files |
|---|---|---|
| 1 | Process-wide cache for decrypted auth tokens (max 500 entries, 5 min TTL, least-recently-used eviction). A failed decrypt is never cached. `jwt.verify` and the DB session check still run on every request. | `server/services/crypto.js` |
| 2 | `/health` registered before the logger, CORS, session and body-parser middleware. `execSync("df …")` replaced by `fs.promises.statfs('/')` with a 30 s cache. **The disk gate is unchanged**: the endpoint still returns 500 at or above `DISK_USAGE_THRESHOLD`. | `server/app.js`, `server/services/healthCheck.service.js` |
| 3 | `server.keepAliveTimeout = 65000`, `server.headersTimeout = 66000` | `server/app.js` |
| 4 | New `createLegacyCipher` / `createLegacyDecipher` (MD5 `EVP_BytesToKey`, byte-compatible with the removed Node API). Used by the OTP model and the card-number decrypt. The dead `aesGcmEncryptWithIV` function in `crypt.js` was removed (never called, used APIs that do not exist). | `server/utils/legacyCipher.js`, `server/models/otp_store.js`, `server/controllers/merchant_controller.js`, `server/middleware/crypt.js` |
| 5 | `devtool: false` in the webpack config | `server/webpack.config.js` |

### Why item 5 is not `--mode production`

`dotenv-webpack` bakes the `.env` value of `NODE_ENV` into the app's own code, and the app compares it at runtime:

- `modules/scheduler/utils/errorClassifier.js`: `IS_PROD = (process.env.NODE_ENV || '').toUpperCase() === 'PROD'`
- `controllers/base.controller.js`: environment detection for Golden OTP validation falls back to `process.env.NODE_ENV`

Webpack's production mode adds a second, competing definition of the same value (it already warns "Conflicting values for 'process.env.NODE_ENV'"). Switching the mode could silently change those checks, so only the `eval` devtool was removed.

### Verification

| Check | Result |
|---|---|
| New tests (legacy cipher, token cache, health check) | 25 pass on Node 24.16 |
| The same new tests against the original sources | 12 of the behaviour tests fail, as intended |
| Legacy cipher vs the real `crypto.createCipher` on Node 20.18 | 90 cases, 0 mismatches (both directions, aes-256-cbc, aes-128-cbc, aes-256-ecb) |
| Legacy cipher vs the OpenSSL CLI (`-md md5 -nosalt`) | Identical output for the test vector |
| `fs.statfs` vs `df /` on the dev machine | Same total, used and available GB; 37% in both |
| Rebuilt bundle | 62 MB → 56 MB; `eval()`-wrapped modules 2,414 → 0 |
| Baked `NODE_ENV` in app code before and after | Identical |
| `crypto.createCipher(` / `createDecipher(` left in the bundle | None |
| Full server suite | 160 pass, 1 fails: `tests/ga4-tags.property.test.js` "should reject payload with parameter key exceeding 100 chars". It fails identically (4 of 4 runs) on the original code and is unrelated to these changes. |

### Not verified

- The app itself was not started (it connects to MongoDB and runs seeds), so there was no load test and no end-to-end check of the OTP flow.
- Nothing was measured on UAT/SIT. The call runbook (Section 8) is still needed to confirm the root cause.
- Smoke-test on SIT after deploy: log in, request an OTP, open a merchant page that shows a card number, and watch `/health` latency and CPU for an hour.
