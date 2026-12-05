import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { Bell, FlaskConical, ListOrdered, Workflow as WorkflowIcon } from 'lucide-react';
import { StepLedgerMark } from './components/icons/StepLedgerIcons';
import { StatusBar } from './components/StatusBar';
import { DEFAULT_WORKFLOW_ID, hrefFor, navigate, onLinkClick, useRoute, type Route } from './router';
import { useSystemStream } from './sse';

// Route-level code splitting: the React Flow studio is only parsed when a route needs it, so the initial
// shell stays small on the Runs/Alerts pages. Named page exports are adapted to React.lazy's default shape.
const AlertsPage = lazy(() => import('./pages/AlertsPage').then((m) => ({ default: m.AlertsPage })));
const BuildPage = lazy(() => import('./pages/BuildPage').then((m) => ({ default: m.BuildPage })));
const LabPage = lazy(() => import('./pages/LabPage').then((m) => ({ default: m.LabPage })));
const RunPage = lazy(() => import('./pages/RunPage').then((m) => ({ default: m.RunPage })));
const RunsPage = lazy(() => import('./pages/RunsPage').then((m) => ({ default: m.RunsPage })));

interface Toast {
  id: number;
  tone: 'info' | 'error';
  text: string;
}

export default function App() {
  const route = useRoute();
  const { system, apiDown, activeRun } = useSystemStream();
  const [headerActions, setHeaderActions] = useState<ReactNode>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toast = useCallback((tone: Toast['tone'], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, tone, text }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 6000 : 3500);
  }, []);

  // PRD §9.2: "/" -> "/build/dead-base-farmer"
  useEffect(() => {
    if (route.name === 'root') {
      navigate(hrefFor({ name: 'build', workflowId: DEFAULT_WORKFLOW_ID }), { replace: true });
    }
  }, [route.name]);

  useEffect(() => {
    if (route.name !== 'build' && route.name !== 'run') setHeaderActions(null);
  }, [route.name]);

  const activeWorkflowId = route.name === 'build' ? route.workflowId : DEFAULT_WORKFLOW_ID;

  const sectionLabel =
    route.name === 'build'
      ? 'Build'
      : route.name === 'runs' || route.name === 'run'
        ? 'Runs'
        : route.name === 'lab'
          ? 'Lab'
          : route.name === 'alerts'
            ? 'Alerts'
            : 'Build';

  return (
    <div className={`shell${apiDown ? ' is-api-down' : ''}`}>
      <StatusBar system={system} apiDown={apiDown} activeRun={activeRun} />

      <a className="skip-link" href="#main-content">Skip to main content</a>
      <nav className="rail" aria-label="Primary navigation">
        <a
          className="rail-brand"
          href={hrefFor({ name: 'build', workflowId: DEFAULT_WORKFLOW_ID })}
          onClick={(e) => onLinkClick(e, hrefFor({ name: 'build', workflowId: DEFAULT_WORKFLOW_ID }))}
        >
          <StepLedgerMark size={24} />
          <div className="rail-brand-text">
            <span className="rail-title">RaidLedger</span>
            <span className="rail-sub-tag mono">WAR ROOM</span>
          </div>
        </a>

        <ul className="rail-nav">
          <RailLink
            route={{ name: 'build', workflowId: activeWorkflowId }}
            current={route}
            icon={<WorkflowIcon size={16} aria-hidden />}
            label="Build"
          />
          <RailLink
            route={{ name: 'runs' }}
            current={route}
            icon={<ListOrdered size={16} aria-hidden />}
            label="Runs"
          />
          {route.name === 'run' && (
            <li>
              <span className="rail-link is-current rail-sub mono" aria-current="page">
                {route.runId}
              </span>
            </li>
          )}
          <RailLink
            route={{ name: 'lab' }}
            current={route}
            icon={<FlaskConical size={16} aria-hidden />}
            label="Lab"
          />
          <RailLink
            route={{ name: 'alerts' }}
            current={route}
            icon={<Bell size={16} aria-hidden />}
            label="Alerts"
          />
        </ul>
      </nav>

      <header className="header">
        <nav className="crumbs" aria-label="Breadcrumb">
          <span className="muted">RaidLedger</span>
          <span className="crumb-sep" aria-hidden>/</span>
          {route.name === 'run' ? (
            <>
              <a href={hrefFor({ name: 'runs' })} onClick={(e) => onLinkClick(e, hrefFor({ name: 'runs' }))}>
                Runs
              </a>
              <span className="crumb-sep" aria-hidden>/</span>
              <span className="mono" aria-current="page">
                {route.runId}
              </span>
            </>
          ) : route.name === 'build' ? (
            <>
              <span>Build</span>
              <span className="crumb-sep" aria-hidden>/</span>
              <span className="mono" aria-current="page">
                {route.workflowId}
              </span>
            </>
          ) : (
            <span aria-current="page">{sectionLabel}</span>
          )}
        </nav>
        <div className="header-actions">{headerActions}</div>
      </header>

      <main className="main" id="main-content" tabIndex={-1}>
        <Suspense
          fallback={
            <div className="main-scroll">
              <p className="empty-state" role="status">Loading studio…</p>
            </div>
          }
        >
          {route.name === 'build' ? (
            <BuildPage workflowId={route.workflowId} onToast={toast} onHeaderSlot={setHeaderActions} />
          ) : route.name === 'runs' ? (
            <div className="main-scroll"><RunsPage onToast={toast} /></div>
          ) : route.name === 'run' ? (
            <div className="main-scroll">
              <RunPage
                runId={route.runId}
                lens={route.lens}
                stepId={route.stepId}
                onToast={toast}
                onHeaderSlot={setHeaderActions}
                system={system}
              />
            </div>
          ) : route.name === 'lab' ? (
            <div className="main-scroll"><LabPage onToast={toast} system={system} activeRun={activeRun} /></div>
          ) : route.name === 'alerts' ? (
            <div className="main-scroll"><AlertsPage onToast={toast} /></div>
          ) : null}
        </Suspense>
      </main>

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`} role={t.tone === 'error' ? 'alert' : 'status'}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}

function RailLink({
  route,
  current,
  icon,
  label,
}: {
  route: Route;
  current: Route;
  icon: ReactNode;
  label: string;
}) {
  const href = hrefFor(route);
  const active = current.name === route.name || (route.name === 'runs' && current.name === 'run');
  return (
    <li>
      <a
        className={`rail-link${active ? ' is-current' : ''}`}
        href={href}
        aria-current={current.name === route.name ? 'page' : undefined}
        onClick={(e) => onLinkClick(e, href)}
      >
        {icon}
        <span>{label}</span>
      </a>
    </li>
  );
}
