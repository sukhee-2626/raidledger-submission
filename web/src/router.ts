/**
 * Hand-rolled History-API router for RaidLedger Studio (PRD §9.2).
 * Routes:
 *   /                         -> /build/dead-base-farmer
 *   /build/:workflowId        -> Build page
 *   /runs                     -> Runs table
 *   /runs/:runId?lens=&step=  -> Run page
 *   /lab                      -> Fault & Red-Team Lab
 *   /alerts                   -> Discord Outbox & Inspector
 */
import { useEffect, useState } from 'react';

export const DEFAULT_WORKFLOW_ID = 'dead-base-farmer';

export type RunLens = 'board' | 'raids' | 'replay' | 'raw';

export type Route =
  | { name: 'root' }
  | { name: 'build'; workflowId: string }
  | { name: 'runs' }
  | { name: 'run'; runId: string; lens: RunLens; stepId: string | null }
  | { name: 'lab' }
  | { name: 'alerts' };

const VALID_LENSES: ReadonlySet<string> = new Set(['board', 'raids', 'replay', 'raw']);

/** Decode exactly one URL path segment, rejecting malformed escapes and encoded separators. */
function decodeRouteSegment(segment: string): string | null {
  try {
    const value = decodeURIComponent(segment);
    return /[\\/\u0000-\u001f\u007f]/.test(value) ? null : value;
  } catch {
    return null;
  }
}

export function parse(pathname: string, search = ''): Route {
  const p = pathname.replace(/\/+$/, '');
  if (p === '' || p === '/') return { name: 'root' };
  if (p === '/build') return { name: 'build', workflowId: DEFAULT_WORKFLOW_ID };

  const buildMatch = p.match(/^\/build\/([^/]+)$/);
  if (buildMatch) {
    const workflowId = decodeRouteSegment(buildMatch[1]!);
    if (workflowId !== null) return { name: 'build', workflowId };
    return { name: 'root' };
  }

  if (p === '/runs') return { name: 'runs' };

  const runMatch = p.match(/^\/runs\/([^/]+)$/);
  if (runMatch) {
    const runId = decodeRouteSegment(runMatch[1]!);
    if (runId === null) return { name: 'root' };
    const qs = new URLSearchParams(search);
    const rawLens = qs.get('lens') ?? 'board';
    const lens: RunLens = VALID_LENSES.has(rawLens) ? (rawLens as RunLens) : 'board';
    const stepId = qs.get('step');
    return {
      name: 'run',
      runId,
      lens,
      stepId: stepId && stepId.length > 0 ? stepId : null,
    };
  }

  if (p === '/lab') return { name: 'lab' };
  if (p === '/alerts') return { name: 'alerts' };
  return { name: 'root' };
}

export function hrefFor(r: Route): string {
  switch (r.name) {
    case 'root':
      return `/build/${encodeURIComponent(DEFAULT_WORKFLOW_ID)}`;
    case 'build':
      return `/build/${encodeURIComponent(r.workflowId)}`;
    case 'runs':
      return '/runs';
    case 'run': {
      const qs = new URLSearchParams();
      if (r.lens && r.lens !== 'board') qs.set('lens', r.lens);
      if (r.stepId) qs.set('step', r.stepId);
      const suffix = qs.toString();
      return `/runs/${encodeURIComponent(r.runId)}${suffix ? `?${suffix}` : ''}`;
    }
    case 'lab':
      return '/lab';
    case 'alerts':
      return '/alerts';
  }
}

const EVT = 'raidledger:navigate';

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  const current = window.location.pathname + window.location.search;
  if (to === current) return;
  if (opts.replace) window.history.replaceState(null, '', to);
  else window.history.pushState(null, '', to);
  window.dispatchEvent(new Event(EVT));
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(window.location.pathname, window.location.search));
  useEffect(() => {
    const on = () => setRoute(parse(window.location.pathname, window.location.search));
    window.addEventListener('popstate', on);
    window.addEventListener(EVT, on);
    return () => {
      window.removeEventListener('popstate', on);
      window.removeEventListener(EVT, on);
    };
  }, []);
  return route;
}

export function onLinkClick(e: React.MouseEvent<HTMLAnchorElement>, to: string): void {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  navigate(to);
}
