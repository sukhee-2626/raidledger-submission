/**
 * Graph validation + next-edge resolution (PRD.md v1.1 §5.5). Pure; used by the server AND the UI.
 */
import {
  WorkflowDef,
  type GraphError,
  type GraphValidation,
  type Guardrails,
  type NodeKind,
  type WorkflowEdge,
  type WorkflowNode,
} from './types';

/** Output handles per node kind (§5.3 node catalogue). Every node except `trigger` has one input, `in`. */
export const OUTPUT_HANDLES: Record<NodeKind, readonly string[]> = {
  trigger: ['out'],
  read_village: ['out'],
  verify_army: ['ready', 'not_ready'],
  train_army: ['out'],
  search_match: ['out'],
  condition: ['yes', 'no'],
  script_condition: ['yes', 'no'],
  click_next: ['out'],
  deploy_pattern: ['out'],
  return_home: ['out'],
  wall_dump: ['out'],
  delay: ['out'],
  loop: ['loop', 'done'],
  notify: ['out'],
};

/** Handles that MUST be connected (MISSING_BRANCH). Any other open handle = end of run. */
export const REQUIRED_HANDLES: Partial<Record<NodeKind, readonly string[]>> = {
  condition: ['yes', 'no'],
  script_condition: ['yes', 'no'],
  verify_army: ['ready', 'not_ready'],
  loop: ['loop'],
};

export const INPUT_HANDLE = 'in';

/** Target of the edge leaving (nodeId, handle), or null = the run ends here. */
export function nextNode(def: WorkflowDef, nodeId: string, handle: string): string | null {
  const e = def.edges.find((x: WorkflowEdge) => x.source === nodeId && x.sourceHandle === handle);
  return e ? e.target : null;
}

/**
 * Back edges of a DFS from the trigger (edges are explored in array order).
 * Self-loops count as back edges. Edges that are not reachable from the trigger are never back edges.
 */
export function backEdgeIds(def: WorkflowDef): Set<string> {
  const ids = new Set(def.nodes.map((n: WorkflowNode) => n.id));
  const out = new Map<string, WorkflowEdge[]>();
  for (const e of def.edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) continue;
    const list = out.get(e.source);
    if (list) list.push(e);
    else out.set(e.source, [e]);
  }
  const back = new Set<string>();
  const trigger = def.nodes.find((n) => n.config.kind === 'trigger');
  if (!trigger) return back;

  // 0 = unvisited, 1 = on stack, 2 = done
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (id: string): void => {
    state.set(id, 1);
    for (const e of out.get(id) ?? []) {
      const s = state.get(e.target) ?? 0;
      if (s === 1) back.add(e.id);
      else if (s === 0) visit(e.target);
    }
    state.set(id, 2);
  };
  visit(trigger.id);
  return back;
}

/** True if the edge closes a cycle in the DFS from the trigger (the UI draws it with LoopBackEdge). */
export function isBackEdge(def: WorkflowDef, edgeId: string): boolean {
  return backEdgeIds(def).has(edgeId);
}

/** (a) loop node's `loop` handle, or (b) click_next `out` → search_match. */
function isAllowedBackEdge(e: WorkflowEdge, byId: Map<string, WorkflowNode>): boolean {
  const src = byId.get(e.source);
  const tgt = byId.get(e.target);
  if (!src || !tgt) return false;
  if (src.config.kind === 'loop' && e.sourceHandle === 'loop') return true;
  return src.config.kind === 'click_next' && e.sourceHandle === 'out' && tgt.config.kind === 'search_match';
}

