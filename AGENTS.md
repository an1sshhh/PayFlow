# PayFlow

PayFlow contains four applications. Run commands from the relevant application directory.

- For the earlier Angular admin panel, read [payflow-admin/AGENTS.md](payflow-admin/AGENTS.md) and [docs/FRONTEND.md](docs/FRONTEND.md).
- For the earlier Node.js API, read [payflow-server/AGENTS.md](payflow-server/AGENTS.md).
- For the payment server (merchant API, hosted payment pages, acquirers), read [payflow-payments/local/README.md](payflow-payments/local/README.md) and [payflow-payments/CLAUDE.md](payflow-payments/CLAUDE.md). It is an exact copy of the VePay host page: only `local/` and the `DB_URL` setting in `src/config.js` are ours, so do not change its requests, responses or behaviour without the owner's decision.
- For the admin panel that belongs to payflow-payments, read [payflow-admin-panel/local/README.md](payflow-admin-panel/local/README.md) and [payflow-admin-panel/CLAUDE.md](payflow-admin-panel/CLAUDE.md). It is an exact copy of the VePay admin panel (Angular panel, `server/`, `email_service/`, `scheduler/`) and shares the payflow-payments database. The same rule applies: only `local/` is ours.
- Both copies keep the originals' weaknesses on purpose, listed in [docs/INHERITED-VULNERABILITIES.md](docs/INHERITED-VULNERABILITIES.md). Do not fix them without the owner's decision.
- payflow-admin and payflow-server are the earlier PayFlow panel and API. Do not run payflow-server with its current `.env`: the `payflow` database there now belongs to payflow-payments and payflow-admin-panel, and its collections have different shapes.
- For changes spanning payflow-admin and payflow-server, check [docs/CONTRACT.md](docs/CONTRACT.md) and keep the API, panel models and contract in sync.

The plans and session reports in docs/reference-port record earlier work. Use the current application guides for the supported features.
