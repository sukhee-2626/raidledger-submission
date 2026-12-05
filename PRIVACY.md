# Privacy & Data Handling Policy

RaidLedger is a local-first workflow engine and deterministic testbed. It is designed to operate without user accounts, cloud telemetry, or real-game credentials.

## Data collected and stored

- **Local SQLite databases (`data/engine.db`, `data/mock.db`):** Store workflow definitions, run cursors, step intents, event logs, and simulated game state on your local machine.
- **No real-game credentials:** RaidLedger never requests, stores, or transmits Clash of Clans or Supercell account credentials, tokens, or device identifiers.
- **No analytics or telemetry:** Neither the Studio (`web/`) nor the server (`server/`) sends usage analytics, crash reports, or tracking cookies to any third party.

## Optional external webhooks

- **Discord alerts (`DISCORD_WEBHOOK_URL`):** If configured, RaidLedger sends run completion and guardrail alert summaries to your specified Discord webhook URL. Without it, alerts remain `LOCAL_ONLY` in the local database.
- **Secret handling:** Webhook URLs are stored server-side only, validated against an explicit HTTPS Discord webhook prefix, and returned masked in API responses (`GET /api/settings`).

## Data retention and deletion

- Run `npm run reset` (or `POST /api/demo/reset` when no run is active) to wipe local run history and reset the testbed to its initial seeded state.
- Deleting the `data/` directory removes all locally persisted state.
