/**
 * Status derivation & precedence for RaidLedger Studio (PRD §9.1).
 * Status is always glyph + word + colour, never colour alone.
 */
import type { RunStatus, StepStatus } from '../api';

export type UiStatus =
  | 'failed'
  | 'attention'
  | 'blocked'
  | 'active'
  | 'waiting'
  | 'retrying'
  | 'reused'
  | 'replayed'
  | 'done'
  | 'idle';

export interface StatusMeta {
  state: UiStatus;
  glyph: string;
  word: string;
  tone: UiStatus;
}

export const STATUS_PRECEDENCE: readonly UiStatus[] = [
  'failed',
  'attention',
  'blocked',
  'active',
  'waiting',
  'retrying',
  'reused',
  'replayed',
  'done',
  'idle',
];

export const STATUS_META: Record<UiStatus, StatusMeta> = {
  failed: { state: 'failed', glyph: '✕', word: 'Failed', tone: 'failed' },
  attention: { state: 'attention', glyph: '?', word: 'Needs you', tone: 'attention' },
  blocked: { state: 'blocked', glyph: '⛔', word: 'Blocked', tone: 'blocked' },
  active: { state: 'active', glyph: '●', word: 'Running', tone: 'active' },
  waiting: { state: 'waiting', glyph: '◷', word: 'Waiting', tone: 'waiting' },
  retrying: { state: 'retrying', glyph: '↻', word: 'Retrying', tone: 'retrying' },
  reused: { state: 'reused', glyph: '⟲', word: 'Reused', tone: 'reused' },
  replayed: { state: 'replayed', glyph: '≡', word: 'Replayed by game', tone: 'replayed' },
  done: { state: 'done', glyph: '✓', word: 'Done', tone: 'done' },
  idle: { state: 'idle', glyph: '○', word: 'Idle', tone: 'idle' },
};

export function pickHighestPriorityStatus(states: readonly UiStatus[]): UiStatus {
  for (const candidate of STATUS_PRECEDENCE) {
    if (states.includes(candidate)) return candidate;
  }
  return 'idle';
}

export function runStatusToUi(status: RunStatus): UiStatus {
  switch (status) {
    case 'FAILED':
    case 'CANCELLED':
      return 'failed';
    case 'NEEDS_ATTENTION':
      return 'attention';
    case 'ABORTED_GUARDRAIL':
      return 'blocked';
    case 'RUNNING':
      return 'active';
    case 'WAITING':
    case 'PAUSED':
      return 'waiting';
    case 'COMPLETED':
      return 'done';
    case 'PENDING':
      return 'idle';
  }
  return 'idle';
}

export function stepStatusToUi(status: StepStatus, opts?: { reused?: boolean; replayed?: boolean }): UiStatus {
  const states: UiStatus[] = [];
  switch (status) {
    case 'FAILED':
      states.push('failed');
      break;
    case 'NEEDS_ATTENTION':
      states.push('attention');
      break;
    case 'BLOCKED':
      states.push('blocked');
      break;
    case 'RUNNING':
      states.push('active');
      break;
    case 'RETRYING':
      states.push('retrying');
      break;
    case 'COMPLETED':
      states.push('done');
      break;
  }
  if (opts?.reused) states.push('reused');
  if (opts?.replayed) states.push('replayed');
  return pickHighestPriorityStatus(states);
}
