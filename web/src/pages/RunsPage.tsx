/**
 * Runs List page (/runs) — Clash Tactical War-Room (PRD §9.5).
 * Live SSE-refreshed table of all runs with loot totals, trophies delta, durability proof,
 * and quick open / pause / resume / cancel actions.
 */
import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Pause, Play, RefreshCw, Square } from 'lucide-react';
import { api, HttpApiError, type RaidRow, type RunSummary } from '../api';
import { StatusMark } from '../components/StatusMark';
import { runStatusToUi } from '../lib/derive';
import { hrefFor, onLinkClick } from '../router';
import { subscribeStream } from '../sse';

export interface RunsPageProps {
  onToast?: (tone: 'info' | 'error', text: string) => void;
}

interface LootAggregate {
  gold: number;
  elixir: number;
  dark: number;
  trophies: number;
}

function sumRaids(raids: readonly RaidRow[]): LootAggregate {
  let gold = 0;
  let elixir = 0;
  let dark = 0;
  let trophies = 0;
  for (const r of raids) {
    gold += r.lootGold;
    elixir += r.lootElixir;
    dark += r.lootDark;
    trophies += r.trophiesDelta;
  }
  return { gold, elixir, dark, trophies };
}

function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function fmtCreated(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function canPause(status: RunSummary['status']): boolean {
  return status === 'RUNNING' || status === 'WAITING';
}

function canResume(status: RunSummary['status']): boolean {
  return status === 'PAUSED';
}

function canCancel(status: RunSummary['status']): boolean {
  return status === 'PENDING' || status === 'RUNNING' || status === 'WAITING' || status === 'PAUSED' || status === 'NEEDS_ATTENTION';
}

export function RunsPage({ onToast }: RunsPageProps) {
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [lootByRun, setLootByRun] = useState<Record<string, LootAggregate>>({});
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadRuns = useCallback(async (signal?: AbortSignal) => {
    setRefreshing(true);
    try {
      const list = await api.listRuns(undefined, signal);
      if (signal?.aborted) return;
      setRuns(list);
      setError(null);

      // Enrich the top 15 visible runs with real raid loot & trophies totals from RunDetail
      const top = list.slice(0, 15);
      const settled = await Promise.allSettled(top.map((r: RunSummary) => api.getRun(r.id, signal)));
      if (signal?.aborted) return;
      const nextLoot: Record<string, LootAggregate> = {};
      settled.forEach((res, idx) => {
        const run = top[idx];
        if (run && res.status === 'fulfilled') {
          nextLoot[run.id] = sumRaids(res.value.raids);
        }
      });
      setLootByRun((prev) => ({ ...prev, ...nextLoot }));
    } catch (err: unknown) {
      if (!signal?.aborted) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (!signal?.aborted) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    void loadRuns(ac.signal);

    let debounceTimer: number | null = null;
    const scheduleReload = () => {
      if (debounceTimer !== null) return;
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        if (!ac.signal.aborted) void loadRuns(ac.signal);
      }, 450);
    };

    const unsub = subscribeStream('all', {
      fallbackMs: 3000,
      onEvent: (ev) => {
        if (ev.type.startsWith('RUN_') || ev.type === 'RAID_COMPLETED' || ev.type === 'RECOVERY_SUMMARY') {
          scheduleReload();
        }
      },
    });

    const interval = window.setInterval(() => {
      if (!ac.signal.aborted) void loadRuns(ac.signal);
    }, 5000);
    return () => {
      ac.abort();
      unsub();
      window.clearInterval(interval);
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    };
  }, [loadRuns]);

  const handleControl = async (runId: string, action: 'pause' | 'resume' | 'cancel') => {
    setBusyId(runId);
    try {
      const updated =
        action === 'pause'
          ? await api.pauseRun(runId)
          : action === 'resume'
            ? await api.resumeRun(runId)
            : await api.cancelRun(runId);
      setRuns((prev) => (prev ? prev.map((r) => (r.id === runId ? updated : r)) : prev));
      onToast?.('info', `${action === 'pause' ? 'Paused' : action === 'resume' ? 'Resumed' : 'Cancelled'} ${runId}`);
    } catch (err) {
      const msg = err instanceof HttpApiError ? `${err.code}: ${err.message}` : `Failed to ${action} ${runId}`;
      onToast?.('error', msg);
    } finally {
      setBusyId(null);
    }
  };

  const activeCount = runs?.filter((r) => r.status === 'RUNNING' || r.status === 'WAITING' || r.status === 'PENDING').length ?? 0;
  const completedRaidsTotal = runs?.reduce((acc, r) => acc + r.raidsCompleted, 0) ?? 0;
  const gemsTotal = runs?.reduce((acc, r) => acc + r.gemsSpent, 0) ?? 0;

  return (
    <div className="page page-wide">
      <div className="page-head-row">
        <div className="page-head">
          <h1>Raid Runs</h1>
          <p>Live and historical raid sessions with loot accounting, crash recoveries, and zero-gem proof.</p>
        </div>
        <div className="page-head-actions">
          <button type="button" className="btn btn-sm" onClick={() => void loadRuns()} disabled={refreshing} aria-busy={refreshing}>
            <RefreshCw size={13} className={refreshing ? 'is-spin' : ''} aria-hidden />
            Refresh
          </button>
          <a
            className="btn btn-primary btn-sm"
            href={hrefFor({ name: 'build', workflowId: 'dead-base-farmer' })}
            onClick={(e) => onLinkClick(e, hrefFor({ name: 'build', workflowId: 'dead-base-farmer' }))}
          >
            New Run in Builder
          </a>
        </div>
      </div>

      {runs !== null && runs.length > 0 && (
        <div className="kpi-strip kpi-strip-4">
          <div className="kpi-tile">
            <span className="kpi-label">Total Runs</span>
            <span className="kpi-value mono">{runs.length}</span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Active / Queued</span>
            <span className="kpi-value mono accent-gold">{activeCount}</span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Raids Completed</span>
            <span className="kpi-value mono accent-emerald">{completedRaidsTotal}</span>
          </div>
          <div className="kpi-tile">
            <span className="kpi-label">Gems Spent (All Runs)</span>
            <span className={`kpi-value mono ${gemsTotal === 0 ? 'accent-emerald' : 'accent-crimson'}`}>
              {gemsTotal}
            </span>
          </div>
        </div>
      )}

      {error && <p className="empty-state">{error}</p>}
      {!error && runs === null && <p className="empty-state">Loading runs…</p>}
      {runs !== null && runs.length === 0 && (
        <div className="empty-card">
          <p>No runs yet. Open Build and press Lock &amp; Queue to launch a durable raid session.</p>
          <a
            className="btn btn-primary btn-sm"
            href={hrefFor({ name: 'build', workflowId: 'dead-base-farmer' })}
            onClick={(e) => onLinkClick(e, hrefFor({ name: 'build', workflowId: 'dead-base-farmer' }))}
          >
            Open Builder
          </a>
        </div>
      )}

      {runs !== null && runs.length > 0 && (
        <div className="table-wrap">
          <table className="runs-table">
            <thead>
              <tr>
                <th scope="col">Run ID</th>
                <th scope="col">Workflow</th>
                <th scope="col">Status</th>
                <th scope="col">Raids</th>
                <th scope="col">Loot (G / E / DE)</th>
                <th scope="col">Trophies Δ</th>
                <th scope="col">Durability Proof</th>
                <th scope="col">Created</th>
                <th scope="col" className="col-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => {
                const loot = lootByRun[r.id];
                const runHref = hrefFor({ name: 'run', runId: r.id, lens: 'board', stepId: null });
                const isBusy = busyId === r.id;
                return (
                  <tr key={r.id}>
                    <td className="mono">
                      <a className="run-link" href={runHref} onClick={(e) => onLinkClick(e, runHref)}>
                        {r.id}
                      </a>
                    </td>
                    <td>
                      <div className="cell-stack">
                        <span className="cell-primary">{r.workflowName}</span>
                        <span className="mono muted cell-sub">
                          v{r.version} · {r.triggerKind}
                        </span>
                      </div>
                    </td>
                    <td>
                      <StatusMark
                        state={runStatusToUi(r.status)}
                        label={r.status === 'PENDING' && r.queuePosition ? `Queued #${r.queuePosition}` : undefined}
                      />
                    </td>
                    <td className="mono">
                      <strong>{r.raidsCompleted}</strong>
                      <span className="muted">/{r.maxRaids}</span>
                    </td>
                    <td className="mono">
                      {loot ? (
                        <div className="loot-triple">
                          <span className="loot-gold" title={`Gold: ${loot.gold.toLocaleString()}`}>
                            {fmtCompact(loot.gold)}
                          </span>
                          <span className="muted">/</span>
                          <span className="loot-elixir" title={`Elixir: ${loot.elixir.toLocaleString()}`}>
                            {fmtCompact(loot.elixir)}
                          </span>
                          <span className="muted">/</span>
                          <span className="loot-dark" title={`Dark Elixir: ${loot.dark.toLocaleString()}`}>
                            {fmtCompact(loot.dark)}
                          </span>
                        </div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="mono">
                      {loot ? (
                        <span className={loot.trophies > 0 ? 'accent-emerald' : loot.trophies < 0 ? 'accent-crimson' : 'muted'}>
                          {loot.trophies > 0 ? `+${loot.trophies}` : loot.trophies}
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="mono cell-proof">
                      <span className={r.recoveries > 0 ? 'accent-amber' : 'muted'}>{r.recoveries} rec</span>
                      <span className="muted">·</span>
                      <span className={r.duplicates === 0 ? 'accent-emerald' : 'accent-crimson'}>{r.duplicates} dup</span>
                      <span className="muted">·</span>
                      <span className={r.gemsSpent === 0 ? 'accent-emerald' : 'accent-crimson'}>{r.gemsSpent} gems</span>
                    </td>
                    <td className="mono muted cell-time">{fmtCreated(r.createdAt)}</td>
                    <td className="col-actions">
                      <div className="row-actions">
                        <a
                          className="btn btn-sm"
                          href={runHref}
                          onClick={(e) => onLinkClick(e, runHref)}
                          title="Open live run board"
                        >
                          Open
                          <ArrowUpRight size={13} aria-hidden />
                        </a>
                        {canPause(r.status) && (
                          <button
                            type="button"
                            className="btn btn-sm btn-quiet"
                            disabled={isBusy}
                            onClick={() => void handleControl(r.id, 'pause')}
                            title="Pause at next step boundary"
                            aria-label={`Pause ${r.id}`}
                          >
                            <Pause size={13} aria-hidden />
                          </button>
                        )}
                        {canResume(r.status) && (
                          <button
                            type="button"
                            className="btn btn-sm btn-quiet"
                            disabled={isBusy}
                            onClick={() => void handleControl(r.id, 'resume')}
                            title="Resume run"
                            aria-label={`Resume ${r.id}`}
                          >
                            <Play size={13} aria-hidden />
                          </button>
                        )}
                        {canCancel(r.status) && (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            disabled={isBusy}
                            onClick={() => void handleControl(r.id, 'cancel')}
                            title="Cancel run"
                            aria-label={`Cancel ${r.id}`}
                          >
                            <Square size={12} aria-hidden />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
