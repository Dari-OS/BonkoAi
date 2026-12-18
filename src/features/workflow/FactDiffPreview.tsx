import { ArrowRight, Check, Scales } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, cn } from '@/components/ui';
import {
  AT_EINZELUNTERNEHMEN_2026_RULES,
  WORKFLOW_STEP_DEFINITIONS,
  type InvoiceCapability,
  type WorkCapability,
} from '@/domain/einzelunternehmen';
import { formatCurrencyEur, formatDate, type AppLocale } from '@/i18n';
import type { WorkflowI18nKey, WorkspaceI18nKey } from '@/i18n/keys';
import type { WorkflowOverrideDiffPreview } from '@/stores/workflowStore';
import { STEP_STATUS_META, getStatusI18nKey } from './workflow-helpers';

export interface FactDiffPreviewProps {
  readonly preview: WorkflowOverrideDiffPreview;
  readonly onApply: () => void;
  readonly onDiscard?: () => void;
  readonly className?: string;
}

function getWorkLabelKey(capability: WorkCapability): WorkspaceI18nKey {
  switch (capability) {
    case 'allowed':
      return 'capabilityStrip.workAllowed';
    case 'blocked_section_95':
      return 'capabilityStrip.workBlocked95';
    case 'not_yet':
      return 'capabilityStrip.workNotYet';
  }
}

function getInvoiceLabelKey(capability: InvoiceCapability): WorkspaceI18nKey {
  switch (capability) {
    case 'full':
      return 'capabilityStrip.invoicesFull';
    case 'limited_up_to_400':
      return 'capabilityStrip.invoicesLimited400';
    case 'not_yet':
      return 'capabilityStrip.invoicesNotYet';
  }
}

export function FactDiffPreview({
  preview,
  onApply,
  onDiscard,
  className,
}: FactDiffPreviewProps) {
  const { t, i18n } = useTranslation(['workspace', 'workflow', 'common']);
  const locale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';
  const kleinbetragAmount = formatCurrencyEur(
    AT_EINZELUNTERNEHMEN_2026_RULES.thresholds.kleinbetragsrechnungGrossEur,
    locale,
  );

  const hasChanges = preview.changedFacts.length > 0;

  return (
    <section
      data-testid="fact-diff-preview"
      aria-label={t('workspace:caseProfile.previewDiffTitle')}
      className={cn(
        'flex flex-col gap-3 rounded-[10px] border border-border-subtle bg-surface-rail p-3.5',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Scales size={17} weight="bold" className="text-accent-primary" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-text-primary de-compound-wrap">
            {t('workspace:caseProfile.previewDiffTitle')}
          </h3>
        </div>
        {hasChanges ? (
          <Badge variant="accent" className="font-mono tabular-nums">
            {preview.changedFacts.length}
          </Badge>
        ) : null}
      </div>

      {!hasChanges ? (
        <p className="text-xs leading-relaxed text-text-secondary">
          {t('workspace:caseProfile.noChanges')}
        </p>
      ) : (
        <div className="flex flex-col gap-2.5 text-xs">
          <div className="flex flex-wrap gap-1.5">
            {preview.changedFacts.map((factKey) => (
              <Badge key={factKey} variant="neutral" className="de-compound-wrap">
                {t(`workspace:caseProfile.fields.${factKey}` as WorkspaceI18nKey)}
              </Badge>
            ))}
          </div>

          {preview.canWorkChanged ? (
            <div className="flex flex-wrap items-center gap-1.5 text-text-primary">
              <span className="font-medium">{t('workspace:capabilityStrip.workLabel')}:</span>
              <Badge variant="neutral">
                {t(`workspace:${getWorkLabelKey(preview.previousLegalStatus.canWork)}`)}
              </Badge>
              <ArrowRight size={13} weight="bold" aria-hidden="true" />
              <Badge
                variant={
                  preview.nextLegalStatus.canWork === 'allowed'
                    ? 'allowed'
                    : preview.nextLegalStatus.canWork === 'blocked_section_95'
                      ? 'blocked'
                      : 'neutral'
                }
              >
                {t(`workspace:${getWorkLabelKey(preview.nextLegalStatus.canWork)}`)}
              </Badge>
            </div>
          ) : null}

          {preview.canIssueInvoicesChanged ? (
            <div className="flex flex-wrap items-center gap-1.5 text-text-primary">
              <span className="font-medium">{t('workspace:capabilityStrip.invoicesLabel')}:</span>
              <Badge variant="neutral">
                {t(`workspace:${getInvoiceLabelKey(preview.previousLegalStatus.canIssueInvoices)}`, {
                  amount: kleinbetragAmount,
                })}
              </Badge>
              <ArrowRight size={13} weight="bold" aria-hidden="true" />
              <Badge
                variant={
                  preview.nextLegalStatus.canIssueInvoices === 'full'
                    ? 'allowed'
                    : preview.nextLegalStatus.canIssueInvoices === 'limited_up_to_400'
                      ? 'async'
                      : 'neutral'
                }
              >
                {t(`workspace:${getInvoiceLabelKey(preview.nextLegalStatus.canIssueInvoices)}`, {
                  amount: kleinbetragAmount,
                })}
              </Badge>
            </div>
          ) : null}

          {preview.stepChanges.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {preview.stepChanges.map((change) => {
                const def = WORKFLOW_STEP_DEFINITIONS[change.stepId];
                const fromVariant = STEP_STATUS_META[change.fromStatus].badgeVariant;
                const toVariant = STEP_STATUS_META[change.toStatus].badgeVariant;
                return (
                  <li
                    key={change.stepId}
                    data-testid={`fact-diff-step-${change.stepId}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] bg-surface-card px-2.5 py-1.5"
                  >
                    <span className="font-medium text-text-primary de-compound-wrap">
                      {t(`workflow:${def.titleKey}`)}
                    </span>
                    <div className="flex items-center gap-1">
                      <Badge variant={fromVariant}>
                        {t(`workflow:${getStatusI18nKey(change.fromStatus)}`)}
                      </Badge>
                      <ArrowRight size={12} weight="bold" aria-hidden="true" />
                      <Badge variant={toVariant}>
                        {t(`workflow:${getStatusI18nKey(change.toStatus)}`)}
                      </Badge>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}

          {preview.addedDeadlines.length > 0 ? (
            <div className="flex flex-col gap-1">
              {preview.addedDeadlines.map((deadline) => (
                <p
                  key={deadline.id}
                  className="font-mono text-xs tabular-nums text-accent-primary"
                >
                  + {t(`workflow:${deadline.labelKey as WorkflowI18nKey}`)} (
                  {formatDate(deadline.dueDate, locale, 'short')})
                </p>
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              size="sm"
              variant="primary"
              onClick={onApply}
              data-testid="fact-diff-apply"
            >
              <Check size={14} weight="bold" aria-hidden="true" />
              {t('workspace:caseProfile.applyChanges')}
            </Button>
            {onDiscard ? (
              <Button
                size="sm"
                variant="outline"
                onClick={onDiscard}
                data-testid="fact-diff-discard"
              >
                {t('common:actions.discard')}
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
