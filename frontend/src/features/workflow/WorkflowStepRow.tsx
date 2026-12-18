import { useState } from 'react';
import {
  ArrowSquareOut,
  BookOpen,
  Camera,
  Check,
  Clock,
  Monitor,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
  Badge,
  Button,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  cn,
} from '@/components/ui';
import {
  AT_EINZELUNTERNEHMEN_2026_RULES,
  WORKFLOW_STEP_DEFINITIONS,
  getIdAustriaDetailKey,
  type WorkflowStepId,
} from '@/domain/einzelunternehmen';
import { formatDays, type AppLocale } from '@/i18n';
import type { WorkflowI18nKey } from '@/i18n/keys';
import { useWorkflowStore } from '@/stores/workflowStore';
import {
  STEP_GLOSSARY_TERMS,
  STEP_STATUS_META,
  computeElapsedDays,
  getAuthorityI18nKey,
  getGlossaryKeys,
  getStatusI18nKey,
  getWaitScopeInterpolation,
} from './workflow-helpers';

export interface WorkflowStepRowProps {
  readonly stepId: WorkflowStepId;
  readonly onMarkStepReceived?: (stepId: WorkflowStepId, referenceNumber?: string) => void;
  readonly onRequestDocumentVerify?: (
    stepId: WorkflowStepId,
    source: 'camera' | 'screen',
  ) => void;
  readonly nowMs?: number;
}

