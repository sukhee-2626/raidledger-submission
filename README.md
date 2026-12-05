<div align="center">

<img src="docs/assets/banner.svg" alt="RaidLedger: raids that survive the crash. Raid 4 loses its connection, resumes, and the queue continues." width="100%"/>

<br/>

**A visual raid automation engine for Clash of Clans–style farming that keeps raiding through disconnects, popups and restarts.**<br/>
Design the raid loop on a canvas, lock it in, and go offline. If the network drops or the engine is killed mid-raid,
it picks up exactly where it stopped. No finished raid is repeated and no gem is ever spent.

<br/>

[![Tests](https://img.shields.io/badge/tests-337%20passing-4c9a14?style=flat-square)](#proof)
[![Invariants](https://img.shields.io/badge/invariants-8%2F8%20green-4c9a14?style=flat-square)](#proof)
[![Gems](https://img.shields.io/badge/gems%20spent-0%20%C2%B7%20locked-e8940c?style=flat-square)](#safety)
[![Sandbox](https://img.shields.io/badge/scripts-QuickJS%20%2F%20WASM-a41ec0?style=flat-square)](#safety)
[![CI](https://github.com/sukhee-2626/raidledger-submission/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/sukhee-2626/raidledger-submission/actions/workflows/ci.yml)
[![CodeQL](https://github.com/sukhee-2626/raidledger-submission/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/sukhee-2626/raidledger-submission/actions/workflows/codeql.yml)
<br/>
![Node](https://img.shields.io/badge/Node-22-339933?style=flat-square&logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white)
![React Flow](https://img.shields.io/badge/React%20Flow-12-1d1638?style=flat-square)
![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?style=flat-square&logo=sqlite&logoColor=white)

[Problem](#problem) · [Raid 4](#story) · [Recovery](#recovery) · [Builder](#builder) · [Safety](#safety) ·
[Debugging](#debugging) · [Architecture](#architecture) · [Quickstart](#quickstart) · [Proof](#proof) ·
[Evaluate](docs/EVALUATION.md) · [90-second demo](docs/DEMO.md) · [Deploy](docs/DEPLOY.md)

</div>

> **Judge's 60-second path:** `npm ci && npm run judge` runs the 10-raid template, kills the server mid-raid, and
> prints **8/8 invariants pass**. `npm test` runs **337 tests**. No game account, device, or network access is needed.
>
> **Scope, stated plainly:** the bundled game is a deterministic testbed; RaidLedger never connects to the real game.
> See the [evaluation guide](docs/EVALUATION.md) for the claim-to-code map and known limitations.

<a id="problem"></a>

## <img src="docs/assets/icons/castle.svg" width="28" align="absmiddle"/> The problem

> **Unbreakable Clash of Clans Visual Raid Automation Engine**
>
> Farming resources, running back-to-back raids, retraining armies and keeping builders busy while you are offline
> is repetitive and slow. Click-macros and fragile scripts break the moment the game disconnects, shows a
> *Connection Lost* or *Reload* popup, lands on a low-loot base, or the emulator restarts mid-session. They either
> die silently or click blindly, wasting troops and trophies. Players need an n8n-style visual workflow engine to
> design, lock in and queue multi-raid routines that recover on their own and run reliably while they are away.

RaidLedger treats every raid step like a bank transaction. Each step is written to a durable ledger before the next
one starts, every irreversible tap is recorded as an intent before it is sent, and every recovery can be checked
afterwards against eight invariants.

### Who it's for, and the impact

**Primary user:** a Clash-style player who runs 20–40 farming raids a day and loses progress when a macro dies on a
*Connection Lost* popup, a low-loot base, or an emulator restart.

**Bottom-up estimate (explicitly an estimate):** 30 raids/day × ~3 minutes of active attention per raid is about
90 minutes/day. RaidLedger reduces that to one setup plus exception checks; at 60–80 minutes saved per day, that is
**30–40 hours/month** returned to the player. The same durable-execution pattern applies to any long-running device
automation — RPA, device farms, unattended test rigs — where a crash must not repeat an irreversible action.

**What it deliberately is not:** a real-game client, an account service, or a multi-tenant SaaS. The game is a
deterministic local testbed so every outage is reproducible and every recovery claim is checkable.

<a id="story"></a>

## <img src="docs/assets/icons/story.svg" width="28" align="absmiddle"/> Raid 4: the outage, step by step

The player wires six blocks before going offline. The bundled **Dead-Base Farmer ×10** template is exactly this graph:

```mermaid
flowchart LR
  A["Verify army<br/>& spells"] --> B["Search<br/>for match"]
  B --> C{"Gold + Elixir > 800k<br/>and dead base?"}
  C -- no --> N["Click Next"] --> C
  C -- yes --> D["Deploy saved<br/>pattern"]
  D --> E["Return home<br/>& retrain"]
  E --> W["Dump loot<br/>into walls"]
  W --> L{"Loop<br/>10 raids"}
  L -- next raid --> A
```

Halfway through raid 4, the network drops and the server is killed:

| Moment | What happens | How RaidLedger handles it |
|---|---|---|
| Raids 1–3 | Complete | Every step committed to SQLite (WAL, `synchronous=FULL`) before the next begins |
| Raid 4, deploy | Intent written | The `r4/deploy` intent key is stored **before** the tap is sent |
| Raid 4 | Wi-Fi drops | Circuit breaker opens, the run waits on the network, and **no taps are sent while offline** |
| Raid 4 | Server killed | The guardian restarts it; boot recovery reclaims the run under a higher fencing epoch |
| Raid 4 | Reconcile | Asks the game ledger, then the screen, *"did that battle happen?"* If yes, the run moves on **without redeploying** |
| Raid 4 | *Reload* popup | The screen state machine recognises the frame, taps Reload and re-checks the screen |
| Raids 4–10 | Resume | Raids 1–3 are reused, not replayed; the queue finishes 10/10 |
| End | Report | A recovery report, all eight invariants green, 0 gems spent, and a Discord alert |

<a id="recovery"></a>

## <img src="docs/assets/icons/recovery.svg" width="28" align="absmiddle"/> Survives what breaks macros

| What goes wrong | What keeps the run alive | Where |
|---|---|---|
| Worker process killed | Leases with heartbeats; the supervisor respawns it and the run is reclaimed with `epoch + 1` | `server/src/supervisor.ts`, `server/src/repo.ts` |
| Server killed or rebooted | A guardian process restarts it; boot recovery requeues orphaned runs | `scripts/guardian.ts`, `server/src/boot.ts` |
| Network drop | Per-run circuit breaker, jittered health probes, and the step retried on the *same* attempt | `server/src/engine/breaker.ts` |
| Connection Lost / Reload popups, frozen emulator | Pixel-based screen state machine with a recovery table; frozen frames trigger an app restart | `server/src/engine/fsm.ts` |
| Crash between a tap and its checkpoint | Intent, act, confirm: the stable intent key is reconciled via the game ledger or the screen and **never re-tapped** | `server/src/engine/executor.ts` |
| A stale worker waking up late | Every write is fenced by lease epoch inside one `BEGIN IMMEDIATE` transaction | `server/src/repo.ts` |
| Schedule due while offline | Durable cron that fires **exactly once** on recovery | `server/src/scheduler.ts` |

<a id="builder"></a>

## <img src="docs/assets/icons/builder.svg" width="28" align="absmiddle"/> A visual raid builder

- **n8n-style canvas** on React Flow, with a palette of 14 blocks: `trigger`, `read_village`, `verify_army`,
  `train_army`, `search_match`, `condition`, `script_condition`, `click_next`, `deploy_pattern`, `return_home`,
  `wall_dump`, `delay`, `loop` and `notify`.
- **Branch on game state:** loot thresholds, dead base, trophy range, army readiness and storage caps.
  **Loop** over raids, **delay** between steps and replay **saved deployment patterns**.
- **Lock & Queue** publishes an immutable, content-hashed version, so a run always executes the exact graph it was given.
- **Schedules** take a cron expression and preview the next three fire times. Graph validation is shared by the
  server and the editor, so the UI never accepts a graph the engine would reject.

Source: `web/src/pages/BuildPage.tsx` · `web/src/builder/` · `shared/graph.ts` · `shared/templates/`

<a id="safety"></a>

## <img src="docs/assets/icons/safety.svg" width="28" align="absmiddle"/> Safe by construction

| Guardrail | Default | Why it matters |
|---|---|---|
| **Zero-gem lock** | Always on, cannot be disabled | Gem popups are cancelled; any gem spend aborts the run |
| **Screen assertion before every tap** | Always on, cannot be disabled | No blind clicking: a tap is sent only on the expected screen |
| Max raids | 10 (1–25) | Bounded loops |
| Minimum trophy floor | 1800 | Checked before every search and deploy |
| Max consecutive skips | 15 | Stops endless *Next* cycles on low-loot streaks |
| Tap rate · run deadline | 5/s · 60 min | No runaway input |

**Custom scripts run in a locked sandbox.** User snippets for loot checks and targeting run in QuickJS compiled to
WebAssembly, in a fresh module for each evaluation. Limits are a 200 ms deadline, a 16 MiB heap and a 256 KiB stack,
with no host access at all: no `require`, `fetch`, `process`, timers or engine handles. A broken script fails closed
to `no` and the run continues. An 11-case red-team suite (infinite loop, memory bomb, recursion, prototype pollution,
constructor escape and more) runs in the test suite and from the Lab page.

Source: `server/src/sandbox/` · `shared/types.ts` (`Guardrails`)

<a id="debugging"></a>

## <img src="docs/assets/icons/replay.svg" width="28" align="absmiddle"/> See every step

- **Live run board:** the workflow graph lights up running, retried, paused and blocked steps over SSE, and
  catches up after a reconnect.
- **Step-by-step replay** with before and after screenshots, plus a **Vision X-Ray** overlay showing what the
  classifier and OCR read.
- **Raid ledger:** loot, trophies, stars, skips and walls per raid, with a badge on every recovered raid.
- **Recovery reports:** one incident card per outage, covering downtime, reused raids, reconciled intents and popups handled.
- **Templates** to start from, a **Fault Lab** to inject outages, and **Discord alerts** with retries and rate-limit handling.

Source: `web/src/pages/RunPage.tsx` · `RunsPage.tsx` · `LabPage.tsx` · `AlertsPage.tsx` · `server/src/alerts/outbox.ts`

<a id="architecture"></a>

## <img src="docs/assets/icons/architecture.svg" width="28" align="absmiddle"/> Architecture

```mermaid
flowchart LR
  UI["Studio UI<br/>React + React Flow · :5173"] -- "REST + SSE" --> API
  subgraph ENGINE["Guardian → Express API :4000"]
    API["API · scheduler · alert outbox"] --> SUP["Supervisor"]
    SUP --> W["Worker<br/>walker · executor · screen FSM · breaker"]
    W --> QJS["QuickJS / WASM sandbox"]
    API --- DB[("SQLite WAL<br/>engine.db")]
    W --- DB
  end
  W --> GA["GameAdapter<br/>pixels in, taps out"]
  GA -- "/health · /screen.png · /input/* · /ledger/:key" --> GAME["Deterministic raid testbed :4010<br/>network drop · popups · freeze"]
```

<details>
<summary><b>Why an irreversible tap can never happen twice</b></summary>

```mermaid
sequenceDiagram
  participant W as Worker
  participant DB as engine.db
  participant G as Game
  W->>DB: record intent r4/deploy
  W->>G: deploy {intentKey}
  Note over W: process killed here
  W->>DB: new worker (epoch + 1) finds the open intent
  W->>G: GET /ledger/r4/deploy
  G-->>W: applied
  W->>DB: intent APPLIED (source: ledger), no second tap
```
</details>

<details>
<summary><b>Design choices</b></summary>

| Instead of | RaidLedger uses | Because |
|---|---|---|
| PostgreSQL + Redis queue | SQLite in WAL mode with fenced leases | One crash-safe file, with each step and its events committed atomically; nothing extra to install |
| isolated-vm | QuickJS compiled to WebAssembly | No native addon; hard memory, stack and time limits; zero host surface |
| ADB + OpenCV on an emulator | A deterministic testbed that serves PNG frames and takes taps, read by a pure-TS classifier, OCR and dHash | Every outage is reproducible; the `GameAdapter` contract matches a device, so an ADB adapter can drop in |
| WebSockets | Server-Sent Events with replay | One-way live updates that resume after reconnect |
</details>

<a id="quickstart"></a>

## <img src="docs/assets/icons/quickstart.svg" width="28" align="absmiddle"/> Quickstart

Requires **Node 22.13 or later**. Optionally copy `.env.example` to `.env` to change ports or add a Discord webhook.

```bash
git clone https://github.com/sukhee-2626/raidledger-submission.git
cd raidledger-submission
npm ci
npm run demo:fresh   # fresh data; the guardian starts the game (:4010), API (:4000) and worker
npm run dev:web      # Studio UI at http://localhost:5173
```

**No local install?** The repo ships a Render blueprint —
[deploy your own](https://render.com/deploy?repo=https://github.com/sukhee-2626/raidledger-submission). The free plan
starts from a clean demo database on every boot.

| Command | What it does |
|---|---|
| `npm run demo:fresh` | Reset data and start the full stack under the guardian |
| `npm run dev:web` | Start the Studio UI |
| `npm run judge` | One-command outage drill: runs the 10-raid template, cuts the network and kills the server during raid 4, then checks all eight invariants (exit 0 = survived) |
| `npm run verify [runId]` | Print the invariant table for a run |
| `npm test` | Run all 337 tests across `server`, `mock`, and `web` |
| `npm run typecheck` | Strict TypeScript across `server`, `mock`, and `web` |
| `npm run build` | Build the code-split production Studio bundle (`web/dist`) |
| `npm start` | Serve `web/dist` and proxy `/api/*` on a single port (`PORT`, default `8080`) |

**Try to break it:** in the Studio, open **Build**, load *Dead-Base Farmer ×10* and press **Lock & Queue**. Then
open the **Lab** and use *Kill worker*, *Kill server*, *Network down*, *Gem popup trap*, *Low-loot streak* or
*Emulator freeze*, or the one-click full outage drill. When the run finishes, open its recovery report and invariants.

<a id="proof"></a>

## <img src="docs/assets/icons/proof.svg" width="28" align="absmiddle"/> Proof

**337 automated tests** (311 engine, 17 game, 9 web), including end-to-end kill-and-restart recovery, chaos
scenarios, the sandbox red team and static security scans. Every run can be checked against eight invariants,
computed the same way by `GET /api/runs/:id/invariants` and `npm run verify`:

| Invariant | Guarantee |
|---|---|
| `I1_RAIDS_ONCE` | Each completed raid exactly once, contiguous from 1 |
| `I2_BATTLE_PER_RAID` | Exactly one battle in the game per completed raid |
| `I3_NO_DUP_IRREVERSIBLE` | Every applied intent maps to one game effect, and no effect exists without an intent |
| `I4_ZERO_GEMS` | Zero gems spent, in the game and in the engine |
| `I5_NO_REEXEC` | No step completed twice |
| `I6_WALLS_MATCH` | Engine wall upgrades equal game wall upgrades |
| `I7_EPOCH_MONOTONIC` | Lease epochs never go backwards, so fencing holds |
| `I8_NO_TAP_WHILE_OPEN` | No tap while the circuit breaker is open |

<details>
<summary><b>Security hardening</b></summary>

- API and game bind to `127.0.0.1`. CORS only allows the Studio origin, and any mutating request that isn't JSON gets a 415.
- Every request body is validated with zod, with a 256 kb limit. Responses send `nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`.
- Frames are served only by 64-hex content hash (no path traversal). Webhooks must be `https://discord.com/api/webhooks/` URLs (no SSRF).
- There is no `eval`, `new Function`, `vm` or `vm2` anywhere, and worker code cannot reach the game's admin endpoints. Tests enforce both.
</details>

<details>
<summary><b>Repository layout</b></summary>

```
server/src/
  engine/      walker · executor (intents, guardrails) · fsm · breaker · chaos · nodes/
  vision/      png · classify · ocr · dhash · observe
  sandbox/     quickjs · runner (child process) · red team
  alerts/      Discord outbox · formatter
  repo.ts      the only database writer (fenced, one transaction per step)
  api.ts · sse.ts · scheduler.ts · supervisor.ts · worker.ts · boot.ts · invariants.ts
web/src/       pages (Build · Runs · Run · Lab · Alerts) · builder (React Flow nodes) · live stream
mock/src/      deterministic raid testbed: rules · renderer · chaos · HTTP API
shared/        zod contracts · graph validation · game contract · templates
scripts/       guardian · outage drill · verify · reset
```
</details>

<details>
<summary><b>Governance & policies</b></summary>

- [Evaluation Guide](docs/EVALUATION.md) — 60-second verification, rubric map, claim-to-code evidence, and known limitations
- [Security Policy](SECURITY.md) — trust boundaries, HTTP/sandbox controls, and private vulnerability reporting
- [Privacy & Data Handling Policy](PRIVACY.md) — local-only SQLite storage, zero telemetry, and webhook secret handling
- [Support Policy](SUPPORT.md) — supported Node runtime, issue templates, and troubleshooting
- [Contributing Guide](CONTRIBUTING.md) — local setup, PR checks, and engine correctness rules
- [Code of Conduct](CODE_OF_CONDUCT.md) & [MIT License](LICENSE)
</details>

---

> **Fan content disclaimer.** RaidLedger is a non-commercial, educational project. It is not affiliated with, endorsed, sponsored or specifically approved by Supercell, and Supercell is not responsible for it. *Clash of Clans* is a trademark of Supercell. The game sprites in `mock/assets/` are Supercell material, used here under the Fan Content Policy; the banner and icons are original artwork. RaidLedger never connects to the real game or any account. See [Supercell's Fan Content Policy](https://supercell.com/en/fan-content-policy/).
