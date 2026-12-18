import * as React from 'react';
import { Check, Lock, LockOpen } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { AppLocale } from '@/contracts/protocol';
import type { WorkflowFactProposalPayload } from '@/contracts/workflow';
import type { EinzelunternehmenFacts } from '@/domain/einzelunternehmen/types';
import { formatCurrencyEur, formatDate, type WorkspaceI18nKey } from '@/i18n';
import { useWorkflowStore, type ResolveFactProposalResult } from '@/stores/workflowStore';
import { Badge, Button, cn } from '@/components/ui';
import type { SendTranscriptControlFn } from './ToolCallStatusRow';

export interface FactProposalCardProps {
  readonly proposal: WorkflowFactProposalPayload;
  readonly isConnected?: boolean;
  readonly onSendControl?: SendTranscriptControlFn;
  readonly onResolved?: (result: ResolveFactProposalResult) => void;
  readonly className?: string;
}

type CaseProfileFieldKey = Exclude<keyof EinzelunternehmenFacts, 'rulesYear'>;

const CASE_PROFILE_FIELD_KEYS = new Set<string>([
  'businessStartDate',
  'citizenshipGroup',
  'idAustriaStatus',
  'isFirstTimeFounder',
  'useUspEgruendungBundle',
  'activityDescription',
  'tradeCategory',
  'qualificationProof',
  'expectedAnnualGrossRevenueEur',
  'expectedAnnualProfitEur',
  'isAlsoEmployedAsvg',
  'vatRegime',
  'hasEuCrossBorderServices',
  'finanzamtRequestedClarification',
  'plansEmployees',
  'wantsFantasyName',
]);

const OPTION_LABEL_KEYS: Readonly<Record<string, Readonly<Record<string, WorkspaceI18nKey>>>> = {
  citizenshipGroup: {
    unknown: 'caseProfile.options.citizenshipGroup.unknown',
    at: 'caseProfile.options.citizenshipGroup.at',
    non_at: 'caseProfile.options.citizenshipGroup.non_at',
  },
  idAustriaStatus: {
    unknown: 'caseProfile.options.idAustriaStatus.unknown',
    full: 'caseProfile.options.idAustriaStatus.full',
    basic: 'caseProfile.options.idAustriaStatus.basic',
    none: 'caseProfile.options.idAustriaStatus.none',
  },
  tradeCategory: {
    unknown: 'caseProfile.options.tradeCategory.unknown',
    freies_gewerbe: 'caseProfile.options.tradeCategory.freies_gewerbe',
    reglementiertes_gewerbe_standard:
      'caseProfile.options.tradeCategory.reglementiertes_gewerbe_standard',
    zuverlaessigkeitsgewerbe_95: 'caseProfile.options.tradeCategory.zuverlaessigkeitsgewerbe_95',
    neuer_selbststaendiger: 'caseProfile.options.tradeCategory.neuer_selbststaendiger',
    freier_beruf: 'caseProfile.options.tradeCategory.freier_beruf',
  },
  qualificationProof: {
    unknown: 'caseProfile.options.qualificationProof.unknown',
    available: 'caseProfile.options.qualificationProof.available',
    missing: 'caseProfile.options.qualificationProof.missing',
    not_applicable: 'caseProfile.options.qualificationProof.not_applicable',
  },
  vatRegime: {
    unknown: 'caseProfile.options.vatRegime.unknown',
    kleinunternehmer: 'caseProfile.options.vatRegime.kleinunternehmer',
    regelbesteuerung: 'caseProfile.options.vatRegime.regelbesteuerung',
  },
};

