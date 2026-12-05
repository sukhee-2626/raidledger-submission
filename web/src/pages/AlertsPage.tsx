/**
 * Discord Alerts & Outbox page (/alerts) — B-11 / PRD §9.8.
 * Webhook configuration (GET/PUT /api/settings/alerts, test alert, requeue local-only)
 * + live delivery feed rendered as authentic Discord-style embed preview cards.
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ArrowUpRight,
  Bell,
  CheckCircle2,
  Clock,
  RefreshCw,
  RotateCw,
  Send,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  api,
  HttpApiError,
  type AlertKind,
  type AlertSettingsResponse,
  type DeliveryStatus,
  type WebhookDelivery,
} from '../api';
import { hrefFor, onLinkClick } from '../router';
import { subscribeStream } from '../sse';

export interface AlertsPageProps {
  onToast?: (tone: 'info' | 'error', text: string) => void;
}

interface ParsedEmbed {
  title: string;
  description: string;
  colorHex: string;
  fields: { name: string; value: string; inline?: boolean }[];
  footer: string;
  timestamp: string;
}

function defaultColorForKind(kind: AlertKind): string {
  switch (kind) {
    case 'RAID_COMPLETED':
    case 'RUN_COMPLETED':
    case 'RECOVERY_COMPLETED':
      return '#57F287'; // Discord green (5763719)
    case 'RUN_FAILED':
    case 'RUN_NEEDS_ATTENTION':
    case 'GUARDRAIL_TRIGGERED':
      return '#ED4245'; // Discord red (15548997)
    case 'CUSTOM':
    case 'TEST':
      return '#5865F2'; // Discord blurple (5793266)
    default:
      return '#57F287';
  }
}

function intToHex(color: number): string {
  return `#${Math.max(0, Math.min(0xffffff, Math.floor(color))).toString(16).padStart(6, '0')}`;
}

function parseEmbed(delivery: WebhookDelivery): ParsedEmbed {
  const raw = delivery.payload as Record<string, unknown> | null;
  const fallbackFooter = `event #${delivery.eventId} · run ${delivery.runId ?? '—'}`;
  const fallbackTs = new Date(delivery.createdAt).toLocaleString();

  // Case 1: Already formatted DiscordBody ({ embeds: [...] })
  if (raw && Array.isArray(raw.embeds) && raw.embeds.length > 0) {
    const emb = raw.embeds[0] as Record<string, unknown>;
    const fields = Array.isArray(emb.fields)
      ? emb.fields.map((f) => {
          const obj = f as Record<string, unknown>;
          return {
            name: String(obj.name ?? ''),
            value: String(obj.value ?? ''),
            inline: Boolean(obj.inline),
          };
        })
      : [];
    const footerObj = emb.footer as { text?: unknown } | undefined;
    return {
      title: String(emb.title ?? delivery.kind),
      description: String(emb.description ?? ''),
      colorHex: typeof emb.color === 'number' ? intToHex(emb.color) : defaultColorForKind(delivery.kind),
      fields,
      footer: footerObj?.text ? String(footerObj.text) : fallbackFooter,
      timestamp: typeof emb.timestamp === 'string' ? new Date(emb.timestamp).toLocaleString() : fallbackTs,
    };
  }

  // Case 2: Raw AlertInput stored in outbox ({ title, description, fields, at })
  if (raw && typeof raw.title === 'string') {
    const fields = Array.isArray(raw.fields)
      ? raw.fields.map((f) => {
          const obj = f as Record<string, unknown>;
          return {
            name: String(obj.name ?? ''),
            value: String(obj.value ?? ''),
            inline: obj.inline !== false,
          };
        })
      : [];
    return {
      title: raw.title,
      description: typeof raw.description === 'string' ? raw.description : '',
      colorHex: defaultColorForKind(delivery.kind),
      fields,
      footer: fallbackFooter,
      timestamp: typeof raw.at === 'number' ? new Date(raw.at).toLocaleString() : fallbackTs,
    };
  }

  return {
    title: delivery.kind.replace(/_/g, ' '),
    description: typeof delivery.payload === 'string' ? delivery.payload : JSON.stringify(delivery.payload),
    colorHex: defaultColorForKind(delivery.kind),
    fields: [],
    footer: fallbackFooter,
    timestamp: fallbackTs,
  };
}

function DeliveryStatusBadge({ status, httpStatus }: { status: DeliveryStatus; httpStatus: number | null }) {
  switch (status) {
    case 'DELIVERED':
      return (
        <span className="delivery-badge is-delivered mono">
          <CheckCircle2 size={12} aria-hidden />
          Delivered{httpStatus ? ` (${httpStatus})` : ''}
        </span>
      );
    case 'LOCAL_ONLY':
      return (
        <span className="delivery-badge is-local mono">
          <Bell size={12} aria-hidden />
          Local Only
        </span>
      );
    case 'PENDING':
      return (
        <span className="delivery-badge is-pending mono">
          <Clock size={12} aria-hidden />
          Pending
        </span>
      );
    case 'RETRYING':
      return (
        <span className="delivery-badge is-retrying mono">
          <RotateCw size={12} aria-hidden />
          Retrying{httpStatus ? ` (${httpStatus})` : ''}
        </span>
      );
    case 'FAILED_PERMANENT':
      return (
        <span className="delivery-badge is-failed mono">
          <XCircle size={12} aria-hidden />
          Failed{httpStatus ? ` (${httpStatus})` : ''}
        </span>
      );
  }
}

export function AlertsPage({ onToast }: AlertsPageProps) {
  const [settings, setSettings] = useState<AlertSettingsResponse | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [alerts, setAlerts] = useState<WebhookDelivery[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const loadAll = useCallback(async (signal?: AbortSignal) => {
    const [setRes, listRes] = await Promise.allSettled([
      api.getAlertSettings(signal),
      api.listAlerts(signal),
    ]);
    if (signal?.aborted) return;
    if (setRes.status === 'fulfilled') setSettings(setRes.value);
    if (listRes.status === 'fulfilled') {
      setAlerts(listRes.value);
      setError(null);
    } else {
      setError('Could not load alert deliveries (API offline).');
    }
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    void loadAll(ac.signal);

    const unsub = subscribeStream('all', {
      fallbackMs: 3000,
      onEvent: (ev) => {
        if (ev.type.startsWith('WEBHOOK_') || ev.type === 'RAID_COMPLETED' || ev.type === 'RUN_COMPLETED') {
          void loadAll();
        }
      },
    });
    const timer = window.setInterval(() => void loadAll(), 5000);
    return () => {
      ac.abort();
      unsub();
      window.clearInterval(timer);
    };
  }, [loadAll]);

  const handleSaveWebhook = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    setBusy('save');
    try {
      const updated = await api.updateAlertSettings({ webhookUrl: trimmed });
      setSettings(updated);
      setUrlInput('');
      onToast?.('info', 'Discord webhook URL saved');
    } catch (err) {
      onToast?.('error', err instanceof HttpApiError ? `${err.code}: ${err.message}` : 'Invalid Discord webhook URL');
    } finally {
      setBusy(null);
    }
  };

  const handleClearWebhook = async () => {
    setBusy('clear');
    try {
      const updated = await api.updateAlertSettings({ webhookUrl: null });
      setSettings(updated);
      onToast?.('info', 'Webhook URL cleared (alerts stay in local outbox)');
    } catch (err) {
      onToast?.('error', err instanceof HttpApiError ? err.message : 'Failed to clear webhook');
    } finally {
      setBusy(null);
    }
  };

  const handleTestAlert = async () => {
    setBusy('test');
    try {
      await api.sendTestAlert();
      onToast?.('info', 'Test alert queued into Discord outbox');
      window.setTimeout(() => void loadAll(), 350);
    } catch (err) {
      onToast?.('error', err instanceof HttpApiError ? err.message : 'Failed to enqueue test alert');
    } finally {
      setBusy(null);
    }
  };

  const handleRequeueLocal = async () => {
    setBusy('requeue');
    try {
      const res = await api.requeueLocalAlerts();
      onToast?.('info', `Requeued ${res.requeued ?? 0} local-only alerts for delivery`);
      await loadAll();
    } catch (err) {
      onToast?.('error', err instanceof HttpApiError ? err.message : 'Failed to requeue local alerts');
    } finally {
      setBusy(null);
    }
  };

  const localOnlyCount = alerts?.filter((a) => a.status === 'LOCAL_ONLY').length ?? 0;

  return (
    <div className="page page-wide">
      <div className="page-head-row">
        <div className="page-head">
          <h1>Discord Alerts &amp; Outbox</h1>
          <p>Transactional webhook delivery queue with deduplication, retry backoff, and live Discord embed previews.</p>
        </div>
        <div className="page-head-actions">
          <button type="button" className="btn btn-sm" onClick={() => void loadAll()}>
            <RefreshCw size={13} aria-hidden />
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy !== null}
            onClick={() => void handleTestAlert()}
          >
            <Send size={13} aria-hidden />
            {busy === 'test' ? 'Sending…' : 'Send Test Alert'}
          </button>
        </div>
      </div>

      {/* Webhook Configuration Card */}
      <section className="stage-card webhook-config-card">
        <div className="stage-card-head">
          <div className="timeline-head-left">
            <h2>Discord Webhook Endpoint</h2>
            <span className={`delivery-badge mono ${settings?.configured ? 'is-delivered' : 'is-local'}`}>
              {settings?.configured ? 'Configured' : 'Local Preview Mode'}
            </span>
          </div>
          {settings?.maskedUrl && <span className="mono muted">{settings.maskedUrl}</span>}
        </div>

        <form className="webhook-form" onSubmit={(e) => void handleSaveWebhook(e)}>
          <input
            type="url"
            name="webhookUrl"
            autoComplete="off"
            spellCheck={false}
            className="mono webhook-input"
            aria-label="Discord webhook URL"
            placeholder="https://discord.com/api/webhooks/…"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null || urlInput.trim().length === 0}>
            {busy === 'save' ? 'Saving…' : 'Save Webhook'}
          </button>
          {settings?.configured && (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={busy !== null}
              onClick={() => void handleClearWebhook()}
            >
              <Trash2 size={13} aria-hidden />
              Clear
            </button>
          )}
          {localOnlyCount > 0 && settings?.configured && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy !== null}
              onClick={() => void handleRequeueLocal()}
            >
              Requeue {localOnlyCount} Local-Only
            </button>
          )}
        </form>
        <p className="webhook-hint muted">
          No webhook URL required for demos — every raid completion, crash recovery, and guardrail alert is captured locally below as an exact Discord embed preview.
        </p>
      </section>

      {/* Discord-Style Embed Preview Grid */}
      {error && <p className="empty-state">{error}</p>}
      {!error && alerts === null && <p className="empty-state">Loading alert deliveries…</p>}
      {alerts !== null && alerts.length === 0 && (
        <div className="empty-card">
          <p>No alerts delivered yet. Press Send Test Alert above or complete a raid run to see Discord embeds.</p>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleTestAlert()}>
            Send Test Alert
          </button>
        </div>
      )}

      {alerts !== null && alerts.length > 0 && (
        <div className="discord-feed">
          {alerts.map((delivery) => {
            const embed = parseEmbed(delivery);
            const runHref = delivery.runId
              ? hrefFor({ name: 'run', runId: delivery.runId, lens: 'board', stepId: null })
              : null;
            return (
              <article key={delivery.id} className="discord-card">
                <div className="discord-card-top">
                  <div className="discord-bot-meta">
                    <span className="discord-avatar mono" aria-hidden>
                      RL
                    </span>
                    <span className="discord-bot-name">RaidLedger</span>
                    <span className="discord-app-tag mono">APP</span>
                    <span className="mono muted">{embed.timestamp}</span>
                  </div>

                  <div className="discord-delivery-meta">
                    <DeliveryStatusBadge status={delivery.status} httpStatus={delivery.httpStatus} />
                    <span className="mono muted">att {delivery.attempts}</span>
                    {runHref && delivery.runId && (
                      <a className="btn btn-sm btn-quiet mono" href={runHref} onClick={(e) => onLinkClick(e, runHref)}>
                        {delivery.runId}
                        <ArrowUpRight size={12} aria-hidden />
                      </a>
                    )}
                  </div>
                </div>

                {/* Discord Embed Frame */}
                <div className="discord-embed">
                  <div className="discord-embed-stripe" style={{ backgroundColor: embed.colorHex }} aria-hidden />
                  <div className="discord-embed-body">
                    <div
                      className="discord-embed-kind mono"
                      style={{ color: embed.colorHex.toLowerCase() === '#5865f2' ? '#8ea1e1' : embed.colorHex }}
                    >
                      {delivery.kind}
                    </div>
                    <h3 className="discord-embed-title">{embed.title}</h3>
                    {embed.description && <p className="discord-embed-desc">{embed.description}</p>}

                    {embed.fields.length > 0 && (
                      <div className="discord-embed-fields">
                        {embed.fields.map((f, idx) => (
                          <div key={`${f.name}-${idx}`} className={`discord-field${f.inline === false ? ' is-full' : ''}`}>
                            <span className="discord-field-name">{f.name}</span>
                            <span className="discord-field-value mono">{f.value}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="discord-embed-footer mono muted">{embed.footer}</div>
                  </div>
                </div>

                {delivery.lastError && (
                  <div className="discord-error-line mono">{delivery.lastError}</div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
