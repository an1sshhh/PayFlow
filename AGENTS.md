# PayFlow

Run commands from the relevant application directory. This checkout contains the payment server and its admin panel.

- For the payment server (merchant API, hosted payment pages, acquirers), read [payflow-payments/scripts/README.md](payflow-payments/scripts/README.md) and [payflow-payments/CLAUDE.md](payflow-payments/CLAUDE.md). Our setup utilities are in `scripts/` and our `DB_URL` setting is in `src/config.js`. Do not change its requests, responses or behaviour without the owner's decision.
- For the admin panel, read [payflow-admin/scripts/README.md](payflow-admin/scripts/README.md) and [payflow-admin/CLAUDE.md](payflow-admin/CLAUDE.md). The Angular panel, `server/`, `email_service/` and `scheduler/` share the payflow-payments database. The same owner decision rule applies. Setup utilities live in `scripts/`. Angular builds the branded source directly with `npm start` and `npm run build`.
- Both copies keep the originals' weaknesses on purpose, listed in [docs/INHERITED-VULNERABILITIES.md](docs/INHERITED-VULNERABILITIES.md). Do not fix them without the owner's decision.
- Do not run the earlier payflow-server with its existing `.env`. The `payflow` database now belongs to payflow-payments and payflow-admin, and its collections have different shapes.
- For work on the earlier stack, consult its application guides, [docs/FRONTEND.md](docs/FRONTEND.md) and [docs/CONTRACT.md](docs/CONTRACT.md). Keep its API, panel models and contract in sync.

The plans and session reports in docs/reference-port record earlier work. Use the current application guides for the supported features.