export function FactProposalCard({
  proposal,
  isConnected = false,
  onSendControl,
  onResolved,
  className,
}: FactProposalCardProps) {
  const { t, i18n } = useTranslation(['workspace', 'common']);
  const currentValue = useWorkflowStore((state) => state.facts[proposal.factKey]);
  const resolveFactProposal = useWorkflowStore((state) => state.resolveFactProposal);

  const locale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';

  const factLabel = React.useMemo(() => {
    if (CASE_PROFILE_FIELD_KEYS.has(proposal.factKey)) {
      return t(`workspace:caseProfile.fields.${proposal.factKey as CaseProfileFieldKey}`);
    }
    return proposal.factKey;
  }, [proposal.factKey, t]);

  const formatFactValue = React.useCallback(
    (value: unknown): string => {
      if (value === null || value === undefined) {
        return t('common:states.unknown');
      }
      if (typeof value === 'boolean') {
        return value ? t('common:states.yes') : t('common:states.no');
      }
      if (
        typeof value === 'number' &&
        (proposal.factKey === 'expectedAnnualGrossRevenueEur' ||
          proposal.factKey === 'expectedAnnualProfitEur')
      ) {
        return formatCurrencyEur(value, locale);
      }
      if (typeof value === 'string' && proposal.factKey === 'businessStartDate') {
        return formatDate(value, locale) || value;
      }
      if (typeof value === 'string') {
        const optionKey = OPTION_LABEL_KEYS[proposal.factKey]?.[value];
        if (optionKey) {
          return t(`workspace:${optionKey}`);
        }
        return value;
      }
      if (typeof value === 'number') {
        return String(value);
      }
      return JSON.stringify(value);
    },
    [locale, proposal.factKey, t],
  );

  const handleDecision = React.useCallback(
    (decision: 'accept' | 'reject') => {
      const result = resolveFactProposal(proposal.proposalId, decision);
      if (!result) {
        return;
      }
      if (
        result.decision === 'accept' &&
        result.overrideIntent &&
        isConnected &&
        onSendControl
      ) {
        onSendControl({
          type: 'workflow.fact_override',
          payload: result.overrideIntent,
        });
      }
      onResolved?.(result);
    },
    [isConnected, onResolved, onSendControl, proposal.proposalId, resolveFactProposal],
  );

  return (
    <section
      data-testid={`fact-proposal-${proposal.proposalId}`}
      aria-label={t('workspace:factProposal.title')}
      className={cn(
        'mx-auto w-full max-w-[70ch] rounded-[10px] border border-border-control/75 bg-surface-card p-4 text-text-primary',
        className,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Lock size={16} weight="bold" className="shrink-0 text-status-async-wait-fg" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-text-primary">
            {t('workspace:factProposal.title')}
          </h3>
        </div>
        <Badge variant="async">{t('workspace:factProposal.lockedBadge')}</Badge>
      </div>

      <p className="mt-2 text-sm leading-relaxed text-text-secondary de-compound-wrap">
        {t('workspace:factProposal.description', { factLabel })}
      </p>

      {proposal.rationale ? (
        <p className="mt-1.5 text-xs leading-relaxed text-text-secondary de-compound-wrap">
          {proposal.rationale}
        </p>
      ) : null}

      <dl className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="rounded-[8px] bg-surface-rail px-3 py-2">
          <dt className="text-xs font-medium text-text-secondary">
            {t('workspace:factProposal.currentValue')}
          </dt>
          <dd className="mt-0.5 text-sm font-medium text-text-primary de-compound-wrap">
            {formatFactValue(currentValue)}
          </dd>
        </div>
        <div className="rounded-[8px] bg-surface-rail px-3 py-2">
          <dt className="text-xs font-medium text-text-secondary">
            {t('workspace:factProposal.proposedValue')}
          </dt>
          <dd className="mt-0.5 text-sm font-semibold text-accent-primary de-compound-wrap">
            {formatFactValue(proposal.proposedValue)}
          </dd>
        </div>
      </dl>

      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid={`fact-proposal-reject-${proposal.proposalId}`}
          onClick={() => handleDecision('reject')}
        >
          <LockOpen size={14} weight="regular" aria-hidden="true" />
          <span>{t('workspace:factProposal.keepLocked')}</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="primary"
          data-testid={`fact-proposal-accept-${proposal.proposalId}`}
          onClick={() => handleDecision('accept')}
        >
          <Check size={14} weight="bold" aria-hidden="true" />
          <span>{t('workspace:factProposal.accept')}</span>
        </Button>
      </div>
    </section>
  );
}
