import { useState } from 'react';
import {
  Camera,
  Check,
  Clock,
  Lock,
  Monitor,
  ShieldWarning,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, Input, cn } from '@/components/ui';
import type { WorkflowStepRuntimeState } from '@/contracts/workflow';
import {
  WORKFLOW_STEPS,
  WORKFLOW_STEP_DEFINITIONS,
  type WorkflowStepId,
} from '@/domain/einzelunternehmen';
import { formatDays, type AppLocale } from '@/i18n';
import type { WorkflowI18nKey } from '@/i18n/keys';
import { useWorkflowStore } from '@/stores/workflowStore';
import {
  computeElapsedDays,
  getAuthorityI18nKey,
  getWaitScopeInterpolation,
  isWaitOverdue,
} from './workflow-helpers';

export interface PendingAuthoritiesTrayProps {
  readonly onMarkStepReceived?: (stepId: WorkflowStepId, referenceNumber?: string) => void;
  readonly onRequestDocumentVerify?: (
    stepId: WorkflowStepId,
    source: 'camera' | 'screen',
  ) => void;
  readonly nowMs?: number;
  readonly className?: string;
}

export function PendingAuthoritiesTray({
  onMarkStepReceived,
  onRequestDocumentVerify,
  nowMs,
  className,
}: PendingAuthoritiesTrayProps) {
  const { t, i18n } = useTranslation(['workflow', 'common', 'legal']);
  const locale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';

  const steps = useWorkflowStore((state) => state.steps);
  const applyOptimisticStepAcknowledge = useWorkflowStore(
    (state) => state.applyOptimisticStepAcknowledge,
  );

  const [editingStepId, setEditingStepId] = useState<WorkflowStepId | null>(null);
  const [refDraft, setRefDraft] = useState('');

  const pendingSteps: WorkflowStepRuntimeState[] = WORKFLOW_STEPS.map(
    (def) => steps[def.id],
  ).filter(
    (step) => step.status === 'blocked_waiting' || step.status === 'async_waiting',
  );

  // Pin blocking WAIT_FOR procedures ahead of non-blocking ASYNC_WAIT items.
  const orderedPending = [...pendingSteps].sort((a, b) => {
    if (a.status === b.status) return 0;
    return a.status === 'blocked_waiting' ? -1 : 1;
  });

  const handleConfirmReceived = (stepId: WorkflowStepId) => {
    const trimmedRef = refDraft.trim() || undefined;
    if (onMarkStepReceived) {
      onMarkStepReceived(stepId, trimmedRef);
    } else {
      applyOptimisticStepAcknowledge({
        stepId,
        targetStatus: 'completed',
        referenceNumber: trimmedRef,
      });
    }
    setEditingStepId(null);
    setRefDraft('');
  };

  const openMarkForm = (step: WorkflowStepRuntimeState) => {
    setEditingStepId(step.stepId);
    setRefDraft(step.waitMetadata?.referenceNumber ?? '');
  };

  return (
    <section
      data-testid="pending-authorities-tray"
      aria-label={t('workflow:tracker.pendingAuthoritiesTitle', {
        count: orderedPending.length,
      })}
      className={cn(
        'flex flex-col gap-2.5 border-b border-border-subtle pb-3',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-text-primary de-compound-wrap">
          {t('workflow:tracker.pendingAuthoritiesTitle', {
            count: orderedPending.length,
          })}
        </h2>
        <span className="font-mono text-xs tabular-nums text-text-secondary">
          {orderedPending.length}
        </span>
      </div>

      {orderedPending.length === 0 ? (
        <p className="text-xs leading-relaxed text-text-secondary de-compound-wrap">
          {t('workflow:tracker.pendingAuthoritiesEmpty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {orderedPending.map((step) => {
            const def = WORKFLOW_STEP_DEFINITIONS[step.stepId];
            const waitMeta = step.waitMetadata;
            const isBlocking = step.status === 'blocked_waiting' || waitMeta?.blocking === true;
            const elapsedDays = waitMeta
              ? computeElapsedDays(waitMeta.startedAt, nowMs)
              : 1;
            const overdue = waitMeta ? isWaitOverdue(waitMeta, elapsedDays) : false;
            const overdueCount =
              waitMeta && overdue ? Math.max(1, elapsedDays - waitMeta.expectedMaxDays) : 0;

            const authorityKey = getAuthorityI18nKey(waitMeta?.authority ?? def.authority);
            const scopeKey = waitMeta?.blocksScopeKey;
            const scopeParams = getWaitScopeInterpolation(scopeKey, locale);
            const isEditing = editingStepId === step.stepId;

            return (
              <li
                key={step.stepId}
                data-testid={`pending-authority-${step.stepId}`}
                data-wait-kind={isBlocking ? 'wait_for' : 'async_wait'}
                className={cn(
                  'flex flex-col gap-2 rounded-[10px] border p-3',
                  isBlocking
                    ? 'border-status-blocked-fg/50 bg-status-blocked-bg'
                    : 'border-status-async-wait-fg/40 bg-status-async-wait-bg',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2">
                    {isBlocking ? (
                      <Lock
                        size={17}
                        weight="bold"
                        className="mt-0.5 shrink-0 text-status-blocked-fg"
                        aria-hidden="true"
                      />
                    ) : (
                      <Clock
                        size={17}
                        weight="bold"
                        className="mt-0.5 shrink-0 text-status-async-wait-fg"
                        aria-hidden="true"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p
                        className={cn(
                          'text-sm font-semibold leading-snug de-compound-wrap',
                          isBlocking ? 'text-status-blocked-fg' : 'text-status-async-wait-fg',
                        )}
                      >
                        {t(`workflow:${def.titleKey}`)}
                      </p>
                      <p
                        className={cn(
                          'mt-0.5 text-xs leading-snug de-compound-wrap',
                          isBlocking ? 'text-status-blocked-fg' : 'text-status-async-wait-fg',
                        )}
                      >
                        {t(`workflow:${authorityKey}`)}
                      </p>
                    </div>
                  </div>
                  <Badge variant={isBlocking ? 'blocked' : 'async'} className="shrink-0">
                    {isBlocking
                      ? t('workflow:tracker.blockingBadge')
                      : t('workflow:tracker.nonBlockingBadge')}
                  </Badge>
                </div>

                {waitMeta ? (
                  <div className="flex flex-col gap-1 text-xs leading-relaxed">
                    <p
                      className={cn(
                        'de-compound-wrap font-medium',
                        isBlocking ? 'text-status-blocked-fg' : 'text-status-async-wait-fg',
                      )}
                    >
                      {t(`workflow:${waitMeta.documentExpectedKey as WorkflowI18nKey}`)}
                    </p>

                    <div className="flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums">
                      <span
                        className={
                          isBlocking ? 'text-status-blocked-fg' : 'text-status-async-wait-fg'
                        }
                      >
                        {t('common:time.elapsedOfRange', {
                          elapsed: elapsedDays,
                          min: waitMeta.expectedMinDays,
                          max: waitMeta.expectedMaxDays,
                        })}
                      </span>
                      <span
                        className={
                          isBlocking ? 'text-status-blocked-fg' : 'text-status-async-wait-fg'
                        }
                      >
                        ({formatDays(elapsedDays, locale)})
                      </span>
                    </div>

                    {scopeKey ? (
                      <p
                        className={cn(
                          'de-compound-wrap',
                          isBlocking ? 'text-status-blocked-fg' : 'text-status-async-wait-fg',
                        )}
                      >
                        {t(`workflow:${scopeKey as WorkflowI18nKey}`, scopeParams)}
                      </p>
                    ) : null}

                    {waitMeta.referenceNumber ? (
                      <p
                        className={cn(
                          'font-mono text-xs tabular-nums',
                          isBlocking ? 'text-status-blocked-fg' : 'text-status-async-wait-fg',
                        )}
                      >
                        {t('workflow:tracker.referenceLabel', {
                          ref: waitMeta.referenceNumber,
                        })}
                      </p>
                    ) : null}

                    {overdue ? (
                      <div className="mt-0.5 flex items-start gap-1.5 rounded-[6px] bg-surface-card/90 px-2.5 py-1.5 text-xs text-status-blocked-fg">
                        <ShieldWarning size={15} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
                        <div className="flex flex-col gap-0.5">
                          <span className="font-mono font-semibold tabular-nums">
                            {t('common:time.overdueDays', { count: overdueCount })}
                          </span>
                          <span className="text-text-primary de-compound-wrap">
                            {t('legal:noBindingTaxLegalAdvice')}
                          </span>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {isEditing ? (
                  <div className="flex flex-col gap-2 pt-1">
                    <Input
                      value={refDraft}
                      onChange={(event) => setRefDraft(event.target.value)}
                      placeholder={t('workflow:tracker.referenceLabel', { ref: 'GISA / ATU' })}
                      aria-label={t('workflow:tracker.referenceLabel', { ref: '' })}
                      className="h-9 min-h-11 md:min-h-9 bg-surface-card font-mono text-xs"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => handleConfirmReceived(step.stepId)}
                        data-testid={`tray-confirm-received-${step.stepId}`}
                      >
                        <Check size={14} weight="bold" aria-hidden="true" />
                        {t('common:actions.confirm')}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setEditingStepId(null);
                          setRefDraft('');
                        }}
                        className="bg-surface-card"
                      >
                        {t('common:actions.cancel')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => openMarkForm(step)}
                      data-testid={`tray-mark-received-${step.stepId}`}
                      className="bg-surface-card"
                    >
                      <Check size={14} weight="bold" aria-hidden="true" />
                      {t('workflow:tracker.markReceived')}
                    </Button>
                    {onRequestDocumentVerify ? (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => onRequestDocumentVerify(step.stepId, 'camera')}
                          data-testid={`tray-verify-camera-${step.stepId}`}
                          className="bg-surface-card"
                        >
                          <Camera size={14} weight="bold" aria-hidden="true" />
                          {t('workflow:tracker.verifyDocumentCamera')}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => onRequestDocumentVerify(step.stepId, 'screen')}
                          data-testid={`tray-verify-screen-${step.stepId}`}
                          className="bg-surface-card"
                        >
                          <Monitor size={14} weight="bold" aria-hidden="true" />
                          {t('workflow:tracker.verifyDocumentScreen')}
                        </Button>
                      </>
                    ) : null}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
