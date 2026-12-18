import * as React from 'react';
import { ClockCounterClockwise, Lock, X } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { Alert, AlertDescription, AlertTitle, Badge, Button, cn } from '@/components/ui';
import {
  WORKFLOW_STEPS,
  getEinzelunternehmenRules,
  type WorkflowStepId,
} from '@/domain/einzelunternehmen';
import {
  formatCurrencyEur,
  type AppLocale,
  type WorkflowI18nKey,
} from '@/i18n';
import { hasPendingAuthoritiesReturnDelta, useWorkflowStore } from '@/stores';

export interface ReturnSessionDeltaBannerProps {
  readonly minElapsedMs?: number;
  readonly onOpenTracker?: () => void;
  readonly onDismiss?: () => void;
  readonly className?: string;
}

const MS_PER_DAY = 86_400_000;

function computeElapsedDays(startedAtIso: string, referenceAtIso: string): number {
  const startedMs = Date.parse(startedAtIso);
  const referenceMs = Date.parse(referenceAtIso);
  if (Number.isNaN(startedMs) || Number.isNaN(referenceMs)) {
    return 0;
  }
  return Math.max(0, Math.floor((referenceMs - startedMs) / MS_PER_DAY));
}

export function ReturnSessionDeltaBanner({
  minElapsedMs,
  onOpenTracker,
  onDismiss,
  className,
}: ReturnSessionDeltaBannerProps) {
  const { t: tWorkspace, i18n } = useTranslation('workspace');
  const { t: tWorkflow } = useTranslation('workflow');
  const { t: tCommon } = useTranslation('common');

  const { previousVisitAt, lastVisitedAt, steps, facts } = useWorkflowStore(
    useShallow((state) => ({
      previousVisitAt: state.previousVisitAt,
      lastVisitedAt: state.lastVisitedAt,
      steps: state.steps,
      facts: state.facts,
    })),
  );

  const [dismissedForVisit, setDismissedForVisit] = React.useState<string | null>(null);

  const shouldShow = hasPendingAuthoritiesReturnDelta(
    { previousVisitAt, lastVisitedAt, steps },
    minElapsedMs,
  );

  if (!shouldShow || (previousVisitAt !== null && dismissedForVisit === previousVisitAt)) {
    return null;
  }

  const locale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';
  const rules = getEinzelunternehmenRules(facts.rulesYear);
  const kleinbetragAmount = formatCurrencyEur(
    rules.thresholds.kleinbetragsrechnungGrossEur,
    locale,
  );

  const waitingSteps = WORKFLOW_STEPS.map((def) => steps[def.id]).filter(
    (step) => step.status === 'async_waiting' || step.status === 'blocked_waiting',
  );

  if (waitingSteps.length === 0) {
    return null;
  }

  const hasBlocked = waitingSteps.some((step) => step.status === 'blocked_waiting');
  const referenceAtIso = lastVisitedAt ?? new Date().toISOString();

  const handleDismiss = () => {
    setDismissedForVisit(previousVisitAt);
    onDismiss?.();
  };

  return (
    <Alert
      data-testid="return-delta-banner"
      variant={hasBlocked ? 'blocked' : 'async'}
      role="region"
      aria-label={tWorkspace('banners.returnSessionTitle')}
      className={cn(
        'flex-col items-stretch gap-2.5 rounded-none border-x-0 border-t-0 border-b px-4 py-3',
        className,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          {hasBlocked ? (
            <Lock size={20} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
          ) : (
            <ClockCounterClockwise
              size={20}
              weight="bold"
              className="mt-0.5 shrink-0"
              aria-hidden="true"
            />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <AlertTitle>{tWorkspace('banners.returnSessionTitle')}</AlertTitle>
            <AlertDescription
              className={
                hasBlocked ? 'text-status-blocked-fg' : 'text-status-async-wait-fg'
              }
            >
              {tWorkspace('banners.returnSessionBody', { count: waitingSteps.length })}
            </AlertDescription>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenTracker ? (
            <Button
              data-testid="return-delta-open-tracker"
              variant="outline"
              size="sm"
              onClick={onOpenTracker}
            >
              {tWorkspace('banners.returnSessionOpenTracker')}
            </Button>
          ) : null}

          <Button
            data-testid="return-delta-dismiss"
            variant="ghost"
            size="sm"
            onClick={handleDismiss}
            aria-label={tWorkspace('banners.returnSessionDismiss')}
            className={
              hasBlocked
                ? 'text-status-blocked-fg hover:bg-status-blocked-fg/10'
                : 'text-status-async-wait-fg hover:bg-status-async-wait-fg/10'
            }
          >
            <X size={16} weight="bold" aria-hidden="true" />
            <span>{tWorkspace('banners.returnSessionDismiss')}</span>
          </Button>
        </div>
      </div>

      <ul className="divide-y divide-current/15 pl-7">
        {waitingSteps.map((step) => {
          const wait = step.waitMetadata;
          const startedAtIso = wait?.startedAt ?? step.updatedAt;
          const elapsedDays = computeElapsedDays(startedAtIso, referenceAtIso);
          const minDays = wait?.expectedMinDays ?? 1;
          const maxDays = wait?.expectedMaxDays ?? 14;
          const isOverdue = elapsedDays > maxDays;

          const stepTitleKey = `steps.${step.stepId}.title` as WorkflowI18nKey;
          const statusKey = `statuses.${step.status}` as WorkflowI18nKey;
          const authorityName = wait
            ? tWorkflow(`authorities.${wait.authority}` as WorkflowI18nKey)
            : null;
          const docExpected = wait?.documentExpectedKey
            ? tWorkflow(wait.documentExpectedKey as WorkflowI18nKey)
            : null;
          const blocksScope =
            wait?.blocksScopeKey && step.status === 'blocked_waiting'
              ? tWorkflow(wait.blocksScopeKey as WorkflowI18nKey, {
                  amount: kleinbetragAmount,
                })
              : null;

          return (
            <li
              key={step.stepId}
              data-testid={`return-delta-item-${step.stepId satisfies WorkflowStepId}`}
              className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-xs"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Badge variant={step.status === 'blocked_waiting' ? 'blocked' : 'async'}>
                  {tWorkflow(statusKey)}
                </Badge>
                <span className="font-semibold de-compound-wrap">
                  {tWorkflow(stepTitleKey)}
                </span>
                {authorityName ? (
                  <span className="opacity-90">({authorityName})</span>
                ) : null}
                {docExpected ? (
                  <span className="opacity-90 de-compound-wrap">{docExpected}</span>
                ) : null}
                {blocksScope ? (
                  <span className="font-medium de-compound-wrap">{blocksScope}</span>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
                <span>
                  {tCommon('time.elapsedOfRange', {
                    elapsed: elapsedDays,
                    min: minDays,
                    max: maxDays,
                  })}
                </span>
                {isOverdue ? (
                  <Badge variant="blocked" className="font-mono tabular-nums">
                    {tCommon('time.overdueDays', { count: elapsedDays - maxDays })}
                  </Badge>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </Alert>
  );
}
