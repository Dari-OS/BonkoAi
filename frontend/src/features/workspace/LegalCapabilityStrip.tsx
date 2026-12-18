import * as React from 'react';
import {
  CalendarBlank,
  CaretDown,
  CheckCircle,
  Clock,
  Lock,
  MinusCircle,
  Receipt,
  WarningCircle,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import {
  Badge,
  type BadgeVariant,
  Popover,
  PopoverContent,
  PopoverTrigger,
  cn,
} from '@/components/ui';
import {
  getEinzelunternehmenRules,
  parseIsoCalendarDate,
  type EinzelunternehmenFacts,
  type InvoiceCapability,
  type StatutoryDeadline,
  type WorkCapability,
} from '@/domain/einzelunternehmen';
import {
  formatCurrencyEur,
  formatDate,
  type AppLocale,
  type LegalI18nKey,
  type WorkflowI18nKey,
} from '@/i18n';
import { useWorkflowStore } from '@/stores';

export interface LegalCapabilityStripProps {
  readonly nowMs?: number;
  readonly className?: string;
}

const STAMP_VARIANT_STYLES: Record<BadgeVariant, string> = {
  neutral:
    'bg-surface-rail/80 text-text-primary border-border-subtle hover:border-border-control/70 hover:bg-surface-rail',
  allowed:
    'bg-status-allowed-bg text-status-allowed-fg border-status-allowed-fg/20 hover:border-status-allowed-fg/45',
  async:
    'bg-status-async-wait-bg text-status-async-wait-fg border-status-async-wait-fg/20 hover:border-status-async-wait-fg/45',
  blocked:
    'bg-status-blocked-bg text-status-blocked-fg border-status-blocked-fg/25 hover:border-status-blocked-fg/50',
  accent:
    'bg-surface-rail text-accent-primary border-accent-primary/25 hover:border-accent-primary/50',
};

function getWorkCitationKeys(facts: EinzelunternehmenFacts): readonly LegalI18nKey[] {
  switch (facts.tradeCategory) {
    case 'zuverlaessigkeitsgewerbe_95':
      return ['statutoryCitations.gewo95'];
    case 'freies_gewerbe':
    case 'reglementiertes_gewerbe_standard':
      return ['statutoryCitations.gewo340'];
    case 'neuer_selbststaendiger':
      return ['statutoryCitations.gsvgSvs', 'statutoryCitations.baoVerf24'];
    case 'freier_beruf':
      return ['statutoryCitations.baoVerf24'];
    case 'unknown':
    default:
      return ['statutoryCitations.gewo340', 'statutoryCitations.gewo95'];
  }
}

function getInvoiceCitationKeys(
  canIssueInvoices: InvoiceCapability,
  facts: EinzelunternehmenFacts,
): readonly LegalI18nKey[] {
  if (canIssueInvoices === 'limited_up_to_400') {
    return ['statutoryCitations.ustgKleinbetragsrechnung'];
  }
  if (facts.vatRegime === 'kleinunternehmer') {
    return ['statutoryCitations.ustgKleinunternehmer'];
  }
  if (facts.vatRegime === 'regelbesteuerung') {
    return ['statutoryCitations.ustgKleinbetragsrechnung'];
  }
  return ['statutoryCitations.ustgKleinunternehmer', 'statutoryCitations.ustgKleinbetragsrechnung'];
}

function getDeadlineCitationKeys(deadlineId: StatutoryDeadline['id']): readonly LegalI18nKey[] {
  return deadlineId === 'svs_1m'
    ? ['statutoryCitations.gsvgSvs']
    : ['statutoryCitations.baoVerf24'];
}

function computeDeadlineDeltaDays(dueDateIso: string, nowMs: number): number | null {
  const parts = parseIsoCalendarDate(dueDateIso);
  if (!parts) {
    return null;
  }
  const now = new Date(nowMs);
  const todayUtcMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const dueUtcMs = Date.UTC(parts.year, parts.month - 1, parts.day);
  return Math.round((dueUtcMs - todayUtcMs) / 86_400_000);
}

function resolveWorkPresentation(
  canWork: WorkCapability,
  t: ReturnType<typeof useTranslation<'workspace'>>['t'],
): {
  readonly variant: BadgeVariant;
  readonly valueLabel: string;
  readonly icon: React.ReactNode;
} {
  switch (canWork) {
    case 'allowed':
      return {
        variant: 'allowed',
        valueLabel: t('capabilityStrip.workAllowed'),
        icon: <CheckCircle size={14} weight="fill" className="shrink-0" aria-hidden="true" />,
      };
    case 'blocked_section_95':
      return {
        variant: 'blocked',
        valueLabel: t('capabilityStrip.workBlocked95'),
        icon: <Lock size={14} weight="bold" className="shrink-0" aria-hidden="true" />,
      };
    case 'not_yet':
    default:
      return {
        variant: 'neutral',
        valueLabel: t('capabilityStrip.workNotYet'),
        icon: <Clock size={14} weight="bold" className="shrink-0" aria-hidden="true" />,
      };
  }
}

function resolveInvoicePresentation(
  canIssueInvoices: InvoiceCapability,
  amountFormatted: string,
  t: ReturnType<typeof useTranslation<'workspace'>>['t'],
): {
  readonly variant: BadgeVariant;
  readonly valueLabel: string;
  readonly icon: React.ReactNode;
} {
  switch (canIssueInvoices) {
    case 'full':
      return {
        variant: 'allowed',
        valueLabel: t('capabilityStrip.invoicesFull'),
        icon: <Receipt size={14} weight="bold" className="shrink-0" aria-hidden="true" />,
      };
    case 'limited_up_to_400':
      return {
        variant: 'async',
        valueLabel: t('capabilityStrip.invoicesLimited400', { amount: amountFormatted }),
        icon: <WarningCircle size={14} weight="fill" className="shrink-0" aria-hidden="true" />,
      };
    case 'not_yet':
    default:
      return {
        variant: 'neutral',
        valueLabel: t('capabilityStrip.invoicesNotYet'),
        icon: <MinusCircle size={14} weight="bold" className="shrink-0" aria-hidden="true" />,
      };
  }
}

function CapabilityPopoverContent({
  testId,
  title,
  badgeVariant,
  badgeLabel,
  explanation,
  citations,
  legalGuidanceNote,
  extraMeta,
}: {
  readonly testId: string;
  readonly title: string;
  readonly badgeVariant: BadgeVariant;
  readonly badgeLabel: string;
  readonly explanation: string;
  readonly citations: readonly string[];
  readonly legalGuidanceNote: string;
  readonly extraMeta?: string;
}) {
  return (
    <PopoverContent
      align="start"
      data-testid={testId}
      className="w-80 max-w-[calc(100vw-2rem)] space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold text-text-primary">{title}</span>
        <Badge variant={badgeVariant}>{badgeLabel}</Badge>
      </div>

      {extraMeta ? (
        <p className="font-mono text-xs tabular-nums text-text-secondary">{extraMeta}</p>
      ) : null}

      <p className="de-compound-wrap text-sm leading-relaxed text-text-primary">
        {explanation}
      </p>

      <div className="space-y-1 rounded-[6px] bg-surface-rail px-2.5 py-2">
        {citations.map((citation) => (
          <p
            key={citation}
            className="de-compound-wrap font-mono text-xs leading-snug text-text-primary"
          >
            {citation}
          </p>
        ))}
      </div>

      <p className="text-xs leading-relaxed text-text-secondary">{legalGuidanceNote}</p>
    </PopoverContent>
  );
}

export function LegalCapabilityStrip({ nowMs, className }: LegalCapabilityStripProps) {
  const { t: tWorkspace, i18n } = useTranslation('workspace');
  const { t: tWorkflow } = useTranslation('workflow');
  const { t: tLegal } = useTranslation('legal');
  const { t: tCommon } = useTranslation('common');

  const { facts, legalStatus } = useWorkflowStore(
    useShallow((state) => ({
      facts: state.facts,
      legalStatus: state.legalStatus,
    })),
  );

  const locale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';
  const rules = getEinzelunternehmenRules(facts.rulesYear);
  const referenceNowMs = React.useMemo(() => nowMs ?? Date.now(), [nowMs]);

  const kleinbetragAmount = formatCurrencyEur(
    rules.thresholds.kleinbetragsrechnungGrossEur,
    locale,
  );
  const ustThresholdAmount = formatCurrencyEur(
    rules.thresholds.ustKleinunternehmerGrossEur,
    locale,
  );
  const ustToleranceAmount = formatCurrencyEur(
    rules.thresholds.ustToleranceUpperGrossEur,
    locale,
  );

  const workPresentation = resolveWorkPresentation(legalStatus.canWork, tWorkspace);
  const invoicePresentation = resolveInvoicePresentation(
    legalStatus.canIssueInvoices,
    kleinbetragAmount,
    tWorkspace,
  );

  const workExplanation = tWorkflow(legalStatus.canWorkReasonKey as WorkflowI18nKey);
  const invoiceExplanation = tWorkflow(
    legalStatus.canIssueInvoicesReasonKey as WorkflowI18nKey,
    {
      limit: kleinbetragAmount,
      threshold: ustThresholdAmount,
      tolerance: ustToleranceAmount,
    },
  );

  const workCitations = getWorkCitationKeys(facts).map((key) => tLegal(key));
  const invoiceCitations = getInvoiceCitationKeys(legalStatus.canIssueInvoices, facts).map((key) =>
    tLegal(key),
  );

  const tapHint = tWorkspace('capabilityStrip.tapForDetails');
  const legalGuidanceNote = tLegal('noBindingTaxLegalAdvice');

  return (
    <section
      data-testid="legal-capability-strip"
      aria-label={tWorkspace('capabilityStrip.sectionAria')}
      className={cn('flex flex-wrap items-center gap-1.5', className)}
    >
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-testid="capability-work"
            aria-label={`${tWorkspace('capabilityStrip.workLabel')}: ${workPresentation.valueLabel} (${tapHint})`}
            className={cn(
              'inline-flex min-h-11 shrink-0 whitespace-nowrap min-[700px]:min-h-8 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium leading-tight transition-colors duration-150',
              STAMP_VARIANT_STYLES[workPresentation.variant],
            )}
          >
            {workPresentation.icon}
            <span>
              {tWorkspace('capabilityStrip.workLabel')}: {workPresentation.valueLabel}
            </span>
            <CaretDown size={12} weight="bold" className="shrink-0 opacity-80" aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <CapabilityPopoverContent
          testId="capability-popover-work"
          title={tWorkspace('capabilityStrip.workLabel')}
          badgeVariant={workPresentation.variant}
          badgeLabel={workPresentation.valueLabel}
          explanation={workExplanation}
          citations={workCitations}
          legalGuidanceNote={legalGuidanceNote}
        />
      </Popover>

      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-testid="capability-invoices"
            aria-label={`${tWorkspace('capabilityStrip.invoicesLabel')}: ${invoicePresentation.valueLabel} (${tapHint})`}
            className={cn(
              'inline-flex min-h-11 shrink-0 whitespace-nowrap min-[700px]:min-h-8 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium leading-tight transition-colors duration-150',
              STAMP_VARIANT_STYLES[invoicePresentation.variant],
            )}
          >
            {invoicePresentation.icon}
            <span>
              {tWorkspace('capabilityStrip.invoicesLabel')}: {invoicePresentation.valueLabel}
            </span>
            <CaretDown size={12} weight="bold" className="shrink-0 opacity-80" aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <CapabilityPopoverContent
          testId="capability-popover-invoices"
          title={tWorkspace('capabilityStrip.invoicesLabel')}
          badgeVariant={invoicePresentation.variant}
          badgeLabel={invoicePresentation.valueLabel}
          explanation={invoiceExplanation}
          citations={invoiceCitations}
          legalGuidanceNote={legalGuidanceNote}
        />
      </Popover>

      {legalStatus.activeDeadlines.map((deadline) => {
        const deltaDays = computeDeadlineDeltaDays(deadline.dueDate, referenceNowMs);
        const deadlinePrefix =
          deadline.id === 'svs_1m'
            ? tWorkspace('capabilityStrip.deadlineSvsLabel')
            : tWorkspace('capabilityStrip.deadlineFinanzamtLabel');

        let countdownLabel: string;
        let deadlineVariant: BadgeVariant = 'async';
        if (deltaDays === null) {
          countdownLabel = deadline.dueDate;
        } else if (deltaDays < 0) {
          deadlineVariant = 'blocked';
          countdownLabel = tCommon('time.overdueDays', { count: Math.abs(deltaDays) });
        } else if (deltaDays === 0) {
          deadlineVariant = 'blocked';
          countdownLabel = tCommon('time.today');
        } else {
          deadlineVariant = 'async';
          countdownLabel = tCommon('time.daysRemaining', { count: deltaDays });
        }

        const formattedDueDate = formatDate(deadline.dueDate, locale, 'medium') || deadline.dueDate;
        const dueDateLabel = tCommon('time.dueOn', { date: formattedDueDate });
        const deadlineTitle = tWorkflow(deadline.labelKey as WorkflowI18nKey);
        const citations = getDeadlineCitationKeys(deadline.id).map((key) => tLegal(key));

        return (
          <Popover key={deadline.id}>
            <PopoverTrigger asChild>
              <button
                type="button"
                data-testid={`capability-deadline-${deadline.id}`}
                aria-label={`${deadlinePrefix}: ${countdownLabel} (${tapHint})`}
                className={cn(
                  'inline-flex min-h-11 shrink-0 whitespace-nowrap min-[700px]:min-h-8 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium leading-tight transition-colors duration-150',
                  STAMP_VARIANT_STYLES[deadlineVariant],
                )}
              >
                <CalendarBlank size={14} weight="bold" className="shrink-0" aria-hidden="true" />
                <span>{deadlinePrefix}:</span>
                <span className="font-mono tabular-nums">{countdownLabel}</span>
                <CaretDown
                  size={12}
                  weight="bold"
                  className="shrink-0 opacity-80"
                  aria-hidden="true"
                />
              </button>
            </PopoverTrigger>
            <CapabilityPopoverContent
              testId={`capability-popover-deadline-${deadline.id}`}
              title={deadlineTitle}
              badgeVariant={deadlineVariant}
              badgeLabel={countdownLabel}
              extraMeta={dueDateLabel}
              explanation={`${deadlineTitle}: ${dueDateLabel}.`}
              citations={citations}
              legalGuidanceNote={legalGuidanceNote}
            />
          </Popover>
        );
      })}
    </section>
  );
}
