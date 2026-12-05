/**
 * Right 360px Inspector drawer for RaidLedger Builder (PRD §9.3).
 * Shows the selected node's configuration form (all 14 kinds) or the workflow Guardrails
 * form when nothing is selected.
 */
import { useEffect, useState, type KeyboardEvent } from 'react';
import { AlertCircle, Lock, Play, Plus, Shield, Trash2, X } from 'lucide-react';
import { PATTERN_GRID, patternCellToPoint } from '../../../shared/game-contract';
import {
  api,
  HttpApiError,
  type Guardrails,
  type Metric,
  type NodeConfig,
  type Point01,
  type Rule,
  type SandboxResult,
} from '../api';
import { METRIC_OPTIONS, NODE_SPECS } from './nodeSpecs';
import { nodeKindIcon } from './RaidNode';
import type { RaidFlowNode } from './serialize';

export interface InspectorProps {
  selectedNode: RaidFlowNode | null;
  guardrails: Guardrails;
  onUpdateNode: (nodeId: string, patch: { label?: string; config?: NodeConfig }) => void;
  onDeleteNode: (nodeId: string) => void;
  onClearSelection: () => void;
  onUpdateGuardrails: (next: Guardrails) => void;
}

const RULE_OPS: readonly Rule['op'][] = ['>', '>=', '<', '<=', '=='];

const SCRIPT_INPUT_FIELDS: readonly { path: string; hint: string }[] = [
  { path: 'input.base', hint: '{ gold, elixir, dark, collectorsFull, deadBase } | null' },
  { path: 'input.village', hint: '{ gold, elixir, dark, gems, trophies, goldStoragePct, elixirStoragePct } | null' },
  { path: 'input.army', hint: '{ percent, spellsReady } | null' },
  { path: 'input.raidIndex', hint: 'number (1..N)' },
  { path: 'input.searchAttempt', hint: 'number (1..M)' },
  { path: 'input.now', hint: 'epoch ms' },
  { path: 'input.seed', hint: 'deterministic seed' },
];

const PERIMETER_PRESET: Point01[] = [
  patternCellToPoint(0, 3),
  patternCellToPoint(0, 6),
  patternCellToPoint(0, 9),
  patternCellToPoint(3, 0),
  patternCellToPoint(6, 0),
  patternCellToPoint(9, 0),
  patternCellToPoint(11, 3),
  patternCellToPoint(11, 6),
  patternCellToPoint(11, 9),
  patternCellToPoint(3, 11),
  patternCellToPoint(6, 11),
  patternCellToPoint(9, 11),
];

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function pointToCellKey(p: Point01): string {
  const col = Math.min(PATTERN_GRID - 1, Math.max(0, Math.floor(p.u * PATTERN_GRID)));
  const row = Math.min(PATTERN_GRID - 1, Math.max(0, Math.floor(p.v * PATTERN_GRID)));
  return `${col}:${row}`;
}