export function validateGraph(def: unknown, guardrails: Guardrails): GraphValidation {
  const parsed = WorkflowDef.safeParse(def);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => ({
        code: 'SCHEMA' as const,
        message: `${i.path.length ? i.path.map(String).join('.') : '(root)'}: ${i.message}`,
      })),
    };
  }
  const d = parsed.data;
  const errors: GraphError[] = [];

  // DUPLICATE_ID (nodes, then edges); the first occurrence wins for lookups.
  const byId = new Map<string, WorkflowNode>();
  for (const n of d.nodes) {
    if (byId.has(n.id)) errors.push({ code: 'DUPLICATE_ID', message: `duplicate node id "${n.id}"`, nodeId: n.id });
    else byId.set(n.id, n);
  }
  const edgeIds = new Set<string>();
  for (const e of d.edges) {
    if (edgeIds.has(e.id)) errors.push({ code: 'DUPLICATE_ID', message: `duplicate edge id "${e.id}"`, edgeId: e.id });
    edgeIds.add(e.id);
  }

  // NO_TRIGGER / MULTIPLE_TRIGGERS
  const triggers = d.nodes.filter((n: WorkflowNode) => n.config.kind === 'trigger');
  if (triggers.length === 0) errors.push({ code: 'NO_TRIGGER', message: 'the graph needs exactly one Start (trigger) node' });
  for (const t of triggers.slice(1)) {
    errors.push({ code: 'MULTIPLE_TRIGGERS', message: `only one Start node is allowed; "${t.id}" is extra`, nodeId: t.id });
  }

  // Per-edge checks
  const fanout = new Map<string, string>(); // `${source}\u0000${handle}` → first edge id
  for (const e of d.edges) {
    const src = byId.get(e.source);
    const tgt = byId.get(e.target);
    if (!src || !tgt) {
      const missing = !src ? `source "${e.source}"` : `target "${e.target}"`;
      errors.push({ code: 'DANGLING_EDGE', message: `edge "${e.id}" points to a missing ${missing}`, edgeId: e.id });
      continue;
    }
    if (e.source === e.target) {
      errors.push({ code: 'SELF_LOOP', message: `edge "${e.id}" connects "${e.source}" to itself`, edgeId: e.id, nodeId: e.source });
    }
    if (tgt.config.kind === 'trigger') {
      errors.push({ code: 'TRIGGER_HAS_INPUT', message: `edge "${e.id}" targets the Start node`, edgeId: e.id, nodeId: tgt.id });
    }
    const handles = OUTPUT_HANDLES[src.config.kind];
    if (!handles.includes(e.sourceHandle)) {
      errors.push({
        code: 'UNKNOWN_HANDLE',
        message: `"${src.config.kind}" has no output "${e.sourceHandle}" (expected ${handles.join(' | ')})`,
        edgeId: e.id,
        nodeId: src.id,
      });
    }
    const key = `${e.source}\u0000${e.sourceHandle}`;
    const first = fanout.get(key);
    if (first !== undefined) {
      errors.push({
        code: 'HANDLE_FANOUT',
        message: `output "${e.sourceHandle}" of "${e.source}" already has edge "${first}"`,
        edgeId: e.id,
        nodeId: e.source,
      });
    } else fanout.set(key, e.id);
    if (src.config.kind === 'click_next' && e.sourceHandle === 'out' && tgt.config.kind !== 'search_match') {
      errors.push({
        code: 'NEXT_NOT_TO_SEARCH',
        message: `Click Next must lead back to a Search for Match node, not "${tgt.id}"`,
        edgeId: e.id,
        nodeId: src.id,
      });
    }
  }

  // Per-node checks: MISSING_BRANCH, LOOP_OVER_LIMIT
  for (const n of byId.values()) {
    for (const h of REQUIRED_HANDLES[n.config.kind] ?? []) {
      if (!d.edges.some((e) => e.source === n.id && e.sourceHandle === h && byId.has(e.target))) {
        errors.push({ code: 'MISSING_BRANCH', message: `"${n.id}" needs its "${h}" output connected`, nodeId: n.id });
      }
    }
    if (n.config.kind === 'loop' && n.config.count > guardrails.maxRaids) {
      errors.push({
        code: 'LOOP_OVER_LIMIT',
        message: `loop count ${n.config.count} exceeds the Max raids guardrail (${guardrails.maxRaids})`,
        nodeId: n.id,
      });
    }
  }

  // Reachability + cycles need exactly one trigger.
  if (triggers.length === 1 && triggers[0]) {
    const root = triggers[0].id;
    const seen = new Set<string>([root]);
    const queue = [root];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const e of d.edges) {
        if (e.source === cur && byId.has(e.target) && !seen.has(e.target)) {
          seen.add(e.target);
          queue.push(e.target);
        }
      }
    }
    for (const n of byId.values()) {
      if (!seen.has(n.id)) errors.push({ code: 'UNREACHABLE', message: `"${n.id}" cannot be reached from Start`, nodeId: n.id });
    }

    const back = backEdgeIds(d);
    for (const e of d.edges) {
      if (!back.has(e.id) || e.source === e.target) continue; // self-loops are reported as SELF_LOOP
      if (byId.get(e.target)?.config.kind === 'trigger') continue; // already TRIGGER_HAS_INPUT
      if (!isAllowedBackEdge(e, byId)) {
        errors.push({
          code: 'INVALID_CYCLE',
          message: `edge "${e.id}" (${e.source} → ${e.target}) closes a cycle; only Loop and Click Next → Search may loop back`,
          edgeId: e.id,
          nodeId: e.source,
        });
      }
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, def: d };
}