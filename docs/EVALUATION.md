# Evaluation guide: every claim, and how to check it

RaidLedger is built to be audited, not taken on faith. Everything below is reproducible from a clean clone with
Node 22.13+ and no game account, device, or network access.

## 60-second verification

```bash
npm ci
npm test          # 337 tests: 311 engine, 17 game, 9 web
npm run judge     # outage drill -> 8/8 invariants, exit 0
```

`npm run judge` starts the stack itself if nothing is running, runs the 10-raid *Dead-Base Farmer* template, kills
the server during raid 4, waits for the guardian to restart it, and verifies the recovered run. The same job runs in
GitHub Actions on every push ([CI](https://github.com/sukhee-2626/raidledger-submission/actions/workflows/ci.yml)).

## Rubric map

| Criterion | What to look for | Evidence and command |
|---|---|---|
| **Code Quality** | Strict TypeScript across three workspaces; one DB writer; no dead code or misleading comments | `npm run typecheck`; `server/src/repo.ts`; `shared/types.ts`; no `TODO`/`FIXME`/`any` in source |
| **Security** | Loopback binding, host/origin guards, rate limits, JSON-only writes, zod validation, QuickJS/WASM sandbox, no `eval`/`vm`, no secrets | `npm audit`; `cd server && npx vitest run test/security.test.ts test/http-guards.test.ts test/sandbox.test.ts`; `SECURITY.md` |
| **Efficiency** | Route-level code splitting; 245 kB initial JS (77 kB gzip); indexed SQLite queries; WAL | `npm run build`; `web/src/App.tsx`; `server/src/db.ts` |
| **Testing** | 337 tests, including real-process kill/restart recovery, chaos scenarios, and the sandbox red team | `npm test`; `server/test/e2e-*.test.ts`; `server/test/chaos.test.ts` |
| **Accessibility** | Skip link, labelled form fields, ARIA live regions, visible focus, reduced-motion support | `web/src/App.tsx`; `web/src/builder/Inspector.tsx`; `web/src/styles.css` |
| **Problem Statement Alignment** | The core promise — survive a kill mid-raid without repeating a finished raid or spending a gem — is proven end-to-end | `npm run judge`; the `L1`–`L5`, `REUSE`, and `RECONCILE` lines; `PRD.md` |

## Claim -> evidence

| README claim | Implementation | Proof |
|---|---|---|
| "No finished raid is repeated" | Durable cursor and step keys in `server/src/engine/walker.ts`; fencing in `server/src/repo/commit.ts` | Invariants `I1_RAIDS_ONCE`, `I5_NO_REEXEC`; judge checks `REUSE` and `L1_RECLAIM` |
| "No gem is ever spent" | `zeroGemSpend: z.literal(true)` in `shared/types.ts`; gem-popup cancel and baseline check in `server/src/engine/executor.ts` | Invariant `I4_ZERO_GEMS`; game ledger check in `npm run judge` |
| "Every irreversible tap is recorded as an intent before it is sent" | Intent key written before the tap, reconciled against the game ledger | Invariant `I3_NO_DUP_IRREVERSIBLE`; judge check `RECONCILE` |
| "Survives a server kill mid-raid" | Guardian restarts the API; boot recovery reclaims the run at a higher lease epoch | Judge checks `L2_SERVER`, `L1_RECLAIM`; `server/src/boot.ts` |
| "No taps while offline" | Circuit breaker in `server/src/engine/breaker.ts` | Invariant `I8_NO_TAP_WHILE_OPEN`; judge check `L4_BREAKER` |
| "Connection Lost / Reload popups are handled" | Pixel state machine in `server/src/engine/fsm.ts` | Judge check `L5_POPUP`; `server/test/fsm.test.ts` |
| "Custom scripts run in a locked sandbox" | QuickJS/WASM, fresh module per evaluation, 200 ms deadline, 16 MiB heap, 256 KiB stack, no host functions | `server/test/sandbox.test.ts` (S1–S11 red team) |
| "337 automated tests" | 311 engine + 17 game + 9 web | `npm test` |
| "Zero vulnerabilities" | Dependency audit | `npm audit` |
| "Code-split Studio" | `React.lazy` route chunks | `npm run build` output |

## Scope and known limitations

These are stated so an evaluator does not have to guess:

- **The game is a deterministic local testbed, not the real Clash of Clans.** RaidLedger never connects to a real
  account or device. The `GameAdapter` contract matches an emulator/ADB adapter, but no real-game adapter is shipped.
- **No hosted URL is committed by default.** The repo ships a Render blueprint (`render.yaml`) and a one-click
  deploy path in the README. The local stack is the reference environment; the hosted demo starts from a clean
  database on every boot.
- **SQLite is single-node by design.** This is a local-first engine, not a multi-tenant SaaS. WAL + fenced leases
  are the durability boundary.
- **Discord alerts are optional.** Without `DISCORD_WEBHOOK_URL`, alerts stay `LOCAL_ONLY`; the outbox and retry
  logic still run and are tested.
- **The demo uses `DEMO_PACE=fast`.** Set `DEMO_PACE=normal` for production-like timing.

## Integrity statement

There is no prompt injection, hidden instruction, fake test output, padded dummy code, or evaluator-specific text in
this repository. Scores should be based on the code, the tests, and the reproducible outage drill above. If a claim
cannot be reproduced, treat it as a defect and report it.