export function Inspector({
  selectedNode,
  guardrails,
  onUpdateNode,
  onDeleteNode,
  onClearSelection,
  onUpdateGuardrails,
}: InspectorProps) {
  if (!selectedNode) {
    return <GuardrailsPanel guardrails={guardrails} onChange={onUpdateGuardrails} />;
  }

  const { config, label, errors } = selectedNode.data;
  const spec = NODE_SPECS[config.kind];

  const patchConfig = (next: NodeConfig) => {
    onUpdateNode(selectedNode.id, { config: next });
  };

  return (
    <aside className="builder-inspector" aria-label="Node inspector">
      <div className="inspector-head">
        <div className="inspector-head-title">
          <span className={`raid-node-icon accent-${spec.accent}`}>{nodeKindIcon(config.kind, 15)}</span>
          <div className="inspector-head-meta">
            <h2>{spec.label}</h2>
            <div className="inspector-sub">
              <span className="mono">{selectedNode.id}</span>
              <span className={`raid-class-chip class-${spec.actionClass.toLowerCase()}`}>{spec.actionClass}</span>
            </div>
          </div>
        </div>
        <div className="inspector-head-actions">
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={() => onDeleteNode(selectedNode.id)}
            title="Delete node (Del)"
            aria-label={`Delete ${label}`}
          >
            <Trash2 size={13} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={onClearSelection}
            title="Back to Guardrails"
            aria-label="Show guardrails"
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      </div>

      <div className="inspector-scroll">
        {errors.length > 0 && (
          <div className="inspector-errors" role="alert">
            <div className="inspector-errors-head">
              <AlertCircle size={14} aria-hidden />
              <span>
                {errors.length} validation {errors.length === 1 ? 'error' : 'errors'}
              </span>
            </div>
            <ul>
              {errors.map((err, i) => (
                <li key={`${err.code}-${i}`}>
                  <span className="mono">{err.code}</span> — {err.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        <label className="field">
          <span>Label</span>
          <input
            type="text"
            name="nodeLabel"
            autoComplete="off"
            value={label}
            maxLength={60}
            onChange={(e) => onUpdateNode(selectedNode.id, { label: e.target.value })}
          />
        </label>

        <div className="inspector-divider" />

        {config.kind === 'condition' && <ConditionEditor config={config} onChange={patchConfig} />}
        {config.kind === 'script_condition' && (
          <ScriptEditor key={selectedNode.id} config={config} onChange={patchConfig} />
        )}
        {config.kind === 'deploy_pattern' && <DeployPatternEditor config={config} onChange={patchConfig} />}
        {config.kind === 'verify_army' && (
          <div className="inspector-section">
            <label className="check-row">
              <input
                type="checkbox"
                checked={config.requireSpells}
                onChange={(e) => patchConfig({ ...config, requireSpells: e.target.checked })}
              />
              <span>Require spells ready</span>
            </label>
            <label className="field">
              <span>Wait for ready (ms)</span>
              <input
                type="number"
                className="mono"
                min={0}
                max={120_000}
                step={1000}
                value={config.waitForReadyMs}
                onChange={(e) =>
                  patchConfig({ ...config, waitForReadyMs: clampInt(e.target.value, 0, 120_000, config.waitForReadyMs) })
                }
              />
            </label>
          </div>
        )}
        {config.kind === 'train_army' && (
          <div className="inspector-section">
            <label className="check-row">
              <input
                type="checkbox"
                checked={config.waitUntilReady}
                onChange={(e) => patchConfig({ ...config, waitUntilReady: e.target.checked })}
              />
              <span>Wait until army reaches 100%</span>
            </label>
            <label className="field">
              <span>Timeout (ms)</span>
              <input
                type="number"
                className="mono"
                min={1000}
                max={120_000}
                step={1000}
                value={config.timeoutMs}
                onChange={(e) =>
                  patchConfig({ ...config, timeoutMs: clampInt(e.target.value, 1000, 120_000, config.timeoutMs) })
                }
              />
            </label>
          </div>
        )}
        {config.kind === 'return_home' && (
          <div className="inspector-section">
            <label className="check-row">
              <input
                type="checkbox"
                checked={config.retrain}
                onChange={(e) => patchConfig({ ...config, retrain: e.target.checked })}
              />
              <span>Queue army retrain after returning home</span>
            </label>
          </div>
        )}
        {config.kind === 'wall_dump' && (
          <div className="inspector-section">
            <label className="field">
              <span>Keep gold above</span>
              <input
                type="number"
                className="mono"
                min={0}
                max={8_000_000}
                step={100_000}
                value={config.keepGoldAbove}
                onChange={(e) =>
                  patchConfig({
                    ...config,
                    keepGoldAbove: clampInt(e.target.value, 0, 8_000_000, config.keepGoldAbove),
                  })
                }
              />
            </label>
            <label className="field">
              <span>Max walls per raid (1–20)</span>
              <input
                type="number"
                className="mono"
                min={1}
                max={20}
                value={config.maxWalls}
                onChange={(e) =>
                  patchConfig({ ...config, maxWalls: clampInt(e.target.value, 1, 20, config.maxWalls) })
                }
              />
            </label>
            <p className="inspector-hint">Each wall upgrade costs 500,000 gold and writes its own action intent.</p>
          </div>
        )}
        {config.kind === 'delay' && (
          <div className="inspector-section">
            <div className="field-row">
              <label className="field">
                <span>Duration (ms)</span>
                <input
                  type="number"
                  className="mono"
                  min={0}
                  max={3_600_000}
                  step={500}
                  value={config.ms}
                  onChange={(e) => patchConfig({ ...config, ms: clampInt(e.target.value, 0, 3_600_000, config.ms) })}
                />
              </label>
              <label className="field">
                <span>Jitter (ms)</span>
                <input
                  type="number"
                  className="mono"
                  min={0}
                  max={60_000}
                  step={100}
                  value={config.jitterMs}
                  onChange={(e) =>
                    patchConfig({ ...config, jitterMs: clampInt(e.target.value, 0, 60_000, config.jitterMs) })
                  }
                />
              </label>
            </div>
            <p className="inspector-hint">Wake deadline is persisted in SQLite; kills or restarts never reset the timer.</p>
          </div>
        )}
        {config.kind === 'loop' && (
          <div className="inspector-section">
            <label className="field">
              <span>Raid count (1–{guardrails.maxRaids})</span>
              <input
                type="number"
                className="mono"
                min={1}
                max={25}
                value={config.count}
                onChange={(e) => patchConfig({ ...config, count: clampInt(e.target.value, 1, 25, config.count) })}
              />
            </label>
            <p className={config.count > guardrails.maxRaids ? 'inspector-warn' : 'inspector-hint'}>
              {config.count > guardrails.maxRaids
                ? `Exceeds Max raids guardrail (${guardrails.maxRaids}). Lower count or raise the guardrail.`
                : `Capped by the Max raids guardrail (${guardrails.maxRaids}). Connect "Loop" back into the raid body.`}
            </p>
          </div>
        )}
        {config.kind === 'notify' && (
          <div className="inspector-section">
            <label className="field">
              <span>Alert title</span>
              <input
                type="text"
                name="notifyTitle"
                autoComplete="off"
                maxLength={120}
                value={config.title}
                onChange={(e) => patchConfig({ ...config, title: e.target.value })}
              />
            </label>
            <label className="field">
              <span>Message</span>
              <textarea
                rows={3}
                maxLength={500}
                value={config.message}
                onChange={(e) => patchConfig({ ...config, message: e.target.value })}
              />
            </label>
            <p className="inspector-hint">Enqueued transactionally in the Discord webhook outbox with dedupe key.</p>
          </div>
        )}
        {(config.kind === 'trigger' ||
          config.kind === 'read_village' ||
          config.kind === 'search_match' ||
          config.kind === 'click_next') && (
          <div className="inspector-info-box">
            <p>{spec.description}</p>
            <p className="inspector-hint">No additional parameters required for this block.</p>
          </div>
        )}
      </div>

      <div className="inspector-foot">
        <button type="button" className="btn btn-sm btn-quiet" onClick={onClearSelection}>
          <Shield size={13} aria-hidden />
          Edit workflow guardrails
        </button>
      </div>
    </aside>
  );
}

/* ================================================================== Condition */

function ConditionEditor({
  config,
  onChange,
}: {
  config: Extract<NodeConfig, { kind: 'condition' }>;
  onChange: (next: NodeConfig) => void;
}) {
  const updateRule = (idx: number, patch: Partial<Rule>) => {
    const nextRules = config.rules.map((r, i) => (i === idx ? { ...r, ...patch } : r));
    onChange({ ...config, rules: nextRules });
  };

  const removeRule = (idx: number) => {
    onChange({ ...config, rules: config.rules.filter((_r, i: number) => i !== idx) });
  };

  const addRule = () => {
    if (config.rules.length >= 8) return;
    onChange({
      ...config,
      rules: [...config.rules, { metric: 'base.goldPlusElixir', op: '>', value: 500_000 }],
    });
  };

  return (
    <div className="inspector-section">
      <div className="inspector-row-between">
        <span className="inspector-section-title">Match mode</span>
        <div className="segmented" role="group" aria-label="Condition match mode">
          <button
            type="button"
            className={config.mode === 'all' ? 'is-active' : ''}
            aria-pressed={config.mode === 'all'}
            onClick={() => onChange({ ...config, mode: 'all' })}
          >
            All (AND)
          </button>
          <button
            type="button"
            className={config.mode === 'any' ? 'is-active' : ''}
            aria-pressed={config.mode === 'any'}
            onClick={() => onChange({ ...config, mode: 'any' })}
          >
            Any (OR)
          </button>
        </div>
      </div>

      <div className="rules-list">
        {config.rules.map((rule: Rule, idx: number) => (
          <div key={idx} className="rule-row">
            <select
              aria-label={`Rule ${idx + 1} metric`}
              value={rule.metric}
              onChange={(e) => updateRule(idx, { metric: e.target.value as Metric })}
            >
              {METRIC_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <select
              aria-label={`Rule ${idx + 1} operator`}
              className="rule-op mono"
              value={rule.op}
              onChange={(e) => updateRule(idx, { op: e.target.value as Rule['op'] })}
            >
              {RULE_OPS.map((op) => (
                <option key={op} value={op}>
                  {op}
                </option>
              ))}
            </select>
            <input
              type="number"
              aria-label={`Rule ${idx + 1} threshold`}
              className="rule-val mono"
              value={rule.value}
              onChange={(e) => {
                const v = Number(e.target.value);
                updateRule(idx, { value: Number.isFinite(v) ? v : 0 });
              }}
            />
            <button
              type="button"
              className="btn btn-sm btn-quiet rule-del"
              onClick={() => removeRule(idx)}
              aria-label={`Remove rule ${idx + 1}`}
              title="Remove rule"
            >
              <X size={13} aria-hidden />
            </button>
          </div>
        ))}
        {config.rules.length === 0 && <p className="inspector-hint">No numeric rules. Add a rule or require dead base.</p>}
      </div>

      <button
        type="button"
        className="btn btn-sm"
        onClick={addRule}
        disabled={config.rules.length >= 8}
      >
        <Plus size={13} aria-hidden />
        Add rule ({config.rules.length}/8)
      </button>

      <label className="check-row">
        <input
          type="checkbox"
          checked={config.requireDeadBase}
          onChange={(e) => onChange({ ...config, requireDeadBase: e.target.checked })}
        />
        <span>Require dead base (collectors full ≥ 2)</span>
      </label>
    </div>
  );
}

/* ================================================================== Script Condition */

function ScriptEditor({
  config,
  onChange,
}: {
  config: Extract<NodeConfig, { kind: 'script_condition' }>;
  onChange: (next: NodeConfig) => void;
}) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<SandboxResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  useEffect(() => {
    setResult(null);
    setTestError(null);
  }, [config.code]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const el = e.currentTarget;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const next = `${config.code.slice(0, start)}  ${config.code.slice(end)}`;
    onChange({ ...config, code: next });
    window.requestAnimationFrame(() => {
      el.selectionStart = start + 2;
      el.selectionEnd = start + 2;
    });
  };

  const runTest = async () => {
    setTesting(true);
    setTestError(null);
    try {
      const res = await api.testSandbox({ code: config.code });
      setResult(res);
    } catch (err) {
      setResult(null);
      setTestError(
        err instanceof HttpApiError ? `${err.code}: ${err.message}` : 'Sandbox API unreachable (start server on :4000)',
      );
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="inspector-section">
      <label className="field">
        <span>QuickJS WASM Script (returns {`{ verdict: 'yes'|'no', reason }`})</span>
        <textarea
          className="mono script-textarea"
          rows={9}
          maxLength={4000}
          spellCheck={false}
          value={config.code}
          onKeyDown={onKeyDown}
          onChange={(e) => onChange({ ...config, code: e.target.value })}
        />
      </label>

      <div className="inspector-row-between">
        <span className="inspector-hint mono">{config.code.length} / 4000 chars · fail-closed</span>
        <button type="button" className="btn btn-sm" onClick={runTest} disabled={testing || config.code.trim().length === 0}>
          <Play size={12} aria-hidden />
          {testing ? 'Testing…' : 'Test in Sandbox'}
        </button>
      </div>

      {testError && (
        <div className="sandbox-result is-error" role="alert">
          <span className="mono">{testError}</span>
        </div>
      )}

      {result && (
        <div className={`sandbox-result${result.ok ? '' : ' is-error'}`}>
          <div className="sandbox-result-head">
            <span className={`sandbox-verdict verdict-${result.verdict}`}>
              verdict: {result.verdict.toUpperCase()}
            </span>
            <span className="mono muted">{result.durationMs.toFixed(1)} ms</span>
          </div>
          {result.reason && <div className="sandbox-reason">{result.reason}</div>}
          {result.error && (
            <div className="sandbox-err-line mono">
              {result.error.class}: {result.error.message}
            </div>
          )}
          {result.logs.length > 0 && (
            <pre className="sandbox-logs mono">{result.logs.join('\n')}</pre>
          )}
        </div>
      )}

      <div className="script-inputs">
        <span className="inspector-section-title">Read-only input.* context</span>
        <ul>
          {SCRIPT_INPUT_FIELDS.map((f) => (
            <li key={f.path}>
              <code className="mono">{f.path}</code>
              <span className="muted">{f.hint}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ================================================================== Deploy Pattern (12×12) */

function DeployPatternEditor({
  config,
  onChange,
}: {
  config: Extract<NodeConfig, { kind: 'deploy_pattern' }>;
  onChange: (next: NodeConfig) => void;
}) {
  const activeSet = new Set(config.points.map(pointToCellKey));

  const toggleCell = (col: number, row: number) => {
    const key = `${col}:${row}`;
    if (activeSet.has(key)) {
      const nextPts = config.points.filter((p) => pointToCellKey(p) !== key);
      onChange({ ...config, points: nextPts });
    } else {
      if (config.points.length >= 40) return;
      onChange({ ...config, points: [...config.points, patternCellToPoint(col, row)] });
    }
  };

  return (
    <div className="inspector-section">
      <label className="field">
        <span>Pattern name</span>
        <input
          type="text"
          name="patternName"
          autoComplete="off"
          maxLength={40}
          value={config.patternName}
          onChange={(e) => onChange({ ...config, patternName: e.target.value })}
        />
      </label>

      <div className="inspector-row-between">
        <span className="inspector-section-title">
          Drop zone (12×12) · <span className="mono">{config.points.length} / 40</span>
        </span>
        <div className="deploy-actions">
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => onChange({ ...config, points: PERIMETER_PRESET })}
          >
            Perimeter
          </button>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => onChange({ ...config, points: [] })}
            disabled={config.points.length === 0}
          >
            Clear
          </button>
        </div>
      </div>

      <div className="deploy-grid" role="group" aria-label="12 by 12 troop deploy pattern grid">
        {Array.from({ length: PATTERN_GRID * PATTERN_GRID }, (_, idx) => {
          const row = Math.floor(idx / PATTERN_GRID);
          const col = idx % PATTERN_GRID;
          const key = `${col}:${row}`;
          const isActive = activeSet.has(key);
          const dist = Math.abs(col - 5.5) + Math.abs(row - 5.5);
          const isBaseCore = dist <= 3.5;
          const isBaseRing = dist > 3.5 && dist <= 5;
          return (
            <button
              key={key}
              type="button"
              className={`deploy-cell${isBaseCore ? ' is-core' : isBaseRing ? ' is-ring' : ''}${isActive ? ' is-active' : ''}`}
              onClick={() => toggleCell(col, row)}
              aria-pressed={isActive}
              aria-label={`Cell col ${col + 1}, row ${row + 1}${isActive ? ' (deploy point)' : ''}`}
              title={`(${col + 1}, ${row + 1})`}
            />
          );
        })}
      </div>

      <p className={config.points.length === 0 ? 'inspector-warn' : 'inspector-hint'}>
        {config.points.length === 0
          ? 'Add at least 1 deploy point (max 40).'
          : 'Click cells around the diamond base silhouette to toggle troop taps. Mapped to field 300..779 × 100..499.'}
      </p>
    </div>
  );
}

/* ================================================================== Guardrails */

function GuardrailsPanel({
  guardrails,
  onChange,
}: {
  guardrails: Guardrails;
  onChange: (next: Guardrails) => void;
}) {
  return (
    <aside className="builder-inspector" aria-label="Workflow guardrails">
      <div className="inspector-head">
        <div className="inspector-head-title">
          <span className="raid-node-icon accent-gold">
            <Shield size={15} aria-hidden />
          </span>
          <div className="inspector-head-meta">
            <h2>Guardrails</h2>
            <span className="muted">Enforced before every tap</span>
          </div>
        </div>
      </div>

      <div className="inspector-scroll">
        <div className="locked-guardrails">
          <div className="locked-row">
            <Lock size={14} className="locked-icon" aria-hidden />
            <div className="locked-body">
              <div className="locked-title">Zero gem spend: always on</div>
              <div className="muted">Gem delta must stay 0; GEM_CONFIRM is hard-blocked.</div>
            </div>
          </div>
          <div className="locked-row">
            <Lock size={14} className="locked-icon" aria-hidden />
            <div className="locked-body">
              <div className="locked-title">Screen check before every tap: always on</div>
              <div className="muted">Worker senses and verifies screen anchors before acting.</div>
            </div>
          </div>
        </div>

        <div className="inspector-divider" />

        <div className="inspector-section">
          <label className="field">
            <span>Max raids (1–25)</span>
            <input
              type="number"
              className="mono"
              min={1}
              max={25}
              value={guardrails.maxRaids}
              onChange={(e) =>
                onChange({ ...guardrails, maxRaids: clampInt(e.target.value, 1, 25, guardrails.maxRaids) })
              }
            />
          </label>

          <label className="field">
            <span>Min trophy floor (0–6000)</span>
            <input
              type="number"
              className="mono"
              min={0}
              max={6000}
              step={50}
              value={guardrails.minTrophyFloor}
              onChange={(e) =>
                onChange({
                  ...guardrails,
                  minTrophyFloor: clampInt(e.target.value, 0, 6000, guardrails.minTrophyFloor),
                })
              }
            />
          </label>

          <label className="field">
            <span>Max consecutive skips (1–50)</span>
            <input
              type="number"
              className="mono"
              min={1}
              max={50}
              value={guardrails.maxConsecutiveSkips}
              onChange={(e) =>
                onChange({
                  ...guardrails,
                  maxConsecutiveSkips: clampInt(e.target.value, 1, 50, guardrails.maxConsecutiveSkips),
                })
              }
            />
          </label>

          <div className="field-row">
            <label className="field">
              <span>Max run minutes</span>
              <input
                type="number"
                className="mono"
                min={1}
                max={240}
                value={guardrails.maxRunMinutes}
                onChange={(e) =>
                  onChange({
                    ...guardrails,
                    maxRunMinutes: clampInt(e.target.value, 1, 240, guardrails.maxRunMinutes),
                  })
                }
              />
            </label>
            <label className="field">
              <span>Max taps / sec</span>
              <input
                type="number"
                className="mono"
                min={1}
                max={10}
                value={guardrails.maxTapsPerSecond}
                onChange={(e) =>
                  onChange({
                    ...guardrails,
                    maxTapsPerSecond: clampInt(e.target.value, 1, 10, guardrails.maxTapsPerSecond),
                  })
                }
              />
            </label>
          </div>
        </div>
      </div>

      <div className="inspector-foot">
        <span className="muted">Select any block on the canvas to edit its parameters.</span>
      </div>
    </aside>
  );
}
