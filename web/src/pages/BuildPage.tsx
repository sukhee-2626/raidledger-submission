/**
 * Visual Workflow Builder page (PRD §9.3, Ticket B-06).
 * React Flow v12 (@xyflow/react@12.12.1) canvas, left drag/click palette, right node/guardrails
 * inspector, debounced shared/graph.ts validation, 50-step Undo/Redo, Schedule modal, and Lock & Queue.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from 'react';
import {
  applyEdgeChanges,
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type EdgeChange,
  type NodeChange,
  type OnConnectEnd,
  type OnSelectionChangeParams,
} from '@xyflow/react';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FilePlus2,
  Lock,
  Maximize2,
  Redo2,
  Save,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { INPUT_HANDLE, OUTPUT_HANDLES, validateGraph } from '../../../shared/graph';
import deadBaseTemplateJson from '../../../shared/templates/dead-base-farmer.json';
import {
  api,
  HttpApiError,
  type GraphError,
  type Guardrails,
  type NodeConfig,
  type NodeKind,
  type Schedule,
  type WorkflowDef,
  type WorkflowTemplate,
} from '../api';
import { Inspector } from '../builder/Inspector';
import { LoopBackEdge } from '../builder/LoopBackEdge';
import { DEFAULT_GUARDRAILS, NODE_SPECS } from '../builder/nodeSpecs';
import { Palette } from '../builder/Palette';
import { RaidNode } from '../builder/RaidNode';
import {
  annotateFlow,
  flowToWorkflowDef,
  nextEdgeId,
  nextNodeId,
  workflowDefToFlow,
  type RaidFlowEdge,
  type RaidFlowNode,
} from '../builder/serialize';
import { hrefFor, navigate } from '../router';

// Module-scope React Flow registries (never recreated inside render)
const nodeTypes = { raid: RaidNode };
const edgeTypes = { loopBack: LoopBackEdge };
const defaultEdgeOptions = { type: 'smoothstep' as const };
const BUILD_FIT_VIEW_OPTIONS = { padding: 0.16 } as const;
const PRO_OPTIONS = { hideAttribution: true } as const;

function minimapNodeColor(n: RaidFlowNode): string {
  if (n.data.errors.length > 0) return '#ef4444';
  const accent = NODE_SPECS[n.data.config.kind]?.accent;
  if (accent === 'gold') return '#eab308';
  if (accent === 'crimson') return '#ef4444';
  if (accent === 'elixir') return '#d946ef';
  if (accent === 'emerald') return '#22c55e';
  if (accent === 'dark-elixir') return '#8b5cf6';
  if (accent === 'amber') return '#f59e0b';
  return '#3b82f6';
}

const FALLBACK_TEMPLATE = deadBaseTemplateJson as unknown as WorkflowTemplate;
const MAX_HISTORY = 50;

interface HistorySnapshot {
  nodes: RaidFlowNode[];
  edges: RaidFlowEdge[];
}

export interface BuildPageProps {
  workflowId: string;
  onToast: (tone: 'info' | 'error', text: string) => void;
  onHeaderSlot: (slot: ReactNode) => void;
}

export function BuildPage(props: BuildPageProps) {
  return (
    <ReactFlowProvider>
      <BuildWorkspace {...props} />
    </ReactFlowProvider>
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function annotationSignature(nodes: readonly RaidFlowNode[], edges: readonly RaidFlowEdge[]): string {
  const nSig = nodes
    .map((n) => `${n.id}:${n.data.errors.map((e) => `${e.code}:${e.message}`).join(',')}`)
    .join('|');
  const eSig = edges
    .map(
      (e) =>
        `${e.id}:${e.type ?? ''}:${e.data?.hasError ? 1 : 0}:${e.data?.loopVariant ?? ''}:${e.data?.loopCount ?? ''}`,
    )
    .join('|');
  return `${nSig}#${eSig}`;
}

function BuildWorkspace({ workflowId, onToast, onHeaderSlot }: BuildPageProps) {
  const { screenToFlowPosition, fitView } = useReactFlow<RaidFlowNode, RaidFlowEdge>();
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const addCounterRef = useRef(0);

  const initialFlow = useMemo(() => workflowDefToFlow(FALLBACK_TEMPLATE.definition), []);
  const [nodes, setNodes] = useState<RaidFlowNode[]>(initialFlow.nodes);
  const [edges, setEdges] = useState<RaidFlowEdge[]>(initialFlow.edges);
  const [guardrails, setGuardrails] = useState<Guardrails>(FALLBACK_TEMPLATE.guardrails ?? DEFAULT_GUARDRAILS);
  const [workflowName, setWorkflowName] = useState<string>(FALLBACK_TEMPLATE.name);
  const [latestVersion, setLatestVersion] = useState<number>(0);
  const [latestHash, setLatestHash] = useState<string | null>(null);
  const [serverSynced, setServerSynced] = useState<boolean>(false);
  const [dirty, setDirty] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [queuing, setQueuing] = useState<boolean>(false);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<string[]>([]);

  const [errors, setErrors] = useState<GraphError[]>([]);
  const [errorsOpen, setErrorsOpen] = useState<boolean>(false);
  const [rejectNotice, setRejectNotice] = useState<string | null>(null);
  const lastRejectReasonRef = useRef<string | null>(null);
  const rejectTimerRef = useRef<number | null>(null);

  const [undoStack, setUndoStack] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);
  const dragStartSnapRef = useRef<HistorySnapshot | null>(null);

  const [templates, setTemplates] = useState<WorkflowTemplate[]>([FALLBACK_TEMPLATE]);
  const [templateMenuOpen, setTemplateMenuOpen] = useState<boolean>(false);
  const [scheduleOpen, setScheduleOpen] = useState<boolean>(false);
  const templateMenuRef = useRef<HTMLDivElement | null>(null);

  // Live refs for stable callbacks & keyboard shortcuts
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const guardrailsRef = useRef(guardrails);
  const nameRef = useRef(workflowName);
  const dirtyRef = useRef(dirty);
  const serverSyncedRef = useRef(serverSynced);
  nodesRef.current = nodes;
  edgesRef.current = edges;
  guardrailsRef.current = guardrails;
  nameRef.current = workflowName;
  dirtyRef.current = dirty;
  serverSyncedRef.current = serverSynced;

  const showRejectNotice = useCallback((reason: string) => {
    setRejectNotice(reason);
    if (rejectTimerRef.current !== null) window.clearTimeout(rejectTimerRef.current);
    rejectTimerRef.current = window.setTimeout(() => {
      setRejectNotice(null);
      rejectTimerRef.current = null;
    }, 3400);
  }, []);

  useEffect(
    () => () => {
      if (rejectTimerRef.current !== null) window.clearTimeout(rejectTimerRef.current);
    },
    [],
  );

  // Push a discrete history snapshot (max 50)
  const pushHistory = useCallback((snap?: HistorySnapshot) => {
    const s = snap ?? { nodes: nodesRef.current, edges: edgesRef.current };
    setUndoStack((prev) => [...prev.slice(-(MAX_HISTORY - 1)), s]);
    setRedoStack([]);
  }, []);

  // Load workflow + template list when workflowId changes
  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    setSelectedNodeId(null);
    setSelectedEdgeIds([]);
    setUndoStack([]);
    setRedoStack([]);

    const hydrate = (def: WorkflowDef, gr: Guardrails, name: string, ver: number, hash: string | null, synced: boolean) => {
      const check = validateGraph(def, gr);
      const errs = check.ok ? [] : check.errors;
      const flow = workflowDefToFlow(def, { errors: errs });
      setNodes(flow.nodes);
      setEdges(flow.edges);
      setGuardrails(gr);
      setWorkflowName(name);
      setLatestVersion(ver);
      setLatestHash(hash);
      setServerSynced(synced);
      setErrors(errs);
      setDirty(false);
      window.requestAnimationFrame(() => {
        void fitView({ padding: 0.16, duration: 180 });
      });
    };

    Promise.allSettled([api.getWorkflow(workflowId, ac.signal), api.listTemplates(ac.signal)]).then(
      ([wfRes, tplRes]) => {
        if (ac.signal.aborted) return;

        if (tplRes.status === 'fulfilled' && tplRes.value.length > 0) {
          setTemplates(tplRes.value);
        } else {
          setTemplates([FALLBACK_TEMPLATE]);
        }

        if (wfRes.status === 'fulfilled') {
          const wf = wfRes.value;
          const latestInfo = wf.versions.find((v: { version: number }) => v.version === wf.latestVersion) ?? wf.versions[wf.versions.length - 1];
          hydrate(wf.draft, wf.guardrails, wf.name, wf.latestVersion, latestInfo?.contentHash ?? null, true);
        } else {
          const fallbackTpl =
            (tplRes.status === 'fulfilled'
              ? tplRes.value.find((t: { id: string }) => t.id === workflowId)
              : undefined) ?? FALLBACK_TEMPLATE;
          hydrate(fallbackTpl.definition, fallbackTpl.guardrails, fallbackTpl.name, 0, null, false);
        }
        setLoading(false);
      },
    );

    return () => ac.abort();
  }, [workflowId, fitView]);

  // Close template menu on outside click or Escape
  useEffect(() => {
    if (!templateMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (templateMenuRef.current && !templateMenuRef.current.contains(e.target as Node)) {
        setTemplateMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTemplateMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [templateMenuOpen]);

  // Debounced (200 ms) live validation via shared/graph.ts
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const def = flowToWorkflowDef(nodes, edges);
      const res = validateGraph(def, guardrails);
      const nextErrors = res.ok ? [] : res.errors;
      setErrors(nextErrors);
      if (nextErrors.length === 0) setErrorsOpen(false);

      const annotated = annotateFlow(nodes, edges, nextErrors);
      if (annotationSignature(nodes, edges) !== annotationSignature(annotated.nodes, annotated.edges)) {
        setNodes(annotated.nodes);
        setEdges(annotated.edges);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [nodes, edges, guardrails]);

  // Selection sync
  const onSelectionChange = useCallback((params: OnSelectionChangeParams) => {
    setSelectedNodeId(params.nodes.length === 1 ? (params.nodes[0]?.id ?? null) : null);
    setSelectedEdgeIds(params.edges.map((e) => e.id));
  }, []);

  const selectedNode = useMemo(
    () => (selectedNodeId ? nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [nodes, selectedNodeId],
  );

  // React Flow controlled handlers
  const onNodesChange = useCallback((changes: NodeChange<RaidFlowNode>[]) => {
    setNodes((nds) => applyNodeChanges(changes, nds));
    const mutated = changes.some((c) => c.type === 'remove' || (c.type === 'position' && c.dragging === false));
    if (mutated) setDirty(true);
  }, []);

  const onEdgesChange = useCallback((changes: EdgeChange<RaidFlowEdge>[]) => {
    setEdges((eds) => applyEdgeChanges(changes, eds));
    if (changes.some((c) => c.type === 'remove')) setDirty(true);
  }, []);

  const onNodeDragStart = useCallback(() => {
    dragStartSnapRef.current = { nodes: nodesRef.current, edges: edgesRef.current };
  }, []);

  const onNodeDragStop = useCallback(() => {
    const startSnap = dragStartSnapRef.current;
    dragStartSnapRef.current = null;
    if (!startSnap) return;
    const moved = startSnap.nodes.some((oldNode) => {
      const cur = nodesRef.current.find((n) => n.id === oldNode.id);
      return cur && (Math.round(cur.position.x) !== Math.round(oldNode.position.x) || Math.round(cur.position.y) !== Math.round(oldNode.position.y));
    });
    if (moved) {
      pushHistory(startSnap);
      setDirty(true);
    }
  }, [pushHistory]);

  const checkConnectionReason = useCallback((conn: Connection | RaidFlowEdge): string | null => {
    if (!conn.source || !conn.target) return 'Connection must link two blocks.';
    if (conn.source === conn.target) return 'Self-loops are not allowed.';
    const src = nodesRef.current.find((n) => n.id === conn.source);
    const tgt = nodesRef.current.find((n) => n.id === conn.target);
    if (!src || !tgt) return 'Missing source or target block.';
    if (tgt.data.config.kind === 'trigger') return 'Start node cannot accept incoming edges.';
    const handle = conn.sourceHandle ?? 'out';
    const validHandles = OUTPUT_HANDLES[src.data.config.kind];
    if (!validHandles.includes(handle)) {
      return `Unknown output handle "${handle}" for ${src.data.config.kind}.`;
    }
    const existing = edgesRef.current.find((e) => e.source === conn.source && (e.sourceHandle ?? 'out') === handle);
    if (existing) {
      return `Output "${handle}" on "${src.data.label}" is already connected.`;
    }
    return null;
  }, []);

  const isValidConnection = useCallback(
    (conn: Connection | RaidFlowEdge): boolean => {
      const reason = checkConnectionReason(conn);
      lastRejectReasonRef.current = reason;
      return reason === null;
    },
    [checkConnectionReason],
  );

  const onConnect = useCallback(
    (conn: Connection) => {
      const reason = checkConnectionReason(conn);
      if (reason) {
        showRejectNotice(reason);
        return;
      }
      pushHistory();
      const handle = conn.sourceHandle ?? 'out';
      const newEdge: RaidFlowEdge = {
        id: nextEdgeId(edgesRef.current),
        source: conn.source,
        sourceHandle: handle,
        target: conn.target,
        targetHandle: INPUT_HANDLE,
        type: 'smoothstep',
        data: { isBack: false, loopVariant: null, hasError: false },
      };
      setEdges((eds) => [...eds, newEdge]);
      setDirty(true);
      lastRejectReasonRef.current = null;
    },
    [checkConnectionReason, pushHistory, showRejectNotice],
  );

  const onConnectEnd: OnConnectEnd = useCallback(
    (_event, connectionState) => {
      if (!connectionState.isValid && connectionState.toNode && lastRejectReasonRef.current) {
        showRejectNotice(lastRejectReasonRef.current);
      }
      lastRejectReasonRef.current = null;
    },
    [showRejectNotice],
  );

  // Add node (via drop or palette click)
  const addNodeAt = useCallback(
    (kind: NodeKind, position: { x: number; y: number }) => {
      const spec = NODE_SPECS[kind];
      pushHistory();
      const id = nextNodeId(nodesRef.current, kind);
      const newNode: RaidFlowNode = {
        id,
        type: 'raid',
        position: { x: Math.round(position.x), y: Math.round(position.y) },
        selected: true,
        data: {
          label: spec.label,
          config: spec.defaultConfig(),
          errors: [],
        },
      };
      setNodes((nds) => [...nds.map((n) => ({ ...n, selected: false })), newNode]);
      setSelectedNodeId(id);
      setDirty(true);
    },
    [pushHistory],
  );

  const onDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }, []);

  const onDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      const kind = e.dataTransfer.getData('application/raidledger-kind') as NodeKind;
      if (!kind || !(kind in NODE_SPECS)) return;
      const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      addNodeAt(kind, pos);
    },
    [screenToFlowPosition, addNodeAt],
  );

  const handlePaletteAdd = useCallback(
    (kind: NodeKind) => {
      const rect = canvasWrapRef.current?.getBoundingClientRect();
      const offset = (addCounterRef.current % 5) * 26;
      addCounterRef.current += 1;
      const clientX = rect ? rect.left + rect.width / 2 + offset : 460 + offset;
      const clientY = rect ? rect.top + rect.height / 2 + offset : 280 + offset;
      const pos = screenToFlowPosition({ x: clientX, y: clientY });
      addNodeAt(kind, pos);
    },
    [screenToFlowPosition, addNodeAt],
  );

  // Inspector edits
  const handleUpdateNode = useCallback(
    (nodeId: string, patch: { label?: string; config?: NodeConfig }) => {
      pushHistory();
      setNodes((nds) =>
        nds.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                data: {
                  ...n.data,
                  label: patch.label !== undefined ? patch.label : n.data.label,
                  config: patch.config !== undefined ? patch.config : n.data.config,
                },
              }
            : n,
        ),
      );
      setDirty(true);
    },
    [pushHistory],
  );

  const handleDeleteNode = useCallback(
    (nodeId: string) => {
      pushHistory();
      setNodes((nds) => nds.filter((n) => n.id !== nodeId));
      setEdges((eds) => eds.filter((e) => e.source !== nodeId && e.target !== nodeId));
      setSelectedNodeId((cur) => (cur === nodeId ? null : cur));
      setDirty(true);
    },
    [pushHistory],
  );

  const handleDeleteSelection = useCallback(() => {
    const selNodes = new Set(nodesRef.current.filter((n) => n.selected).map((n) => n.id));
    if (selectedNodeId) selNodes.add(selectedNodeId);
    const selEdges = new Set([...edgesRef.current.filter((e) => e.selected).map((e) => e.id), ...selectedEdgeIds]);
    if (selNodes.size === 0 && selEdges.size === 0) return;

    pushHistory();
    setNodes((nds) => nds.filter((n) => !selNodes.has(n.id)));
    setEdges((eds) => eds.filter((e) => !selEdges.has(e.id) && !selNodes.has(e.source) && !selNodes.has(e.target)));
    setSelectedNodeId(null);
    setSelectedEdgeIds([]);
    setDirty(true);
  }, [pushHistory, selectedNodeId, selectedEdgeIds]);

  const handleClearSelection = useCallback(() => {
    setNodes((nds) => nds.map((n) => (n.selected ? { ...n, selected: false } : n)));
    setEdges((eds) => eds.map((e) => (e.selected ? { ...e, selected: false } : e)));
    setSelectedNodeId(null);
    setSelectedEdgeIds([]);
  }, []);

  const handleUpdateGuardrails = useCallback((next: Guardrails) => {
    setGuardrails(next);
    setDirty(true);
  }, []);

  // Undo / Redo
  const undo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1]!;
      setRedoStack((r) => [...r.slice(-(MAX_HISTORY - 1)), { nodes: nodesRef.current, edges: edgesRef.current }]);
      setNodes(last.nodes);
      setEdges(last.edges);
      setDirty(true);
      return prev.slice(0, -1);
    });
  }, []);

  const redo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1]!;
      setUndoStack((u) => [...u.slice(-(MAX_HISTORY - 1)), { nodes: nodesRef.current, edges: edgesRef.current }]);
      setNodes(last.nodes);
      setEdges(last.edges);
      setDirty(true);
      return prev.slice(0, -1);
    });
  }, []);

  // Focus a node from the bottom error list
  const focusError = useCallback(
    (err: GraphError) => {
      if (!err.nodeId) return;
      const targetId = err.nodeId;
      setNodes((nds) => nds.map((n) => ({ ...n, selected: n.id === targetId })));
      setSelectedNodeId(targetId);
      void fitView({ nodes: [{ id: targetId }], duration: 220, maxZoom: 1.15, padding: 0.35 });
    },
    [fitView],
  );

  // Save draft to API (creates workflow if missing on server)
  const saveWorkflow = useCallback(
    async (silent = false): Promise<string | null> => {
      setSaving(true);
      try {
        const draft = flowToWorkflowDef(nodesRef.current, edgesRef.current);
        const cleanName = nameRef.current.trim() || workflowId;
        let activeId = workflowId;

        try {
          const res = await api.updateWorkflow(activeId, {
            name: cleanName,
            draft,
            guardrails: guardrailsRef.current,
          });
          const latestInfo =
            res.workflow.versions.find((v: { version: number }) => v.version === res.workflow.latestVersion) ??
            res.workflow.versions[res.workflow.versions.length - 1];
          setLatestVersion(res.workflow.latestVersion);
          setLatestHash(latestInfo?.contentHash ?? null);
          setErrors(res.validation.errors);
          setServerSynced(true);
          setDirty(false);
          if (!silent) onToast('info', `Saved "${res.workflow.name}"`);
          return activeId;
        } catch (err) {
          if (err instanceof HttpApiError && err.status === 404) {
            const created = await api.createWorkflow({ name: cleanName });
            activeId = created.id;
            const res = await api.updateWorkflow(activeId, {
              name: cleanName,
              draft,
              guardrails: guardrailsRef.current,
            });
            setLatestVersion(res.workflow.latestVersion);
            setErrors(res.validation.errors);
            setServerSynced(true);
            setDirty(false);
            navigate(hrefFor({ name: 'build', workflowId: activeId }), { replace: true });
            if (!silent) onToast('info', `Created and saved "${res.workflow.name}"`);
            return activeId;
          }
          throw err;
        }
      } catch (err) {
        const msg =
          err instanceof HttpApiError
            ? `${err.code}: ${err.message}`
            : 'Could not reach API server on :4000 to save draft.';
        onToast('error', msg);
        return null;
      } finally {
        setSaving(false);
      }
    },
    [workflowId, onToast],
  );

  // Lock & Queue (publish-and-queue -> navigate to /runs/:runId)
  const handleLockAndQueue = useCallback(async () => {
    const def = flowToWorkflowDef(nodesRef.current, edgesRef.current);
    const check = validateGraph(def, guardrailsRef.current);
    if (!check.ok) {
      setErrors(check.errors);
      setErrorsOpen(true);
      onToast('error', `Fix ${check.errors.length} graph error${check.errors.length === 1 ? '' : 's'} before queueing.`);
      return;
    }

    setQueuing(true);
    try {
      let targetId = workflowId;
      if (dirtyRef.current || !serverSyncedRef.current) {
        const savedId = await saveWorkflow(true);
        if (!savedId) return;
        targetId = savedId;
      }

      const res = await api.publishAndQueue(targetId, { count: 1 });
      setLatestVersion(res.version);
      setLatestHash(res.contentHash);
      const runId = res.runIds[0];
      if (!runId) {
        onToast('error', 'Server published version but returned no run ID.');
        return;
      }
      onToast('info', `Locked v${res.version} (#${res.contentHash.slice(0, 8)}) and queued ${runId}`);
      navigate(hrefFor({ name: 'run', runId, lens: 'board', stepId: null }));
    } catch (err) {
      const msg =
        err instanceof HttpApiError
          ? `${err.code}: ${err.message}`
          : 'Could not reach API server on :4000 to Lock & Queue.';
      onToast('error', msg);
    } finally {
      setQueuing(false);
    }
  }, [workflowId, saveWorkflow, onToast]);

  // Create new workflow from template
  const handleCreateFromTemplate = useCallback(
    async (tpl: WorkflowTemplate) => {
      setTemplateMenuOpen(false);
      try {
        const created = await api.createWorkflow({ name: tpl.name, templateId: tpl.id });
        onToast('info', `Created workflow "${created.name}" from template`);
        navigate(hrefFor({ name: 'build', workflowId: created.id }));
      } catch {
        // Offline fallback: load directly onto canvas
        pushHistory();
        const flow = workflowDefToFlow(tpl.definition);
        setNodes(flow.nodes);
        setEdges(flow.edges);
        setGuardrails(tpl.guardrails);
        setWorkflowName(tpl.name);
        setSelectedNodeId(null);
        setDirty(true);
        onToast('info', `Loaded "${tpl.name}" locally (API offline)`);
        window.requestAnimationFrame(() => {
          void fitView({ padding: 0.16, duration: 180 });
        });
      }
    },
    [fitView, onToast, pushHistory],
  );

  // Global keyboard shortcuts (PRD §9.3)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveWorkflow();
        return;
      }
      if (mod && e.key.toLowerCase() === 'z') {
        if (isEditableTarget(e.target)) return;
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        if (isEditableTarget(e.target)) return;
        e.preventDefault();
        redo();
        return;
      }
      if (isEditableTarget(e.target)) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        handleDeleteSelection();
        return;
      }
      if (!mod && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        void fitView({ padding: 0.16, duration: 200 });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saveWorkflow, undo, redo, handleDeleteSelection, fitView]);

  const isValid = errors.length === 0;

  // Populate top App header slot with version chip, Schedule, Save, and Lock & Queue
  useEffect(() => {
    onHeaderSlot(
      <>
        <span
          className={`version-chip mono${latestVersion > 0 ? ' is-locked' : ''}`}
          title={latestHash ? `Published hash ${latestHash}` : 'Not yet published'}
        >
          {latestVersion > 0
            ? `v${latestVersion}${latestHash ? ` · #${latestHash.slice(0, 8)}` : ''}`
            : 'Draft · unpublished'}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setScheduleOpen(true)}
          title="Configure cron schedules"
        >
          <CalendarClock size={14} aria-hidden />
          Schedule
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void saveWorkflow()}
          disabled={saving || loading}
          title="Save draft (Ctrl+S)"
        >
          <Save size={14} aria-hidden />
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => void handleLockAndQueue()}
          disabled={!isValid || queuing || loading}
          title={isValid ? 'Publish immutable version and queue a run' : 'Fix validation errors first'}
        >
          <Lock size={13} aria-hidden />
          {queuing ? 'Queueing…' : 'Lock & Queue'}
        </button>
      </>,
    );
    return () => onHeaderSlot(null);
  }, [
    onHeaderSlot,
    latestVersion,
    latestHash,
    saving,
    queuing,
    loading,
    isValid,
    saveWorkflow,
    handleLockAndQueue,
  ]);

  return (
    <div className="build-shell">
      <div className="build-toolbar">
        <div className="build-toolbar-left">
          <input
            type="text"
            name="workflowName"
            autoComplete="off"
            className="workflow-name-input"
            aria-label="Workflow name"
            maxLength={80}
            value={workflowName}
            onChange={(e) => {
              setWorkflowName(e.target.value);
              setDirty(true);
            }}
          />
          <span className={`save-state${dirty ? ' is-dirty' : ''}`} aria-live="polite">
            {loading ? 'Loading…' : dirty ? 'Unsaved changes' : serverSynced ? 'Saved' : 'Local draft'}
          </span>
        </div>

        <div className="build-toolbar-right">
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={undo}
            disabled={undoStack.length === 0}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
          >
            <Undo2 size={14} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={redo}
            disabled={redoStack.length === 0}
            title="Redo (Shift+Ctrl+Z)"
            aria-label="Redo"
          >
            <Redo2 size={14} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => void fitView({ padding: 0.16, duration: 200 })}
            title="Fit view (F)"
          >
            <Maximize2 size={13} aria-hidden />
            Fit
          </button>

          <div className="template-menu-wrap" ref={templateMenuRef}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setTemplateMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={templateMenuOpen}
            >
              <FilePlus2 size={14} aria-hidden />
              New from template
              <ChevronDown size={13} aria-hidden />
            </button>
            {templateMenuOpen && (
              <div className="template-popover" role="menu">
                {templates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    role="menuitem"
                    className="template-option"
                    onClick={() => void handleCreateFromTemplate(tpl)}
                  >
                    <span className="template-option-name">{tpl.name}</span>
                    <span className="template-option-desc">{tpl.description}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="build-body">
        <Palette onAddNode={handlePaletteAdd} />

        <div className="build-canvas-col">
          <div className="build-canvas-wrap" ref={canvasWrapRef} onDrop={onDrop} onDragOver={onDragOver}>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              defaultEdgeOptions={defaultEdgeOptions}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onNodeDragStart={onNodeDragStart}
              onNodeDragStop={onNodeDragStop}
              onConnect={onConnect}
              onConnectEnd={onConnectEnd}
              isValidConnection={isValidConnection}
              onSelectionChange={onSelectionChange}
              deleteKeyCode={null}
              minZoom={0.25}
              maxZoom={1.75}
              fitView
              fitViewOptions={BUILD_FIT_VIEW_OPTIONS}
              proOptions={PRO_OPTIONS}
            >
              <Background variant={BackgroundVariant.Dots} gap={24} size={1.25} color="#2f3646" />
              <Controls showInteractive={false} />
              <MiniMap
                pannable
                zoomable
                bgColor="#11141a"
                maskColor="rgba(15, 17, 21, 0.72)"
                nodeColor={minimapNodeColor}
              />
            </ReactFlow>

            {rejectNotice && (
              <div className="canvas-reject-notice" role="status" aria-live="polite">
                <AlertCircle size={14} aria-hidden />
                <span>{rejectNotice}</span>
              </div>
            )}
          </div>

          <div className={`validation-bar${isValid ? ' is-ok' : ' is-err'}`}>
            <button
              type="button"
              className="validation-bar-toggle"
              onClick={() => !isValid && setErrorsOpen((v) => !v)}
              disabled={isValid}
              aria-expanded={errorsOpen}
            >
              <span className="validation-summary">
                {isValid ? (
                  <>
                    <CheckCircle2 size={14} aria-hidden />
                    <span>Graph valid · ready to Lock &amp; Queue</span>
                  </>
                ) : (
                  <>
                    <AlertCircle size={14} aria-hidden />
                    <span>
                      {errors.length} validation {errors.length === 1 ? 'error' : 'errors'}
                    </span>
                  </>
                )}
              </span>
              <span className="validation-meta mono">
                {nodes.length} blocks · {edges.length} edges
                {!isValid && (errorsOpen ? <ChevronDown size={14} aria-hidden /> : <ChevronUp size={14} aria-hidden />)}
              </span>
            </button>

            {!isValid && errorsOpen && (
              <ul className="validation-list">
                {errors.map((err, idx) => (
                  <li key={`${err.code}-${err.nodeId ?? ''}-${err.edgeId ?? ''}-${idx}`}>
                    <button
                      type="button"
                      className="validation-item"
                      onClick={() => focusError(err)}
                      disabled={!err.nodeId}
                    >
                      <span className="validation-code mono">{err.code}</span>
                      <span className="validation-msg">{err.message}</span>
                      {err.nodeId && <span className="validation-jump mono">→ {err.nodeId}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <Inspector
          selectedNode={selectedNode}
          guardrails={guardrails}
          onUpdateNode={handleUpdateNode}
          onDeleteNode={handleDeleteNode}
          onClearSelection={handleClearSelection}
          onUpdateGuardrails={handleUpdateGuardrails}
        />
      </div>

      {scheduleOpen && (
        <ScheduleModal workflowId={workflowId} onClose={() => setScheduleOpen(false)} onToast={onToast} />
      )}
    </div>
  );
}

/* ================================================================== Schedule Modal */

