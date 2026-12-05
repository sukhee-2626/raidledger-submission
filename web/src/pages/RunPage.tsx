/**
 * Live Run Board (/runs/:id) — HERO SHOWCASE (PRD §9.4, B-07/B-08/B-09).
 * - Top command bar: status, Pause/Resume/Cancel, Clash KPI pills (Raids, Gold, Elixir, Dark, Trophies, Gems=0),
 *   and live 8-Invariant (I1–I8) proof pill strip.
 * - Left column: Read-only React Flow v12 graph (reusing RaidNode + LoopBackEdge + workflowDefToFlow) with live
 *   SSE node highlighting, plus compact Raids Ledger & Recovery Reports tabs.
 * - Right column: Clash Tablet Device Bezel with live /api/game/screen.png (SSE + 1s refresh) OR historical
 *   /api/frames/:sha snapshot, plus Vision X-Ray SVG overlay drawing SCREEN_ANCHORS, OCR_REGIONS, INDICATORS,
 *   and BUTTONS from shared/game-contract.ts.
 * - Bottom panel: Clickable Time Machine frame thumbnails + filterable newest-first live SSE Event Timeline.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Pause,
  Play,
  Radio,
  ShieldCheck,
  Square,
  XCircle,
} from 'lucide-react';
import {
  BUTTONS,
  FRAME_H,
  FRAME_W,
  GLYPH_ADVANCE,
  GLYPH_H,
  INDICATORS,
  OCR_REGIONS,
  PALETTE,
  SCREEN_ANCHORS,
  type ClassifiedScreen,
} from '../../../shared/game-contract';
import {
  api,
  HttpApiError,
  type EngineEvent,
  type InvariantResult,
  type Observation,
  type RecoveryReport,
  type RunDetail,
  type StepView,
  type SystemStatus,
} from '../api';
import { LoopBackEdge } from '../builder/LoopBackEdge';
import { RaidNode } from '../builder/RaidNode';
import { workflowDefToFlow, type RaidFlowEdge, type RaidFlowNode } from '../builder/serialize';
import { StatusMark } from '../components/StatusMark';
import { runStatusToUi, stepStatusToUi, type UiStatus } from '../lib/derive';
import type { RunLens } from '../router';
import { subscribeStream } from '../sse';

// Module-scope React Flow registries
const nodeTypes = { raid: RaidNode };
const edgeTypes = { loopBack: LoopBackEdge };
const RUN_FIT_VIEW_OPTIONS = { padding: 0.14 } as const;
const RUN_PRO_OPTIONS = { hideAttribution: true } as const;
const LEFT_TABS: readonly LeftTab[] = ['graph', 'raids', 'reports'];

export interface RunPageProps {
  runId: string;
  lens: RunLens;
  stepId: string | null;
  onToast?: (tone: 'info' | 'error', text: string) => void;
  onHeaderSlot?: (slot: ReactNode) => void;
  system?: SystemStatus | null;
}

interface CapturedFrame {
  key: string;
  sha: string;
  phase: 'before' | 'after';
  step: StepView;
  obs: Observation | null;
}

type EventCategory = 'all' | 'steps' | 'intents' | 'vision' | 'chaos' | 'guardrails';
type LeftTab = 'graph' | 'raids' | 'reports';

const ACTIVE_RUN_STATUSES = new Set(['PENDING', 'RUNNING', 'WAITING']);

function fmtNum(n: number): string {
  return n.toLocaleString();
}

function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function fmtElapsed(startedAt: number | null, completedAt: number | null, nowMs: number): string {
  if (!startedAt) return 'Queued';
  const end = completedAt ?? nowMs;
  const sec = Math.max(0, Math.floor((end - startedAt) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

function fmtClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function eventMatchesCategory(ev: EngineEvent, cat: EventCategory): boolean {
  if (cat === 'all') return true;
  if (cat === 'steps') return ev.type.startsWith('STEP_') || ev.type.startsWith('RAID_') || ev.type.startsWith('RUN_') || ev.type === 'BRANCH_TAKEN' || ev.type === 'SANDBOX_EVALUATED';
  if (cat === 'intents') return ev.type.startsWith('INTENT_') || ev.type === 'RECOVERY_RESEARCH' || ev.type === 'OPERATOR_RESOLVED';
  if (cat === 'vision') return ev.type === 'SCREEN_OBSERVED' || ev.type === 'SCREEN_RECOVERY' || ev.type === 'TAP_SENT' || ev.type === 'APP_RESTARTED';
  if (cat === 'chaos') return ev.type === 'CHAOS_TRIGGERED' || ev.type === 'RECOVERY_SUMMARY' || ev.type.startsWith('WORKER_') || ev.type === 'SERVER_BOOTED' || ev.type.startsWith('BREAKER_') || ev.type.startsWith('LEASE_') || ev.type === 'RAIDS_REUSED';
  if (cat === 'guardrails') return ev.type.startsWith('GUARDRAIL_');
  return true;
}

function eventTone(type: EngineEvent['type']): 'gold' | 'emerald' | 'crimson' | 'amber' | 'cobalt' | 'elixir' {
  if (type === 'CHAOS_TRIGGERED' || type === 'WORKER_EXITED' || type === 'STEP_FAILED' || type === 'RUN_FAILED' || type === 'GUARDRAIL_BLOCKED' || type === 'GUARDRAIL_ABORTED' || type === 'STEP_BLOCKED') {
    return 'crimson';
  }
  if (type === 'RECOVERY_SUMMARY' || type === 'INTENT_RECONCILED' || type === 'RAIDS_REUSED' || type === 'RAID_COMPLETED' || type === 'RUN_COMPLETED' || type === 'STEP_COMPLETED' || type === 'BREAKER_CLOSED') {
    return 'emerald';
  }
  if (type === 'BREAKER_OPENED' || type === 'BREAKER_HALF_OPEN' || type === 'STEP_RETRY_SCHEDULED' || type === 'RUN_WAITING' || type === 'SCREEN_RECOVERY') {
    return 'amber';
  }
  if (type === 'INTENT_REPLAYED_BY_GAME' || type === 'SANDBOX_EVALUATED' || type === 'BRANCH_TAKEN') {
    return 'elixir';
  }
  if (type === 'SCREEN_OBSERVED' || type === 'TAP_SENT' || type === 'INTENT_RECORDED' || type === 'INTENT_APPLIED') {
    return 'cobalt';
  }
  return 'gold';
}

function describeEvent(ev: EngineEvent): string {
  switch (ev.type) {
    case 'SCREEN_OBSERVED':
      return `${ev.payload.screen} · conf ${ev.payload.confidence.toFixed(2)} · #${ev.payload.frameSha.slice(0, 8)}`;
    case 'TAP_SENT':
      return `target=${ev.payload.target} (${ev.payload.points}pt)${ev.payload.intentKey ? ` · key=${ev.payload.intentKey}` : ''}${ev.payload.replayed ? ' · REPLAYED' : ''}`;
    case 'SCREEN_RECOVERY':
      return `${ev.payload.from} → ${ev.payload.action} (${ev.payload.reason})`;
    case 'INTENT_RECONCILED':
      return `${ev.payload.intentKey} → ${ev.payload.verdict} via ${ev.payload.source} (${ev.payload.screen})`;
    case 'GUARDRAIL_BLOCKED':
      return `${ev.payload.rule}: ${ev.payload.detail}`;
    case 'BREAKER_OPENED':
      return `opened after ${ev.payload.failures} failures (${ev.payload.lastError})`;
    case 'RAIDS_REUSED':
      return `reused raids [${ev.payload.completedRaids.join(', ')}] → resuming raid ${ev.payload.resumingRaid}`;
    case 'RECOVERY_SUMMARY':
      return `${ev.payload.trigger} · downtime ${Math.round(ev.payload.downtimeMs)}ms · PID ${ev.payload.previous.workerPid ?? '—'}→${ev.payload.next.workerPid}`;
    default: {
      const entries = Object.entries(ev.payload).slice(0, 4);
      if (entries.length === 0) return ev.nodeId ? `node=${ev.nodeId}` : '—';
      return entries
        .map(([k, v]) => `${k}=${typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v)}`)
        .join(' · ');
    }
  }
}

function buildOutcomeSentence(detail: RunDetail, reports: readonly RecoveryReport[]): string {
  const { run } = detail;
  const phase =
    run.status === 'COMPLETED'
      ? `Completed ${run.raidsCompleted} of ${run.maxRaids} raids`
      : run.status === 'RUNNING'
        ? `Running raid ${Math.max(1, run.raidIndex)} of ${run.maxRaids}`
        : run.status === 'WAITING'
          ? `Waiting (${run.waitReason?.toLowerCase() ?? 'timer'}) on raid ${Math.max(1, run.raidIndex)} of ${run.maxRaids}`
          : run.status === 'PAUSED'
            ? `Paused at raid ${Math.max(1, run.raidIndex)} of ${run.maxRaids}`
            : run.status === 'NEEDS_ATTENTION'
              ? `Paused — operator confirmation needed on raid ${Math.max(1, run.raidIndex)}`
              : run.status === 'ABORTED_GUARDRAIL'
                ? `Stopped safely by guardrail on raid ${Math.max(1, run.raidIndex)}`
                : run.status === 'PENDING'
                  ? `Queued (#${run.queuePosition ?? 1}) for ${run.maxRaids} raids`
                  : `${run.status} at raid ${run.raidsCompleted} of ${run.maxRaids}`;

  const latestReport = reports[reports.length - 1];
  const recoveryText = latestReport
    ? `recovered ${run.recoveries}× (worker ${latestReport.previous.workerPid ?? '—'} → ${latestReport.next.workerPid}, epoch ${latestReport.previous.epoch} → ${latestReport.next.epoch})`
    : `${run.recoveries} ${run.recoveries === 1 ? 'recovery' : 'recoveries'}`;

  return `${phase} · ${recoveryText} · ${run.duplicates} duplicate irreversible actions · ${run.gemsSpent} gems spent.`;
}

function shortInvariantLabel(inv: InvariantResult): string {
  switch (inv.id) {
    case 'I1_RAIDS_ONCE':
      return 'I1 Raids Once';
    case 'I2_BATTLE_PER_RAID':
      return 'I2 1 Battle/Raid';
    case 'I3_NO_DUP_IRREVERSIBLE':
      return 'I3 0 Duplicates';
    case 'I4_ZERO_GEMS':
      return 'I4 0 Gems';
    case 'I5_NO_REEXEC':
      return 'I5 0 Re-exec';
    case 'I6_WALLS_MATCH':
      return 'I6 Walls Match';
    case 'I7_EPOCH_MONOTONIC':
      return 'I7 Epoch Mono';
    case 'I8_NO_TAP_WHILE_OPEN':
      return 'I8 0 Taps Open';
    default:
      return inv.id;
  }
}

export function RunPage(props: RunPageProps) {
  return (
    <ReactFlowProvider>
      <RunShowcase {...props} />
    </ReactFlowProvider>
  );
}

function RunShowcase({ runId, lens, stepId, onToast, onHeaderSlot, system }: RunPageProps) {
  const { fitView } = useReactFlow<RaidFlowNode, RaidFlowEdge>();
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [events, setEvents] = useState<EngineEvent[]>([]);
  const [invariants, setInvariants] = useState<InvariantResult[]>([]);
  const [reports, setReports] = useState<RecoveryReport[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [leftTab, setLeftTab] = useState<LeftTab>(lens === 'raids' ? 'raids' : 'graph');
  const [xrayOn, setXrayOn] = useState<boolean>(true);
  const [screenTick, setScreenTick] = useState<number>(() => Date.now());
  const [screenOffline, setScreenOffline] = useState<boolean>(false);
  const [selectedFrameKey, setSelectedFrameKey] = useState<string | null>(null);
  const [eventFilter, setEventFilter] = useState<EventCategory>('all');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const fittedRef = useRef(false);

  const loadRunDetail = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const d = await api.getRun(runId, signal);
        if (signal?.aborted) return;
        setDetail(d);
        setError(null);
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [runId],
  );

  const loadInvariantsAndReports = useCallback(
    async (signal?: AbortSignal) => {
      const [invRes, repRes] = await Promise.allSettled([
        api.getRunInvariants(runId, signal),
        api.getRunReports(runId, signal),
      ]);
      if (signal?.aborted) return;
      if (invRes.status === 'fulfilled') setInvariants(invRes.value);
      if (repRes.status === 'fulfilled') setReports(repRes.value);
    },
    [runId],
  );

  // Initial load + SSE subscription
  useEffect(() => {
    fittedRef.current = false;
    setSelectedFrameKey(null);
    setEvents([]);
    setInvariants([]);
    setReports([]);
    setError(null);

    const ac = new AbortController();
    void loadRunDetail(ac.signal);
    void loadInvariantsAndReports(ac.signal);

    api
      .listRunEvents(runId, 0, 500, ac.signal)
      .then((initialEvents) => {
        if (!ac.signal.aborted) setEvents(initialEvents);
      })
      .catch(() => {
        // SSE or fallback will populate
      });

    let detailDebounce: number | null = null;
    const scheduleDetailRefresh = () => {
      if (detailDebounce !== null) return;
      detailDebounce = window.setTimeout(() => {
        detailDebounce = null;
        void loadRunDetail();
      }, 240);
    };

    const unsub = subscribeStream(runId, {
      fallbackMs: 2000,
      onEvent: (ev) => {
        setEvents((prev) => {
          if (prev.some((x) => x.id === ev.id)) return prev;
          return [...prev.slice(-499), ev];
        });

        if (ev.type === 'SCREEN_OBSERVED' || ev.type === 'TAP_SENT' || ev.type === 'STEP_COMPLETED') {
          setScreenTick(Date.now());
        }

        if (
          ev.type.startsWith('RUN_') ||
          ev.type.startsWith('STEP_') ||
          ev.type.startsWith('RAID_') ||
          ev.type.startsWith('INTENT_') ||
          ev.type === 'RECOVERY_SUMMARY' ||
          ev.type === 'OPERATOR_RESOLVED' ||
          ev.type === 'BRANCH_TAKEN'
        ) {
          scheduleDetailRefresh();
        }

        if (ev.type === 'RAID_COMPLETED' || ev.type === 'RUN_COMPLETED' || ev.type === 'RECOVERY_SUMMARY') {
          void loadInvariantsAndReports();
        }
      },
    });

    const invTimer = window.setInterval(() => {
      void loadInvariantsAndReports();
    }, 5000);

    return () => {
      ac.abort();
      unsub();
      window.clearInterval(invTimer);
      if (detailDebounce !== null) window.clearTimeout(detailDebounce);
    };
  }, [runId, loadRunDetail, loadInvariantsAndReports]);

  // Fit graph once when definition first arrives
  useEffect(() => {
    if (!detail || fittedRef.current || leftTab !== 'graph') return;
    fittedRef.current = true;
    window.requestAnimationFrame(() => {
      void fitView({ padding: 0.14, duration: 200 });
    });
  }, [detail, leftTab, fitView]);

  // 1s live screen refresh & elapsed clock while run is active
  const isRunActive = detail ? ACTIVE_RUN_STATUSES.has(detail.run.status) : true;
  useEffect(() => {
    if (!isRunActive) return;
    const t = window.setInterval(() => {
      setNowMs(Date.now());
      setScreenTick(Date.now());
    }, 1000);
    return () => window.clearInterval(t);
  }, [isRunActive]);

  // Extract clickable historical frames from steps
  const capturedFrames = useMemo<CapturedFrame[]>(() => {
    if (!detail) return [];
    const out: CapturedFrame[] = [];
    for (const step of detail.steps) {
      if (step.frameBefore) {
        out.push({
          key: `${step.id}:before`,
          sha: step.frameBefore,
          phase: 'before',
          step,
          obs: step.obsBefore,
        });
      }
      if (step.frameAfter && step.frameAfter !== step.frameBefore) {
        out.push({
          key: `${step.id}:after`,
          sha: step.frameAfter,
          phase: 'after',
          step,
          obs: step.obsAfter,
        });
      }
    }
    return out;
  }, [detail]);

  // Honor `?step=` URL query param when landing on a specific step
  useEffect(() => {
    if (!stepId || capturedFrames.length === 0) return;
    const match = capturedFrames.find((f) => f.step.id === stepId && f.phase === 'after')
      ?? capturedFrames.find((f) => f.step.id === stepId);
    if (match) setSelectedFrameKey(match.key);
  }, [stepId, capturedFrames]);

  const selectedFrame = useMemo(
    () => (selectedFrameKey ? capturedFrames.find((f) => f.key === selectedFrameKey) ?? null : null),
    [capturedFrames, selectedFrameKey],
  );

  const capturedFramesRef = useRef(capturedFrames);
  capturedFramesRef.current = capturedFrames;

  const handleFlowNodeClick = useCallback((_ev: unknown, node: RaidFlowNode) => {
    const list = capturedFramesRef.current;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i]!.step.nodeId === node.id) {
        setSelectedFrameKey(list[i]!.key);
        return;
      }
    }
  }, []);

  // Latest observation for Live Spectator X-Ray overlay
  const latestObservation = useMemo<Observation | null>(() => {
    if (!detail) return null;
    for (let i = detail.steps.length - 1; i >= 0; i -= 1) {
      const s = detail.steps[i]!;
      if (s.obsAfter) return s.obsAfter;
      if (s.obsBefore) return s.obsBefore;
    }
    return null;
  }, [detail]);

  const activeObservation = selectedFrame ? selectedFrame.obs : latestObservation;

  // Build React Flow nodes & edges with live step status overlay
  const flowData = useMemo(() => {
    if (!detail) return { nodes: [] as RaidFlowNode[], edges: [] as RaidFlowEdge[] };
    const { run, steps, intents, definition } = detail;

    const replayedStepIds = new Set(intents.filter((i) => i.replayed).map((i) => i.stepId));
    const counts = new Map<string, number>();
    const latestInCurrentRaid = new Map<string, StepView>();
    const latestOverall = new Map<string, StepView>();

    const targetRaid = run.raidIndex > 0 ? run.raidIndex : Math.max(0, ...steps.map((s: StepView) => s.raidIndex));

    for (const s of steps) {
      counts.set(s.nodeId, (counts.get(s.nodeId) ?? 0) + 1);
      latestOverall.set(s.nodeId, s);
      if (s.raidIndex === targetRaid) {
        latestInCurrentRaid.set(s.nodeId, s);
      }
    }

    const statusByNode = new Map<string, { status: UiStatus; execCount: number; liveDetail?: string }>();
    for (const node of definition.nodes) {
      const execCount = counts.get(node.id) ?? 0;
      const step = latestInCurrentRaid.get(node.id) ?? (run.status === 'COMPLETED' ? latestOverall.get(node.id) : undefined);

      if (run.cursorNodeId === node.id && (run.status === 'RUNNING' || run.status === 'WAITING')) {
        const isWaiting = run.status === 'WAITING';
        const liveDetail = isWaiting
          ? `Waiting: ${run.waitReason?.toLowerCase() ?? 'network'}`
          : step
            ? `att ${step.attempt}/${step.maxAttempts}`
            : 'Executing';
        statusByNode.set(node.id, {
          status: isWaiting ? 'waiting' : 'active',
          execCount,
          liveDetail,
        });
      } else if (step) {
        const uiStatus = stepStatusToUi(step.status, {
          reused: step.reusedCount > 0,
          replayed: replayedStepIds.has(step.id),
        });
        const liveDetail =
          step.status === 'RETRYING'
            ? `att ${step.attempt}/${step.maxAttempts}`
            : step.branchTaken && step.branchTaken !== 'out'
              ? `→ ${step.branchTaken}`
              : undefined;
        statusByNode.set(node.id, { status: uiStatus, execCount, liveDetail });
      } else {
        statusByNode.set(node.id, { status: 'idle', execCount });
      }
    }

    return workflowDefToFlow(definition, { statusByNode });
  }, [detail]);

  // Loot & trophy KPIs aggregated from detail.raids
  const totals = useMemo(() => {
    let gold = 0;
    let elixir = 0;
    let dark = 0;
    let trophies = 0;
    let walls = 0;
    for (const r of detail?.raids ?? []) {
      gold += r.lootGold;
      elixir += r.lootElixir;
      dark += r.lootDark;
      trophies += r.trophiesDelta;
      walls += r.wallsUpgraded;
    }
    return { gold, elixir, dark, trophies, walls };
  }, [detail]);

  // Run control handlers
  const handleRunControl = useCallback(
    async (action: 'pause' | 'resume' | 'cancel') => {
      setBusyAction(action);
      try {
        if (action === 'pause') await api.pauseRun(runId);
        else if (action === 'resume') await api.resumeRun(runId);
        else await api.cancelRun(runId);
        onToast?.('info', `Run ${action} requested`);
        await loadRunDetail();
      } catch (err) {
        const msg = err instanceof HttpApiError ? `${err.code}: ${err.message}` : `Failed to ${action} run`;
        onToast?.('error', msg);
      } finally {
        setBusyAction(null);
      }
    },
    [runId, loadRunDetail, onToast],
  );

  const handleResolveStep = async (stepIdToResolve: string, decision: 'MARK_APPLIED' | 'RETRY_SAME_KEY') => {
    setBusyAction(decision);
    try {
      await api.resolveStep(runId, stepIdToResolve, { decision });
      onToast?.('info', `Resolved step with ${decision}`);
      await loadRunDetail();
    } catch (err) {
      onToast?.('error', err instanceof HttpApiError ? err.message : 'Failed to resolve step');
    } finally {
      setBusyAction(null);
    }
  };

  // Populate App header slot with Pause/Resume/Cancel + Export JSON
  useEffect(() => {
    if (!onHeaderSlot || !detail) return;
    const status = detail.run.status;
    const showPause = status === 'RUNNING' || status === 'WAITING';
    const showResume = status === 'PAUSED';
    const showCancel = status === 'PENDING' || status === 'RUNNING' || status === 'WAITING' || status === 'PAUSED' || status === 'NEEDS_ATTENTION';

    onHeaderSlot(
      <>
        {showPause && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyAction !== null}
            onClick={() => void handleRunControl('pause')}
          >
            <Pause size={13} aria-hidden />
            Pause
          </button>
        )}
        {showResume && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busyAction !== null}
            onClick={() => void handleRunControl('resume')}
          >
            <Play size={13} aria-hidden />
            Resume
          </button>
        )}
        {showCancel && (
          <button
            type="button"
            className="btn btn-danger btn-sm"
            disabled={busyAction !== null}
            onClick={() => void handleRunControl('cancel')}
          >
            <Square size={12} aria-hidden />
            Cancel
          </button>
        )}
        <a className="btn btn-sm" href={api.exportRunUrl(runId)} download={`${runId}.json`}>
          <Download size={13} aria-hidden />
          Export
        </a>
      </>,
    );
    return () => onHeaderSlot(null);
  }, [onHeaderSlot, detail, busyAction, handleRunControl, runId]);

  const attentionStep = useMemo(
    () => detail?.steps.find((s: StepView) => s.status === 'NEEDS_ATTENTION') ?? null,
    [detail],
  );

  const filteredEvents = useMemo(
    () => [...events].reverse().filter((ev) => eventMatchesCategory(ev, eventFilter)),
    [events, eventFilter],
  );

  if (error && !detail) {
    return (
      <div className="page">
        <div className="page-head">
          <h1>Run {runId}</h1>
          <p className="accent-crimson">{error}</p>
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="page">
        <p className="empty-state">Loading run {runId}…</p>
      </div>
    );
  }

  const { run } = detail;
  const imgSrc = selectedFrame ? api.frameUrl(selectedFrame.sha) : api.gameScreenUrl(screenTick);

  return (
    <div className="run-showcase">
      {/* Top Hero Strip */}
      <section className="run-hero">
        <div className="run-hero-top">
          <div className="run-hero-title">
            <StatusMark
              state={runStatusToUi(run.status)}
              label={run.status === 'PENDING' && run.queuePosition ? `Queued #${run.queuePosition}` : undefined}
            />
            <h1>{run.workflowName}</h1>
            <span className="version-chip mono is-locked">
              v{run.version} · #{run.contentHash.slice(0, 8)}
            </span>
            <span className="raid-counter-pill mono">
              Raid {Math.max(run.raidIndex, run.raidsCompleted)} / {run.maxRaids}
            </span>
            <span className="mono muted">
              {fmtElapsed(run.startedAt, run.completedAt, nowMs)}
            </span>
          </div>
          <p className="run-outcome" aria-live="polite">
            {buildOutcomeSentence(detail, reports)}
          </p>
        </div>

        {/* Clash KPI Strip */}
        <div className="kpi-strip kpi-strip-6">
          <div className="kpi-tile">
            <span className="kpi-label">Raids Done</span>
            <span className="kpi-value mono">
              {run.raidsCompleted}
              <span className="muted">/{run.maxRaids}</span>
            </span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Gold Looted</span>
            <span className="kpi-value mono loot-gold">{fmtCompact(totals.gold)}</span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Elixir Looted</span>
            <span className="kpi-value mono loot-elixir">{fmtCompact(totals.elixir)}</span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Dark Elixir</span>
            <span className="kpi-value mono loot-dark">{fmtCompact(totals.dark)}</span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Trophies Δ</span>
            <span
              className={`kpi-value mono ${totals.trophies > 0 ? 'accent-emerald' : totals.trophies < 0 ? 'accent-crimson' : 'muted'}`}
            >
              {totals.trophies > 0 ? `+${totals.trophies}` : totals.trophies}
            </span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Gems Spent</span>
            <span className={`kpi-value mono ${run.gemsSpent === 0 ? 'accent-emerald' : 'accent-crimson'}`}>
              {run.gemsSpent}
            </span>
          </div>
        </div>

        {/* 8 Invariants Strip (I1–I8) */}
        <div className="invariants-strip" aria-label="Durability invariants I1 through I8">
          <span className="invariants-heading">
            <ShieldCheck size={14} aria-hidden />
            Invariants
          </span>
          <div className="invariants-pills">
            {invariants.length === 0 ? (
              <span className="muted mono">Evaluating I1–I8…</span>
            ) : (
              invariants.map((inv) => (
                <span
                  key={inv.id}
                  className={`inv-pill mono ${inv.pass ? 'is-pass' : 'is-fail'}`}
                  title={`${inv.label}\nExpected: ${JSON.stringify(inv.expected)}\nActual: ${JSON.stringify(inv.actual)}`}
                >
                  {inv.pass ? <CheckCircle2 size={12} aria-hidden /> : <XCircle size={12} aria-hidden />}
                  {shortInvariantLabel(inv)}
                </span>
              ))
            )}
          </div>
        </div>

        {attentionStep && (
          <div className="attention-banner" role="alert">
            <div className="attention-banner-text">
              <AlertTriangle size={15} aria-hidden />
              <span>
                Step <strong className="mono">{attentionStep.stepKey}</strong> ({attentionStep.label}) needs operator
                confirmation: {attentionStep.lastError ?? 'ambiguous reconcile verdict'}.
              </span>
            </div>
            <div className="attention-banner-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busyAction !== null}
                onClick={() => void handleResolveStep(attentionStep.id, 'MARK_APPLIED')}
              >
                Mark Applied
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busyAction !== null}
                onClick={() => void handleResolveStep(attentionStep.id, 'RETRY_SAME_KEY')}
              >
                Retry Same Key
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Main Split Stage: Live Graph (Left) + Clash Tablet Bezel (Right) */}
      <section className="run-stage">
        {/* Left Column */}
        <div className="stage-card stage-graph-card">
          <div className="stage-card-head">
            <div
              className="segmented"
              role="tablist"
              aria-label="Board view"
              onKeyDown={(e) => {
                if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
                e.preventDefault();
                const idx = LEFT_TABS.indexOf(leftTab);
                const next = LEFT_TABS[(idx + (e.key === 'ArrowRight' ? 1 : LEFT_TABS.length - 1)) % LEFT_TABS.length]!;
                setLeftTab(next);
              }}
            >
              <button
                type="button"
                id="run-tab-graph"
                role="tab"
                aria-selected={leftTab === 'graph'}
                aria-controls="run-panel-graph"
                className={leftTab === 'graph' ? 'is-active' : ''}
                onClick={() => setLeftTab('graph')}
              >
                Live Graph
              </button>
              <button
                type="button"
                id="run-tab-raids"
                role="tab"
                aria-selected={leftTab === 'raids'}
                aria-controls="run-panel-raids"
                className={leftTab === 'raids' ? 'is-active' : ''}
                onClick={() => setLeftTab('raids')}
              >
                Raids ({detail.raids.length})
              </button>
              <button
                type="button"
                id="run-tab-reports"
                role="tab"
                aria-selected={leftTab === 'reports'}
                aria-controls="run-panel-reports"
                className={leftTab === 'reports' ? 'is-active' : ''}
                onClick={() => setLeftTab('reports')}
              >
                Recoveries ({reports.length})
              </button>
            </div>
            <span className="mono muted stage-meta">
              epoch {run.leaseEpoch} · {detail.steps.length} steps · {detail.intents.length} intents
            </span>
          </div>

          {leftTab === 'graph' && (
            <div className="run-flow-wrap" id="run-panel-graph" role="tabpanel" aria-labelledby="run-tab-graph">
              <ReactFlow
                nodes={flowData.nodes}
                edges={flowData.edges}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable
                onNodeClick={handleFlowNodeClick}
                fitView
                fitViewOptions={RUN_FIT_VIEW_OPTIONS}
                minZoom={0.2}
                maxZoom={1.6}
                proOptions={RUN_PRO_OPTIONS}
              >
                <Background variant={BackgroundVariant.Dots} gap={24} size={1.15} color="#2a303c" />
                <Controls showInteractive={false} />
              </ReactFlow>
            </div>
          )}

          {leftTab === 'raids' && (
            <div className="stage-scroll-body" id="run-panel-raids" role="tabpanel" aria-labelledby="run-tab-raids">
              {detail.raids.length === 0 ? (
                <p className="empty-state">No raid iterations started yet.</p>
              ) : (
                <table className="runs-table compact-table">
                  <thead>
                    <tr>
                      <th scope="col">Raid</th>
                      <th scope="col">Status</th>
                      <th scope="col">Skips</th>
                      <th scope="col">Gold</th>
                      <th scope="col">Elixir</th>
                      <th scope="col">Dark</th>
                      <th scope="col">Trophies</th>
                      <th scope="col">Stars</th>
                      <th scope="col">Walls</th>
                      <th scope="col">Recovered</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.raids.map((r) => (
                      <tr key={r.raidIndex}>
                        <td className="mono">#{r.raidIndex}</td>
                        <td className="mono">{r.status}</td>
                        <td className="mono">{r.skips}</td>
                        <td className="mono loot-gold">{fmtCompact(r.lootGold)}</td>
                        <td className="mono loot-elixir">{fmtCompact(r.lootElixir)}</td>
                        <td className="mono loot-dark">{fmtCompact(r.lootDark)}</td>
                        <td className={`mono ${r.trophiesDelta >= 0 ? 'accent-emerald' : 'accent-crimson'}`}>
                          {r.trophiesDelta > 0 ? `+${r.trophiesDelta}` : r.trophiesDelta}
                        </td>
                        <td className="mono accent-gold" aria-label={`${r.stars} of 3 stars`}>
                          {'★'.repeat(r.stars)}{'☆'.repeat(Math.max(0, 3 - r.stars))}
                        </td>
                        <td className="mono">{r.wallsUpgraded}</td>
                        <td className="mono">{r.recovered ? <span className="accent-amber">Recovered</span> : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {leftTab === 'reports' && (
            <div className="stage-scroll-body reports-stack" id="run-panel-reports" role="tabpanel" aria-labelledby="run-tab-reports">
              {reports.length === 0 ? (
                <p className="empty-state">No crash recoveries recorded for this run yet. Inject a fault in Lab to see automatic recovery proofs.</p>
              ) : (
                [...reports].reverse().map((rep) => (
                  <article key={rep.id} className="report-card">
                    <div className="report-card-head">
                      <span className="report-trigger mono">{rep.trigger}</span>
                      <span className="mono muted">
                        downtime {Math.round(rep.downtimeMs)}ms · PID {rep.previous.workerPid ?? '—'} → {rep.next.workerPid} · epoch {rep.previous.epoch} → {rep.next.epoch}
                      </span>
                    </div>
                    <pre className="report-md mono">{rep.markdown}</pre>
                  </article>
                ))
              )}
            </div>
          )}
        </div>

        {/* Right Column — Clash Tablet Device Bezel + Vision X-Ray */}
        <div className="stage-card tablet-panel">
          <div className="stage-card-head">
            <div className="tablet-head-left">
              {selectedFrame ? (
                <>
                  <span className="mode-pill mode-snapshot mono">
                    SNAPSHOT · R{selectedFrame.step.raidIndex} {selectedFrame.step.label} ({selectedFrame.phase})
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-quiet"
                    onClick={() => setSelectedFrameKey(null)}
                  >
                    Return to Live
                  </button>
                </>
              ) : (
                <span className="mode-pill mode-live mono">
                  <Radio size={12} aria-hidden />
                  LIVE GAME SCREEN
                </span>
              )}
            </div>

            <button
              type="button"
              className={`btn btn-sm${xrayOn ? ' btn-xray-on' : ''}`}
              onClick={() => setXrayOn((v) => !v)}
              aria-pressed={xrayOn}
            >
              {xrayOn ? <Eye size={13} aria-hidden /> : <EyeOff size={13} aria-hidden />}
              Vision X-Ray {xrayOn ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="tablet-bezel">
            <div className="tablet-camera" aria-hidden />
            <div className="tablet-viewport">
              {!selectedFrame && screenOffline ? (
                <div className="screen-offline-card">
                  <span className="mono">GAME OFFLINE (HTTP 503)</span>
                  <p className="muted">Circuit breaker is protecting taps until /health recovers.</p>
                </div>
              ) : (
                <img
                  src={imgSrc}
                  width={FRAME_W}
                  height={FRAME_H}
                  alt={selectedFrame ? `Captured game frame ${selectedFrame.sha.slice(0, 8)}` : `Live game screen: ${activeObservation?.screen ?? 'connecting'}`}
                  className="tablet-screen-img"
                  onLoad={() => setScreenOffline(false)}
                  onError={() => {
                    if (!selectedFrame) setScreenOffline(true);
                  }}
                />
              )}

              {xrayOn && activeObservation && activeObservation.screen !== 'UNKNOWN' && (
                <VisionXRayOverlay observation={activeObservation} />
              )}
            </div>
            <div className="tablet-footer-bar">
              <span className="mono muted">
                {activeObservation
                  ? `Classified ${activeObservation.screen} · conf ${activeObservation.confidence.toFixed(2)}`
                  : 'Waiting for first screen observation…'}
              </span>
              <span className="mono muted">
                Breaker: <strong className={system?.breaker?.state === 'OPEN' ? 'accent-amber' : 'accent-emerald'}>{system?.breaker?.state ?? 'CLOSED'}</strong>
              </span>
            </div>
          </div>

          {/* Live OCR Telemetry Readout */}
          <div className="ocr-readout">
            <div className="ocr-readout-head">
              <span className="inspector-section-title">Engine Vision Telemetry</span>
              <span className="muted">The engine reads these exact pixels.</span>
            </div>
            {activeObservation ? (
              <div className="ocr-chips">
                {Object.entries(activeObservation.values).map(([region, val]: [string, number]) => (
                  <span key={region} className="ocr-chip mono">
                    <span className="muted">{region}</span>
                    <strong>{fmtNum(val)}</strong>
                  </span>
                ))}
                {activeObservation.collectorsFull !== null && (
                  <span className="ocr-chip mono">
                    <span className="muted">collectorsFull</span>
                    <strong className="loot-elixir">{activeObservation.collectorsFull}/3</strong>
                  </span>
                )}
                {activeObservation.spellsReady !== null && (
                  <span className="ocr-chip mono">
                    <span className="muted">spellsReady</span>
                    <strong className={activeObservation.spellsReady ? 'accent-emerald' : 'accent-amber'}>
                      {activeObservation.spellsReady ? 'YES' : 'NO'}
                    </strong>
                  </span>
                )}
                {activeObservation.trophySign !== null && (
                  <span className="ocr-chip mono">
                    <span className="muted">trophySign</span>
                    <strong className={activeObservation.trophySign === '+' ? 'accent-emerald' : 'accent-crimson'}>
                      {activeObservation.trophySign}
                    </strong>
                  </span>
                )}
                {Object.keys(activeObservation.values).length === 0 &&
                  activeObservation.collectorsFull === null &&
                  activeObservation.spellsReady === null && (
                    <span className="muted mono">No OCR numeric fields on {activeObservation.screen}</span>
                  )}
              </div>
            ) : (
              <p className="muted mono">Awaiting SCREEN_OBSERVED event…</p>
            )}
          </div>
        </div>
      </section>

      {/* Bottom Panel: Time Machine Frame Filmstrip + Live SSE Event Timeline */}
      <section className="run-bottom">
        {/* Clickable Frame Thumbnails */}
        <div className="stage-card filmstrip-card">
          <div className="stage-card-head">
            <h2>Captured Frames (Time Machine)</h2>
            <span className="mono muted">{capturedFrames.length} frames · click any frame to inspect with X-Ray</span>
          </div>
          <div className="filmstrip-scroll" role="group" aria-label="Captured game frames">
            <button
              type="button"
              className={`frame-thumb frame-thumb-live${selectedFrameKey === null ? ' is-selected' : ''}`}
              aria-pressed={selectedFrameKey === null}
              onClick={() => setSelectedFrameKey(null)}
            >
              <span className="frame-thumb-live-inner mono">
                <Radio size={14} aria-hidden />
                LIVE
              </span>
              <span className="frame-thumb-caption mono">Live Spectator</span>
            </button>

            {[...capturedFrames].reverse().slice(0, 40).map((f) => (
              <button
                key={f.key}
                type="button"
                className={`frame-thumb${selectedFrameKey === f.key ? ' is-selected' : ''}`}
                aria-pressed={selectedFrameKey === f.key}
                onClick={() => setSelectedFrameKey(f.key)}
                title={`Raid ${f.step.raidIndex} · ${f.step.label} (${f.phase}) · ${f.obs?.screen ?? 'frame'}`}
              >
                <img src={api.frameUrl(f.sha)} width={128} height={72} alt={`${f.step.label} ${f.phase}`} loading="lazy" />
                <span className="frame-thumb-caption mono">
                  R{f.step.raidIndex} · {f.obs?.screen ?? f.phase}
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Filterable Live SSE Event Timeline */}
        <div className="stage-card timeline-card">
          <div className="stage-card-head">
            <div className="timeline-head-left">
              <h2>Live SSE Event Timeline</h2>
              <span className="mono muted">{filteredEvents.length} events</span>
            </div>
            <div className="segmented" role="group" aria-label="Filter event types">
              {(
                [
                  ['all', 'All'],
                  ['steps', 'Steps'],
                  ['intents', 'Intents'],
                  ['vision', 'Vision'],
                  ['chaos', 'Chaos/Recovery'],
                  ['guardrails', 'Guardrails'],
                ] as const
              ).map(([cat, label]) => (
                <button
                  key={cat}
                  type="button"
                  className={eventFilter === cat ? 'is-active' : ''}
                  aria-pressed={eventFilter === cat}
                  onClick={() => setEventFilter(cat)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="timeline-scroll">
            {filteredEvents.length === 0 ? (
              <p className="empty-state">No events matching this filter yet.</p>
            ) : (
              <table className="events-table mono">
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    <th scope="col">Time</th>
                    <th scope="col">Raid</th>
                    <th scope="col">Event</th>
                    <th scope="col">PID / Ep</th>
                    <th scope="col">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredEvents.slice(0, 200).map((ev) => (
                    <tr key={ev.id}>
                      <td className="muted">{ev.id}</td>
                      <td className="muted">{fmtClock(ev.at)}</td>
                      <td>{ev.raidIndex ? `R${ev.raidIndex}` : '—'}</td>
                      <td>
                        <span className={`ev-badge ev-${eventTone(ev.type)}`}>{ev.type}</span>
                      </td>
                      <td className="muted">
                        {ev.workerPid ?? '—'}/{ev.epoch ?? '—'}
                      </td>
                      <td className="ev-detail">{describeEvent(ev)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

/* ================================================================== Vision X-Ray SVG Overlay */

function VisionXRayOverlay({ observation }: { observation: Observation }) {
  if (observation.screen === 'UNKNOWN') return null;
  const screen: ClassifiedScreen = observation.screen;
  const anchors = SCREEN_ANCHORS[screen];
  const ocrRegions = Object.entries(OCR_REGIONS).filter(([, r]) => r.screen === screen);
  const indicators = Object.entries(INDICATORS).filter(([, ind]) => ind.screen === screen);
  const buttons = Object.entries(BUTTONS).filter(([, b]) => b.screens.includes(screen));

  return (
    <svg
      className="xray-svg"
      viewBox={`0 0 ${FRAME_W} ${FRAME_H}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
    >
      {/* Interactive buttons & deploy field */}
      {buttons.map(([btnId, spec]) => {
        const stroke =
          spec.policy === 'FORBIDDEN'
            ? '#ef4444'
            : spec.policy === 'IRREVERSIBLE'
              ? '#f59e0b'
              : '#60a5fa';
        const fill =
          spec.policy === 'FORBIDDEN'
            ? 'rgba(239, 68, 68, 0.16)'
            : spec.policy === 'IRREVERSIBLE'
              ? 'rgba(245, 158, 11, 0.10)'
              : 'rgba(96, 165, 250, 0.08)';
        return (
          <g key={btnId}>
            <rect
              x={spec.rect.x}
              y={spec.rect.y}
              width={spec.rect.w}
              height={spec.rect.h}
              fill={fill}
              stroke={stroke}
              strokeWidth={2}
              strokeDasharray={spec.policy === 'FORBIDDEN' ? '6 3' : '5 4'}
            />
            <rect
              x={spec.rect.x}
              y={Math.max(0, spec.rect.y - 16)}
              width={Math.min(spec.rect.w + 48, btnId.length * 7 + 16)}
              height={16}
              fill="rgba(15, 17, 21, 0.88)"
            />
            <text
              x={spec.rect.x + 4}
              y={Math.max(12, spec.rect.y - 4)}
              fill={stroke}
              fontSize="11"
              fontFamily="JetBrains Mono, monospace"
              fontWeight="700"
            >
              {spec.policy === 'FORBIDDEN' ? `✕ ${btnId}` : btnId}
            </text>
          </g>
        );
      })}

      {/* OCR regions + live read values */}
      {ocrRegions.map(([regionId, reg]) => {
        const w = reg.maxDigits * GLYPH_ADVANCE;
        const val = observation.values[regionId];
        const label = val !== undefined ? `${regionId}=${val.toLocaleString()}` : regionId;
        const labelY = reg.y > 22 ? reg.y - 4 : reg.y + GLYPH_H + 13;
        return (
          <g key={regionId}>
            <rect
              x={reg.x - 2}
              y={reg.y - 2}
              width={w + 4}
              height={GLYPH_H + 4}
              fill="rgba(234, 179, 8, 0.10)"
              stroke="#facc15"
              strokeWidth={1.8}
            />
            <rect
              x={reg.x - 2}
              y={labelY - 12}
              width={label.length * 6.8 + 10}
              height={15}
              fill="rgba(15, 17, 21, 0.92)"
            />
            <text
              x={reg.x + 2}
              y={labelY}
              fill="#facc15"
              fontSize="11"
              fontFamily="JetBrains Mono, monospace"
              fontWeight="700"
            >
              {label}
            </text>
          </g>
        );
      })}

      {/* Indicators */}
      {indicators.map(([indId, ind]) => {
        const { x, y } = ind.point;
        return (
          <g key={indId}>
            <polygon
              points={`${x},${y - 9} ${x + 9},${y} ${x},${y + 9} ${x - 9},${y}`}
              fill="rgba(217, 70, 239, 0.25)"
              stroke="#e879f9"
              strokeWidth={2}
            />
            <text
              x={x + 12}
              y={y + 4}
              fill="#e879f9"
              fontSize="10.5"
              fontFamily="JetBrains Mono, monospace"
              fontWeight="700"
            >
              {indId}
            </text>
          </g>
        );
      })}

      {/* Screen anchors (5x5 sampled points) */}
      {anchors.map((a, idx) => (
        <g key={`${a.x}-${a.y}-${idx}`}>
          <circle
            cx={a.x}
            cy={a.y}
            r={9}
            fill="rgba(34, 197, 94, 0.18)"
            stroke="#4ade80"
            strokeWidth={2}
          />
          <circle cx={a.x} cy={a.y} r={3} fill={PALETTE[a.color]} stroke="#0f1115" strokeWidth={1} />
        </g>
      ))}
    </svg>
  );
}
