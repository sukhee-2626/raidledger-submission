/**
 * A-12 one-shot engine chaos (PRD.md v1.1 §5.1, §9.9): flag deleted + CHAOS_TRIGGERED in one tx before the effect;
 * effect order per kind; non-matching flags never fire; a fenced lease fires nothing.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChaosEffect } from '../../shared/types';
import { openEngineDb, type DB } from '../src/db';
import { JUDGE_NETWORK_DOWN_MS, maybeChaos, type ChaosDeps } from '../src/engine/chaos';
import { addChaosFlag, claimRun, createRun, createWorkflow, getEvents, listChaosFlags, publishWorkflow, type Claim } from '../src/repo';
import { t1 } from './helpers';

let dir: string;
let db: DB;
let claim: Claim;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'raidledger-chaos-'));
  db = openEngineDb(join(dir, 'engine.db'));
  const { def, g } = t1(5);
  const wf = createWorkflow(db, { name: 'T1', draft: def, guardrails: g });
  publishWorkflow(db, wf.id);
  createRun(db, { workflowId: wf.id, triggerKind: 'MANUAL', triggerKey: 'c' });
  claim = claimRun(db, { workerId: 'worker-1', pid: 1 }, Date.now(), 60_000)!;
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function fakeDeps(): { deps: ChaosDeps; calls: string[] } {
  const calls: string[] = [];
  const deps: ChaosDeps = {
    mockUrl: 'http://game.test',
    killSelf: () => calls.push('killSelf'),
    killParent: () => calls.push('killParent'),
    block: (ms) => calls.push(`block:${ms}`),
    fetch: (async (url: string, init: RequestInit) => {
      // the flag is already gone (committed) before any effect starts
      calls.push(`fetch:${url}:${init.body as string}:flags=${listChaosFlags(db).length}`);
      return new Response('{}');
    }) as typeof fetch,
  };
  return { deps, calls };
}

const at4 = { raidIndex: 4, nodeKind: 'deploy_pattern' as const, intentKey: 'run/r4/s1/deploy/a0' };
const arm = (effect: ChaosEffect, raidIndex: number | null = 4) =>
  addChaosFlag(db, { point: 'AFTER_ACTION_BEFORE_CHECKPOINT', raidIndex, nodeKind: 'deploy_pattern', effect });

describe('maybeChaos', () => {
  it('no matching flag → no-op (wrong point, raid or node kind)', async () => {
    arm('KILL_WORKER', 5);
    addChaosFlag(db, { point: 'BEFORE_ACTION', raidIndex: 4, nodeKind: 'deploy_pattern', effect: 'KILL_WORKER' });
    addChaosFlag(db, { point: 'AFTER_ACTION_BEFORE_CHECKPOINT', raidIndex: 4, nodeKind: 'train_army', effect: 'KILL_WORKER' });
    const { deps, calls } = fakeDeps();
    expect(await maybeChaos(db, claim, 'AFTER_ACTION_BEFORE_CHECKPOINT', at4, deps)).toBeNull();
    expect(calls).toEqual([]);
    expect(listChaosFlags(db)).toHaveLength(3);
  });

  it('KILL_WORKER: deletes the flag + CHAOS_TRIGGERED, then kills self; fires once', async () => {
    const id = arm('KILL_WORKER');
    const { deps, calls } = fakeDeps();
    expect(await maybeChaos(db, claim, 'AFTER_ACTION_BEFORE_CHECKPOINT', at4, deps)).toBe('KILL_WORKER');
    expect(calls).toEqual(['killSelf']);
    expect(listChaosFlags(db)).toEqual([]);
    const ev = getEvents(db, { runId: claim.runId }).filter((e) => e.type === 'CHAOS_TRIGGERED');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ raidIndex: 4, epoch: claim.epoch, workerPid: 1 });
    expect(ev[0]!.payload).toMatchObject({ flagId: id, effect: 'KILL_WORKER', point: 'AFTER_ACTION_BEFORE_CHECKPOINT', nodeKind: 'deploy_pattern' });
    expect(await maybeChaos(db, claim, 'AFTER_ACTION_BEFORE_CHECKPOINT', at4, deps)).toBeNull();
  });

  it('a raid-agnostic flag (raidIndex NULL) matches any raid', async () => {
    arm('KILL_WORKER', null);
    const { deps } = fakeDeps();
    expect(await maybeChaos(db, claim, 'AFTER_ACTION_BEFORE_CHECKPOINT', { ...at4, raidIndex: 2 }, deps)).toBe('KILL_WORKER');
  });

  it('KILL_SERVER: kill parent, 300 ms fallback, then self', async () => {
    arm('KILL_SERVER');
    const { deps, calls } = fakeDeps();
    await maybeChaos(db, claim, 'AFTER_ACTION_BEFORE_CHECKPOINT', at4, deps);
    expect(calls).toEqual(['killParent', 'block:300', 'killSelf']);
  });

  it('NETWORK_DOWN_8S_THEN_KILL_WORKER: game NETWORK_DOWN 8 s, then kill self', async () => {
    arm('NETWORK_DOWN_8S_THEN_KILL_WORKER');
    const { deps, calls } = fakeDeps();
    await maybeChaos(db, claim, 'AFTER_ACTION_BEFORE_CHECKPOINT', at4, deps);
    expect(calls).toEqual([
      `fetch:http://game.test/admin/chaos:${JSON.stringify({ fault: 'NETWORK_DOWN', durationMs: JUDGE_NETWORK_DOWN_MS })}:flags=0`,
      'killSelf',
    ]);
  });

  it('JUDGE_FULL (§9.9): flag gone + event, game NETWORK_DOWN 8 s, kill the server, fallback self-kill', async () => {
    arm('JUDGE_FULL');
    const { deps, calls } = fakeDeps();
    expect(await maybeChaos(db, claim, 'AFTER_ACTION_BEFORE_CHECKPOINT', at4, deps)).toBe('JUDGE_FULL');
    expect(calls).toEqual([
      `fetch:http://game.test/admin/chaos:${JSON.stringify({ fault: 'NETWORK_DOWN', durationMs: JUDGE_NETWORK_DOWN_MS })}:flags=0`,
      'killParent', 'block:300', 'killSelf',
    ]);
  });

  it('the kill still happens when the game is unreachable', async () => {
    arm('JUDGE_FULL');
    const { deps, calls } = fakeDeps();
    deps.fetch = (async () => { throw new TypeError('fetch failed'); }) as typeof fetch;
    await maybeChaos(db, claim, 'AFTER_ACTION_BEFORE_CHECKPOINT', at4, deps);
    expect(calls).toEqual(['killParent', 'block:300', 'killSelf']);
  });

  it('a fenced (stale) worker fires nothing and keeps the flag', async () => {
    arm('KILL_WORKER');
    db.prepare(`UPDATE workflow_runs SET lease_epoch = lease_epoch + 1, lease_owner = 'worker-2' WHERE id = ?`).run(claim.runId);
    const { deps, calls } = fakeDeps();
    await expect(maybeChaos(db, claim, 'AFTER_ACTION_BEFORE_CHECKPOINT', at4, deps)).rejects.toThrow();
    expect(calls).toEqual([]);
    expect(listChaosFlags(db)).toHaveLength(1);
  });
});