export function WorkflowStepRow({
  stepId,
  onMarkStepReceived,
  onRequestDocumentVerify,
  nowMs,
}: WorkflowStepRowProps) {
  const { t, i18n } = useTranslation(['workflow', 'glossary', 'common']);
  const locale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';

  const stepState = useWorkflowStore((state) => state.steps[stepId]);
  const citizenshipGroup = useWorkflowStore((state) => state.facts.citizenshipGroup);
  const applyOptimisticStepAcknowledge = useWorkflowStore(
    (state) => state.applyOptimisticStepAcknowledge,
  );

  const [markOpen, setMarkOpen] = useState(false);
  const [referenceDraft, setReferenceDraft] = useState(
    stepState.waitMetadata?.referenceNumber ?? '',
  );

  const def = WORKFLOW_STEP_DEFINITIONS[stepId];
  const portalUrl = def.getPortalUrl(AT_EINZELUNTERNEHMEN_2026_RULES);

  const visual = STEP_STATUS_META[stepState.status];
  const StatusIcon = visual.icon;
  const statusKey = getStatusI18nKey(stepState.status);
  const authorityKey = getAuthorityI18nKey(
    stepState.waitMetadata?.authority ?? def.authority,
  );
  const glossaryTerms = STEP_GLOSSARY_TERMS[stepId];
  const waitMeta = stepState.waitMetadata;
  const elapsedDays = waitMeta ? computeElapsedDays(waitMeta.startedAt, nowMs) : null;
  const scopeParams = getWaitScopeInterpolation(waitMeta?.blocksScopeKey, locale);

  const canMarkReceived =
    stepState.status === 'action_required' ||
    stepState.status === 'active' ||
    stepState.status === 'async_waiting' ||
    stepState.status === 'blocked_waiting' ||
    stepState.status === 'optional_inactive';

  const canVerifyDocument =
    stepState.status === 'async_waiting' ||
    stepState.status === 'blocked_waiting' ||
    stepState.status === 'active' ||
    stepState.status === 'action_required';

  const isWaiting =
    stepState.status === 'async_waiting' || stepState.status === 'blocked_waiting';

  const handleConfirmStep = () => {
    const trimmedRef = referenceDraft.trim() || undefined;
    if (onMarkStepReceived) {
      onMarkStepReceived(stepId, trimmedRef);
    } else {
      applyOptimisticStepAcknowledge({
        stepId,
        targetStatus: 'completed',
        referenceNumber: trimmedRef,
      });
    }
    setMarkOpen(false);
  };

  return (
    <div
      data-testid={`workflow-step-${stepId}`}
      data-status={stepState.status}
      className={cn(
        'flex flex-col gap-2.5 rounded-[10px] border p-3 transition-colors duration-150',
        visual.containerClassName,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <StatusIcon
            size={18}
            weight={stepState.status === 'active' || stepState.status === 'completed' ? 'fill' : 'bold'}
            className={cn('mt-0.5 shrink-0', visual.iconClassName)}
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1">
            <h4 className="text-sm font-semibold leading-snug text-text-primary de-compound-wrap">
              {t(`workflow:${def.titleKey}`)}
            </h4>
            <p className="mt-0.5 text-xs leading-snug text-text-secondary de-compound-wrap">
              {t(`workflow:${authorityKey}`)}
            </p>
          </div>
        </div>

        <Badge variant={visual.badgeVariant} className="shrink-0">
          {t(`workflow:${statusKey}`)}
        </Badge>
      </div>

      <p className="text-xs leading-relaxed text-text-secondary de-compound-wrap">
        {t(`workflow:${def.summaryKey}`)}
      </p>

      {stepId === 'id_austria_setup' &&
      stepState.status !== 'skipped_by_branch' &&
      stepState.status !== 'completed' ? (
        <p className="text-xs leading-relaxed text-text-primary de-compound-wrap">
          {t(`workflow:${getIdAustriaDetailKey(citizenshipGroup)}`)}
        </p>
      ) : null}

      {stepState.status === 'skipped_by_branch' && stepState.skipReasonKey ? (
        <p className="text-xs leading-relaxed text-text-secondary de-compound-wrap">
          <span className="font-medium text-text-primary">
            {t('workflow:tracker.skipReasonPrefix')}{' '}
          </span>
          {t(`workflow:${stepState.skipReasonKey as WorkflowI18nKey}`)}
        </p>
      ) : null}

      {waitMeta && elapsedDays !== null ? (
        <div className="flex flex-col gap-1 text-xs leading-relaxed">
          <div className="flex flex-wrap items-center gap-1.5 font-medium text-text-primary">
            <Clock size={14} weight="bold" className={visual.iconClassName} aria-hidden="true" />
            <span className="de-compound-wrap">
              {t(`workflow:${waitMeta.documentExpectedKey as WorkflowI18nKey}`)}
            </span>
          </div>
          <p className="font-mono text-xs tabular-nums text-text-secondary">
            {t('common:time.elapsedOfRange', {
              elapsed: elapsedDays,
              min: waitMeta.expectedMinDays,
              max: waitMeta.expectedMaxDays,
            })}{' '}
            ({formatDays(elapsedDays, locale)})
          </p>
          {waitMeta.blocksScopeKey ? (
            <p
              className={cn(
                'de-compound-wrap',
                stepState.status === 'blocked_waiting'
                  ? 'font-medium text-status-blocked-fg'
                  : 'text-text-secondary',
              )}
            >
              {t(`workflow:${waitMeta.blocksScopeKey as WorkflowI18nKey}`, scopeParams)}
            </p>
          ) : null}
          {waitMeta.referenceNumber ? (
            <p className="font-mono text-xs tabular-nums text-text-primary">
              {t('workflow:tracker.referenceLabel', { ref: waitMeta.referenceNumber })}
            </p>
          ) : null}
        </div>
      ) : null}

      {stepState.aiNote ? (
        <p className="text-xs leading-relaxed text-text-primary de-compound-wrap">
          <span className="font-medium">{t('workflow:tracker.aiNotePrefix')} </span>
          {stepState.aiNote}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <a
          href={portalUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 md:min-h-8 items-center gap-1.5 rounded-lg border border-border-control/60 bg-surface-card px-2.5 py-1 text-xs font-medium text-accent-primary transition-colors duration-150 hover:bg-surface-rail"
          aria-label={`${t(`workflow:${def.portalLabelKey}`)} (${t('common:a11y.externalLinkNotice')})`}
        >
          <span>{t(`workflow:${def.portalLabelKey}`)}</span>
          <ArrowSquareOut size={13} weight="bold" aria-hidden="true" />
        </a>

        {glossaryTerms.map((termKey) => {
          const keys = getGlossaryKeys(termKey);
          return (
            <Popover key={termKey}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  data-testid={`glossary-trigger-${stepId}-${termKey}`}
                  className="inline-flex min-h-11 md:min-h-8 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-rail px-2.5 py-1 text-xs font-medium text-text-primary transition-colors duration-150 hover:border-border-control hover:bg-surface-card"
                >
                  <BookOpen size={13} weight="regular" className="text-accent-primary" aria-hidden="true" />
                  <span className="de-compound-wrap">{t(`glossary:${keys.officialKey}`)}</span>
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-80">
                <div className="flex flex-col gap-1.5">
                  <p className="text-sm font-semibold text-text-primary de-compound-wrap">
                    {t(`glossary:${keys.officialKey}`)}
                  </p>
                  <p className="text-xs leading-relaxed text-text-secondary de-compound-wrap">
                    {t(`glossary:${keys.glossKey}`)}
                  </p>
                  <p className="font-mono text-xs text-accent-primary de-compound-wrap">
                    {t(`glossary:${keys.whereKey}`)}
                  </p>
                </div>
              </PopoverContent>
            </Popover>
          );
        })}
      </div>

      {canMarkReceived || (canVerifyDocument && onRequestDocumentVerify) ? (
        <div className="flex flex-col gap-2 border-t border-border-subtle/70 pt-2">
          {markOpen ? (
            <div className="flex flex-col gap-2">
              <Input
                value={referenceDraft}
                onChange={(event) => setReferenceDraft(event.target.value)}
                placeholder={t('workflow:tracker.referenceLabel', { ref: 'GISA / Verf 24 / ATU' })}
                aria-label={t('workflow:tracker.referenceLabel', { ref: '' })}
                data-testid={`step-ref-input-${stepId}`}
                className="h-9 min-h-11 md:min-h-9 bg-surface-card font-mono text-xs"
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={handleConfirmStep}
                  data-testid={`step-confirm-received-${stepId}`}
                >
                  <Check size={14} weight="bold" aria-hidden="true" />
                  {t('common:actions.confirm')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setMarkOpen(false)}
                >
                  {t('common:actions.cancel')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {canMarkReceived ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setReferenceDraft(stepState.waitMetadata?.referenceNumber ?? '');
                    setMarkOpen(true);
                  }}
                  data-testid={`step-mark-received-${stepId}`}
                >
                  <Check size={14} weight="bold" aria-hidden="true" />
                  {isWaiting
                    ? t('workflow:tracker.markReceived')
                    : t('workflow:tracker.markSubmitted')}
                </Button>
              ) : null}

              {canVerifyDocument ? (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid={`step-verify-doc-${stepId}`}
                    >
                      <Camera size={14} weight="bold" aria-hidden="true" />
                      {t('workflow:tracker.verifyDocumentCamera')}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-64 p-2">
                    <div className="flex flex-col gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        className="justify-start"
                        onClick={() => onRequestDocumentVerify?.(stepId, 'camera')}
                        data-testid={`step-verify-camera-${stepId}`}
                      >
                        <Camera size={14} weight="bold" aria-hidden="true" />
                        {t('workflow:tracker.verifyDocumentCamera')}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="justify-start"
                        onClick={() => onRequestDocumentVerify?.(stepId, 'screen')}
                        data-testid={`step-verify-screen-${stepId}`}
                      >
                        <Monitor size={14} weight="bold" aria-hidden="true" />
                        {t('workflow:tracker.verifyDocumentScreen')}
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
