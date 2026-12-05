/**
 * One-shot engine chaos (PRD.md v1.1 §5.1 chaos_flags, §7.5 chaos points, §9.9 Judge Mode). Worker-side.
 *
 * At BEFORE_ACTION / AFTER_ACTION_BEFORE_CHECKPOINT the executor calls maybeChaos(). A matching flag is deleted and
 * CHAOS_TRIGGERED is appended in ONE committed tx before any effect runs, so the next worker never fires it again.
 *
 * Effects:
 *   KILL_WORKER                       SIGKILL this worker.
 *   KILL_SERVER                       SIGKILL PARENT_PID (the server); this worker dies on IPC disconnect, or kills
 *                                     itself after 300 ms as a fallback.
 *   NETWORK_DOWN_8S_THEN_KILL_WORKER  game POST /admin/chaos NETWORK_DOWN 8 s, then SIGKILL this worker.
 *   JUDGE_FULL                        game POST /admin/chaos NETWORK_DOWN 8 s, then KILL_SERVER as above.
 *
 * This is the ONLY worker-side file allowed to call the game's `/admin/` endpoints (A-T-ISO, SEC-8).
 */
import type { ChaosEffect, ChaosPoint, NodeKind } from '../../../shared/types';
import { withImmediateTx, type DB } from '../db';
import { appendLeaseEvent, takeChaosFlag, type LeaseCtx } from '../repo';

export const JUDGE_NETWORK_DOWN_MS = 20000;
const SERVER_KILL_FALLBACK_MS = 300;

export interface ChaosDeps {
  mockUrl: string;
  killSelf(): void;
  /** SIGKILL the server (PARENT_PID). */
  killParent(): void;
  /** Block this thread (no JS may run between the effect and the kill). */
  block(ms: number): void;
  fetch?: typeof fetch;
}

function blockThread(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function defaultChaosDeps(mockUrl: string): ChaosDeps {
  return {
    mockUrl,
    killSelf: () => {
      process.kill(process.pid, 'SIGKILL');
      blockThread(30_000);
    },
    killParent: () => {
      const ppid = Number(process.env.PARENT_PID);
      if (Number.isInteger(ppid) && ppid > 0) {
        try {
          process.kill(ppid, 'SIGKILL');
        } catch {
          /* already gone */
        }
      }
    },
    block: blockThread,
  };
}

/** Delete the matching flag + emit CHAOS_TRIGGERED in one committed tx; null if no flag matches. */
export function triggerFlag(
  db: DB, ctx: LeaseCtx, point: ChaosPoint, at: { raidIndex: number; nodeKind: NodeKind; intentKey: string },
): { id: number; effect: ChaosEffect } | null {
  return withImmediateTx(db, () => {
    const flag = takeChaosFlag(db, { point, raidIndex: at.raidIndex, nodeKind: at.nodeKind });
    if (!flag) return null;
    appendLeaseEvent(db, ctx, {
      type: 'CHAOS_TRIGGERED', raidIndex: at.raidIndex,
      payload: { flagId: flag.id, effect: flag.effect, point, nodeKind: at.nodeKind, intentKey: at.intentKey, workerPid: ctx.pid },
    });
    return { id: flag.id, effect: flag.effect };
  });
}

async function networkDown(d: ChaosDeps): Promise<void> {
  try {
    await (d.fetch ?? fetch)(`${d.mockUrl}/admin/chaos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fault: 'NETWORK_DOWN', durationMs: JUDGE_NETWORK_DOWN_MS }),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    /* the kill still happens: recovery must not depend on the fault being injected */
  }
}

function killServer(d: ChaosDeps): void {
  d.killParent();
  d.block(SERVER_KILL_FALLBACK_MS);
  d.killSelf();
}

/**
 * The executor's chaos hook. Returns normally only when no flag matched (or when injected killers return, in tests).
 */
export async function maybeChaos(
  db: DB, ctx: LeaseCtx, point: ChaosPoint, at: { raidIndex: number; nodeKind: NodeKind; intentKey: string },
  deps: ChaosDeps,
): Promise<ChaosEffect | null> {
  const hit = triggerFlag(db, ctx, point, at);
  if (!hit) return null;
  switch (hit.effect) {
    case 'KILL_WORKER':
      deps.killSelf();
      break;
    case 'KILL_SERVER':
      killServer(deps);
      break;
    case 'NETWORK_DOWN_8S_THEN_KILL_WORKER':
      await networkDown(deps);
      deps.killSelf();
      break;
    case 'JUDGE_FULL':
      await networkDown(deps);
      killServer(deps);
      break;
  }
  return hit.effect;
}
