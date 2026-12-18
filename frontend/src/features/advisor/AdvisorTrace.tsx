import * as React from 'react';
import {
  Brain,
  CaretRight,
  CheckCircle,
  CircleNotch,
  Compass,
  Globe,
  MagnifyingGlass,
  Calculator,
  FileText,
  FloppyDisk,
  Wrench,
  XCircle,
  ArrowRight,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/components/ui';
import type { BonkoTraceEvent } from '@/stores/bonkoStore';

const TOOL_ICONS: Record<string, React.ComponentType<{ size?: number; className?: string }>> = {
  web_search: MagnifyingGlass,
  browser: Globe,
  run_js: Calculator,
  read_file: FileText,
  update_company_profile: FloppyDisk,
};
const KNOWN = ['web_search', 'browser', 'run_js', 'read_file', 'update_company_profile'] as const;
type Known = (typeof KNOWN)[number];

function TraceRow({ event }: { readonly event: BonkoTraceEvent }) {
  const { t } = useTranslation('workspace');
  if (event.kind === 'thought') {
    return (
      <li className="flex gap-2.5">
        <Brain size={15} className="mt-0.5 shrink-0 text-text-secondary" aria-hidden="true" />
        <p className="whitespace-pre-wrap text-sm italic leading-6 text-text-secondary">{event.text}</p>
      </li>
    );
  }
  if (event.kind === 'route' || event.kind === 'step') {
    const Icon = event.kind === 'route' ? Compass : ArrowRight;
    return (
      <li className="flex items-start gap-2.5 text-sm text-text-secondary">
        <Icon size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span>{event.kind === 'route' ? t('advisor.trace.route', { title: event.title }) : event.title}</span>
      </li>
    );
  }
  const Icon = TOOL_ICONS[event.name] ?? Wrench;
  const label = (KNOWN as readonly string[]).includes(event.name)
    ? t(`advisor.trace.tools.${event.name as Known}`)
    : t('advisor.trace.tools.fallback', { name: event.name });
  return (
    <li className="flex gap-2.5" data-testid="advisor-trace-tool">
      <Icon size={15} className="mt-0.5 shrink-0 text-accent-primary" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-sm font-medium text-text-primary">
          <span>{label}</span>
          {event.status === 'running' ? (
            <CircleNotch size={13} weight="bold" className="animate-spin text-text-secondary" aria-hidden="true" />
          ) : event.status === 'ok' ? (
            <CheckCircle size={14} weight="fill" className="text-status-allowed-fg" aria-hidden="true" />
          ) : (
            <XCircle size={14} weight="fill" className="text-status-blocked-fg" aria-hidden="true" />
          )}
        </div>
        {event.detail ? (
          <p className="mt-0.5 break-words font-mono text-xs text-text-secondary">{event.detail}</p>
        ) : null}
        {event.output ? (
          <p className="mt-1 line-clamp-3 break-words rounded-md bg-surface-rail px-2 py-1 font-mono text-[11px] leading-4 text-text-secondary">
            {event.output}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/** Collapsible "thinking process": every step, tool call and note the agent made for a reply. */
export function AdvisorTrace({
  events,
  durationMs,
  live = false,
  liveLabel,
}: {
  readonly events: readonly BonkoTraceEvent[];
  readonly durationMs?: number;
  readonly live?: boolean;
  readonly liveLabel?: string;
}) {
  const { t } = useTranslation('workspace');
  const [open, setOpen] = React.useState(live);
  React.useEffect(() => {
    if (!live) setOpen(false);
  }, [live]);
  if (events.length === 0 && !live) return null;

  const actions = events.filter((e) => e.kind === 'tool').length;
  const summary = live
    ? (liveLabel ?? t('advisor.trace.working'))
    : t('advisor.trace.worked', {
        duration: t('advisor.trace.seconds', { count: Math.max(1, Math.round((durationMs ?? 0) / 1000)) }),
      });

  return (
    <div data-testid="advisor-trace" className="mb-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex items-center gap-2 rounded-lg py-1 text-sm text-text-secondary transition-colors hover:text-text-primary"
      >
        {live ? <CircleNotch size={14} weight="bold" className="animate-spin text-accent-primary" aria-hidden="true" /> : null}
        <span className={cn(live && 'advisor-shimmer')}>{summary}</span>
        {actions > 0 ? <span className="text-text-secondary/70">· {t('advisor.trace.actions', { count: actions })}</span> : null}
        <CaretRight size={12} weight="bold" aria-hidden="true" className={cn('transition-transform duration-150', open && 'rotate-90')} />
      </button>
      {open && events.length > 0 ? (
        <ol className="advisor-enter mt-2 space-y-2.5 border-l-2 border-border-subtle pl-4">
          {events.map((event) => (
            <TraceRow key={event.key} event={event} />
          ))}
        </ol>
      ) : null}
    </div>
  );
}
