import * as React from 'react';
import { CheckCircle, CircleNotch, EnvelopeSimple, FileText } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/components/ui';
import type { CompanyProfile } from '@/adapters/bonko';
import { useBonkoStore } from '@/stores/bonkoStore';
import { useFoundingStore } from '@/stores/foundingStore';
import { useAdvisorPhase, type AdvisorPhase } from './advisor-state';
import { ADVISOR_RESULT_ANCHOR } from './AdvisorConversation';
import { useActivityLabel } from './useActivityLabel';

const FIELD_KEYS = {
  name: 'advisor.fields.name',
  owner: 'advisor.fields.owner',
  legal_form: 'advisor.fields.legal_form',
  stage: 'advisor.fields.stage',
  activity: 'advisor.fields.activity',
  trade: 'advisor.fields.trade',
  trade_kind: 'advisor.fields.trade_kind',
  industry: 'advisor.fields.industry',
  founded_on: 'advisor.fields.founded_on',
  address: 'advisor.fields.address',
  state: 'advisor.fields.state',
  insurance: 'advisor.fields.insurance',
  tax_number: 'advisor.fields.tax_number',
  vat_id: 'advisor.fields.vat_id',
  small_business: 'advisor.fields.small_business',
  register_number: 'advisor.fields.register_number',
  gisa_number: 'advisor.fields.gisa_number',
  employees: 'advisor.fields.employees',
} as const satisfies Partial<Record<keyof CompanyProfile, string>>;

const STAGE_KEYS = {
  planned: 'advisor.stages.planned',
  active: 'advisor.stages.active',
  dormant: 'advisor.stages.dormant',
  closed: 'advisor.stages.closed',
} as const;

function SectionTitle({ children }: { readonly children: React.ReactNode }) {
  return (
    <h3 className="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-text-secondary">
      {children}
    </h3>
  );
}

function EmptyNote({ children }: { readonly children: React.ReactNode }) {
  return <p className="text-sm leading-relaxed text-text-secondary/85">{children}</p>;
}

function NowCard({ phase }: { readonly phase: AdvisorPhase }) {
  const { t } = useTranslation('workspace');
  const activity = useActivityLabel();

  const text =
    phase === 'working'
      ? activity
      : phase === 'starting'
        ? t('advisor.panel.nowStarting')
        : phase === 'approval'
          ? t('advisor.panel.nowApproval')
          : phase === 'done'
            ? t('advisor.panel.nowDone')
            : phase === 'waiting'
              ? t('advisor.panel.nowWaiting')
              : t('advisor.panel.nowIdle');

  const tone =
    phase === 'working' || phase === 'starting'
      ? 'working'
      : phase === 'done'
        ? 'done'
        : phase === 'waiting' || phase === 'approval'
          ? 'you'
          : 'idle';

  return (
    <div
      data-testid="advisor-now"
      className="rounded-xl border border-border-subtle bg-surface-card px-3.5 py-3"
    >
      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className={cn(
            'h-2 w-2 shrink-0 rounded-full',
            tone === 'working' && 'advisor-pulse bg-accent-primary',
            tone === 'done' && 'bg-status-allowed-fg',
            tone === 'you' && 'bg-status-async-wait-fg',
            tone === 'idle' && 'bg-border-control',
          )}
        />
        <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-text-secondary">
          {t('advisor.panel.now')}
        </span>
      </div>
      <p className="mt-1.5 text-sm font-medium leading-snug text-text-primary">{text}</p>
    </div>
  );
}

function HandledSteps({ phase }: { readonly phase: AdvisorPhase }) {
  const { t } = useTranslation('workspace');
  const stepLog = useBonkoStore((s) => s.stepLog);

  // The newest step is still in progress unless the agent has finished everything.
  const finished = phase === 'done' ? stepLog : stepLog.slice(0, -1);
  const current = phase === 'done' ? null : (stepLog[stepLog.length - 1] ?? null);

  return (
    <section>
      <SectionTitle>{t('advisor.panel.handled')}</SectionTitle>
      {finished.length === 0 && !current ? (
        <EmptyNote>{t('advisor.panel.handledEmpty')}</EmptyNote>
      ) : (
        <ol className="space-y-2" data-testid="advisor-handled-steps">
          {finished.map((step) => (
            <li key={step.id} className="flex items-start gap-2.5 text-sm text-text-primary">
              <CheckCircle
                size={17}
                weight="fill"
                className="mt-px shrink-0 text-status-allowed-fg"
                aria-hidden="true"
              />
              <span className="leading-snug de-compound-wrap">{step.title}</span>
            </li>
          ))}
          {current ? (
            <li className="flex items-start gap-2.5 text-sm text-text-secondary">
              {phase === 'working' ? (
                <CircleNotch
                  size={17}
                  weight="bold"
                  className="mt-px shrink-0 animate-spin text-accent-primary"
                  aria-hidden="true"
                />
              ) : (
                <span className="mt-[5px] inline-flex h-[9px] w-[9px] shrink-0 rounded-full border-2 border-accent-primary" aria-hidden="true" />
              )}
              <span className="leading-snug de-compound-wrap">{current.title}</span>
            </li>
          ) : null}
        </ol>
      )}
    </section>
  );
}