const CRON_PRESETS: readonly { label: string; expr: string }[] = [
  { label: 'Every 15 min', expr: '*/15 * * * *' },
  { label: 'Hourly', expr: '0 * * * *' },
  { label: 'Every 4 hours', expr: '0 */4 * * *' },
  { label: 'Daily 02:00', expr: '0 2 * * *' },
];

function fmtTime(ms: number | null): string {
  if (!ms) return 'Never';
  return new Date(ms).toLocaleString();
}

function ScheduleModal({
  workflowId,
  onClose,
  onToast,
}: {
  workflowId: string;
  onClose: () => void;
  onToast: (tone: 'info' | 'error', text: string) => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [cronExpr, setCronExpr] = useState('0 */4 * * *');
  const [preview, setPreview] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const getFocusable = () => Array.from(dialog.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.hidden && element.getAttribute('aria-hidden') !== 'true');
    const firstFocusable = getFocusable()[0];
    (firstFocusable ?? dialog).focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusable = getFocusable();
      if (focusable.length === 0) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    api
      .listSchedules(workflowId, ac.signal)
      .then((rows) => {
        if (!ac.signal.aborted) {
          setSchedules(rows);
          setError(null);
        }
      })
      .catch(() => {
        if (!ac.signal.aborted) setError('Could not load schedules (API offline).');
      })
      .finally(() => {
        if (!ac.signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [workflowId]);

  const handleCreate = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.createSchedule({ workflowId, cronExpr: cronExpr.trim() });
      setSchedules((prev) => [res.schedule, ...prev]);
      setPreview(res.preview);
      onToast('info', `Schedule created (${res.schedule.cronExpr})`);
    } catch (err) {
      setError(err instanceof HttpApiError ? `${err.code}: ${err.message}` : 'Failed to create schedule.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (s: Schedule) => {
    try {
      const updated = await api.updateSchedule(s.id, { enabled: !s.enabled });
      setSchedules((prev) => prev.map((x) => (x.id === s.id ? updated : x)));
    } catch (err) {
      setError(err instanceof HttpApiError ? err.message : 'Failed to update schedule.');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteSchedule(id);
      setSchedules((prev) => prev.filter((x) => x.id !== id));
    } catch (err) {
      setError(err instanceof HttpApiError ? err.message : 'Failed to delete schedule.');
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-modal-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2 id="schedule-modal-title">Cron Schedules</h2>
            <p className="muted">Runs against the latest locked version of {workflowId}.</p>
          </div>
          <button type="button" className="btn btn-sm btn-quiet" onClick={onClose} aria-label="Close">
            <X size={15} aria-hidden />
          </button>
        </div>

        <div className="modal-body">
          <form
            className="cron-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!submitting && cronExpr.trim().length > 0) void handleCreate();
            }}
          >
            <label className="field">
              <span>Cron expression (5-field)</span>
              <div className="cron-input-row">
                <input
                  type="text"
                  name="cronExpr"
                  autoComplete="off"
                  spellCheck={false}
                  className="mono"
                  value={cronExpr}
                  onChange={(e) => setCronExpr(e.target.value)}
                  placeholder="0 */4 * * *"
                />
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={submitting || cronExpr.trim().length === 0}
                >
                  {submitting ? 'Adding…' : 'Create'}
                </button>
              </div>
            </label>

            <div className="cron-presets">
              {CRON_PRESETS.map((p) => (
                <button
                  key={p.expr}
                  type="button"
                  className="btn btn-sm btn-quiet"
                  onClick={() => setCronExpr(p.expr)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </form>

          {error && (
            <div className="inspector-errors" role="alert">
              {error}
            </div>
          )}

          {preview.length > 0 && (
            <div className="cron-preview">
              <span className="inspector-section-title">Next 3 fire times</span>
              <ol className="mono">
                {preview.slice(0, 3).map((ts) => (
                  <li key={ts}>{fmtTime(ts)}</li>
                ))}
              </ol>
            </div>
          )}

          <div className="schedule-list-section">
            <span className="inspector-section-title">Active schedules ({schedules.length})</span>
            {loading ? (
              <p className="muted">Loading schedules…</p>
            ) : schedules.length === 0 ? (
              <p className="muted">No schedules configured for this workflow yet.</p>
            ) : (
              <ul className="schedule-list">
                {schedules.map((s) => (
                  <li key={s.id} className="schedule-row">
                    <div className="schedule-row-info">
                      <span className="mono schedule-expr">{s.cronExpr}</span>
                      <span className="muted">
                        Next: <span className="mono">{fmtTime(s.nextRunAt)}</span> · Last:{' '}
                        <span className="mono">{fmtTime(s.lastFiredAt)}</span>
                      </span>
                    </div>
                    <div className="schedule-row-actions">
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={s.enabled}
                          onChange={() => void handleToggle(s)}
                        />
                        <span>{s.enabled ? 'Enabled' : 'Paused'}</span>
                      </label>
                      <button
                        type="button"
                        className="btn btn-sm btn-quiet"
                        onClick={() => void handleDelete(s.id)}
                        aria-label={`Delete schedule ${s.cronExpr}`}
                      >
                        <Trash2 size={13} aria-hidden />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
