/**
 * Lossless bidirectional serialization between RaidLedger WorkflowDef and React Flow v12
 * nodes/edges (B-06, B-T-GRAPHUI).
 */
import type { Edge, Node } from '@xyflow/react';
import { backEdgeIds, INPUT_HANDLE } from '../../../shared/graph';
import type { GraphError, NodeConfig, NodeKind, WorkflowDef, WorkflowEdge, WorkflowNode } from '../api';
import type { UiStatus } from '../lib/derive';

export interface RaidNodeData extends Record<string, unknown> {
  label: string;
  config: NodeConfig;
  errors: GraphError[];
  status?: UiStatus;
  execCount?: number;
  liveDetail?: string;
}

export type RaidFlowNode = Node<RaidNodeData, 'raid'>;

export interface RaidEdgeData extends Record<string, unknown> {
  isBack: boolean;
  loopVariant: 'loop' | 'next' | null;
  loopCount?: number;
  hasError: boolean;
}

export type RaidFlowEdge = Edge<RaidEdgeData>;

export interface ToFlowOptions {
  errors?: readonly GraphError[];
  statusByNode?: ReadonlyMap<string, { status: UiStatus; execCount: number; liveDetail?: string }>;
}

/** Convert a RaidLedger WorkflowDef into React Flow v12 nodes and edges. */
export function workflowDefToFlow(
  def: WorkflowDef,
  opts: ToFlowOptions = {},
): { nodes: RaidFlowNode[]; edges: RaidFlowEdge[] } {
  const errors = opts.errors ?? [];
  const backIds = backEdgeIds(def);
  const nodeMap = new Map<string, WorkflowNode>(def.nodes.map((n: WorkflowNode) => [n.id, n]));

  const nodes: RaidFlowNode[] = def.nodes.map((n: WorkflowNode) => {
    const nodeErrors = errors.filter((e) => e.nodeId === n.id);
    const live = opts.statusByNode?.get(n.id);
    return {
      id: n.id,
      type: 'raid',
      position: { x: n.position.x, y: n.position.y },
      data: {
        label: n.label,
        config: n.config,
        errors: nodeErrors,
        status: live?.status,
        execCount: live?.execCount,
        liveDetail: live?.liveDetail,
      },
    };
  });

  const edges: RaidFlowEdge[] = def.edges.map((e: WorkflowEdge) => {
    const isBack = backIds.has(e.id);
    const src = nodeMap.get(e.source);
    const loopVariant: 'loop' | 'next' | null = isBack
      ? src?.config.kind === 'click_next'
        ? 'next'
        : 'loop'
      : null;
    const loopCount = src?.config.kind === 'loop' ? src.config.count : undefined;
    const hasError = errors.some((err) => err.edgeId === e.id);

    return {
      id: e.id,
      source: e.source,
      sourceHandle: e.sourceHandle,
      target: e.target,
      targetHandle: INPUT_HANDLE,
      type: isBack ? 'loopBack' : 'smoothstep',
      className: hasError ? 'raid-edge-error' : undefined,
      data: {
        isBack,
        loopVariant,
        loopCount,
        hasError,
      },
    };
  });

  return { nodes, edges };
}

/** Convert React Flow v12 nodes and edges back into a clean RaidLedger WorkflowDef. */
export function flowToWorkflowDef(nodes: readonly RaidFlowNode[], edges: readonly RaidFlowEdge[]): WorkflowDef {
  const wfNodes: WorkflowNode[] = nodes.map((n) => ({
    id: n.id,
    label: n.data.label,
    position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
    config: n.data.config,
  }));

  const wfEdges: WorkflowEdge[] = edges.map((e) => ({
    id: e.id,
    source: e.source,
    sourceHandle: e.sourceHandle ?? 'out',
    target: e.target,
  }));

  return { nodes: wfNodes, edges: wfEdges };
}

/** Re-annotate existing React Flow nodes/edges with updated validation errors & back-edge routing without losing selection. */
export function annotateFlow(
  nodes: readonly RaidFlowNode[],
  edges: readonly RaidFlowEdge[],
  errors: readonly GraphError[],
): { nodes: RaidFlowNode[]; edges: RaidFlowEdge[] } {
  const def = flowToWorkflowDef(nodes, edges);
  const backIds = backEdgeIds(def);
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  const nextNodes = nodes.map((n) => {
    const nodeErrors = errors.filter((e) => e.nodeId === n.id);
    return {
      ...n,
      data: { ...n.data, errors: nodeErrors },
    };
  });

  const nextEdges: RaidFlowEdge[] = edges.map((e) => {
    const isBack = backIds.has(e.id);
    const src = nodeMap.get(e.source);
    const loopVariant: 'loop' | 'next' | null = isBack
      ? src?.data.config.kind === 'click_next'
        ? 'next'
        : 'loop'
      : null;
    const loopCount = src?.data.config.kind === 'loop' ? src.data.config.count : undefined;
    const hasError = errors.some((err) => err.edgeId === e.id);
    return {
      ...e,
      type: isBack ? 'loopBack' : 'smoothstep',
      className: hasError ? 'raid-edge-error' : undefined,
      data: { isBack, loopVariant, loopCount, hasError },
    };
  });

  return { nodes: nextNodes, edges: nextEdges };
}

/** Generate the next valid snake_case node id `${kind}_${n}` matching ^[a-z0-9_]{1,40}$. */
export function nextNodeId(nodes: readonly { id: string }[], kind: NodeKind): string {
  const existing = new Set(nodes.map((n) => n.id));
  const prefix = kind.slice(0, 32);
  let i = 1;
  while (existing.has(`${prefix}_${i}`)) i += 1;
  return `${prefix}_${i}`;
}

/** Generate the next unique edge id. */
export function nextEdgeId(edges: readonly { id: string }[]): string {
  const existing = new Set(edges.map((e) => e.id));
  let i = 1;
  while (existing.has(`e${i}`)) i += 1;
  return `e${i}`;
}