function KnownFacts() {
  const { t } = useTranslation('workspace');
  const company = useBonkoStore((s) => s.company);

  const rows = (Object.keys(FIELD_KEYS) as (keyof typeof FIELD_KEYS)[]).flatMap((key) => {
    const raw = company?.[key];
    if (raw === null || raw === undefined || raw === '') return [];
    if (key === 'stage' && raw === 'planned') return [];
    let value: string;
    if (typeof raw === 'boolean') {
      value = raw ? t('advisor.yes') : t('advisor.no');
    } else if (key === 'stage' && typeof raw === 'string' && raw in STAGE_KEYS) {
      value = t(STAGE_KEYS[raw as keyof typeof STAGE_KEYS]);
    } else {
      value = String(raw);
    }
    return [{ key, label: t(FIELD_KEYS[key]), value }];
  });

  return (
    <section>
      <SectionTitle>{t('advisor.panel.knows')}</SectionTitle>
      {rows.length === 0 ? (
        <EmptyNote>{t('advisor.panel.knowsEmpty')}</EmptyNote>
      ) : (
        <dl className="space-y-2.5" data-testid="bonko-company-facts">
          {rows.map((row) => (
            <div key={row.key} className="min-w-0">
              <dt className="text-xs text-text-secondary">{row.label}</dt>
              <dd className="text-sm font-medium leading-snug text-text-primary de-compound-wrap">
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function Prepared({ phase }: { readonly phase: AdvisorPhase }) {
  const { t } = useTranslation('workspace');
  const email = useFoundingStore((s) => s.email);
  const hasResult = phase === 'done';

  const openResult = () => {
    document
      .getElementById(ADVISOR_RESULT_ANCHOR)
      ?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  return (
    <section>
      <SectionTitle>{t('advisor.panel.prepared')}</SectionTitle>
      {!hasResult && !email ? (
        <EmptyNote>{t('advisor.panel.preparedEmpty')}</EmptyNote>
      ) : (
        <ul className="space-y-1.5">
          {hasResult ? (
            <li>
              <button
                type="button"
                onClick={openResult}
                className="flex w-full items-center gap-2.5 rounded-lg border border-border-subtle bg-surface-card px-3 py-2 text-left text-sm font-medium text-text-primary transition-colors duration-150 hover:border-accent-primary/50"
              >
                <FileText size={17} weight="duotone" className="shrink-0 text-accent-primary" aria-hidden="true" />
                {t('advisor.panel.checklist')}
              </button>
            </li>
          ) : null}
          {email ? (
            <li className="flex items-center gap-2.5 rounded-lg border border-border-subtle bg-surface-card px-3 py-2 text-sm text-text-primary">
              <EnvelopeSimple size={17} weight="duotone" className="shrink-0 text-accent-primary" aria-hidden="true" />
              <span className="truncate">
                {email.type === 'sent'
                  ? t('advisor.emailDraft.sent', { to: email.to })
                  : t('advisor.emailDraft.title')}
              </span>
            </li>
          ) : null}
        </ul>
      )}
    </section>
  );
}

export function AdvisorActivityPanel({ className }: { readonly className?: string }) {
  const { t } = useTranslation('workspace');
  const phase = useAdvisorPhase();
  const signedIn = phase !== 'signin' && phase !== 'offline';

  return (
    <div
      data-testid="advisor-activity-panel"
      aria-label={t('advisor.panel.title')}
      className={cn('flex flex-col gap-6', className)}
    >
      <NowCard phase={phase} />
      {signedIn ? (
        <>
          <HandledSteps phase={phase} />
          <KnownFacts />
          <Prepared phase={phase} />
        </>
      ) : null}
    </div>
  );
}
