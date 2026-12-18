import { useState } from 'react';
import { CaretDown, CaretRight } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Badge, cn } from '@/components/ui';
import type { WorkflowStepRuntimeState } from '@/contracts/workflow';
import {
  WORKFLOW_PHASES,
  type WorkflowPhaseId,
  type WorkflowStepId,
} from '@/domain/einzelunternehmen';
import { useWorkflowStore } from '@/stores/workflowStore';
import { STEP_STATUS_META, getStatusI18nKey } from './workflow-helpers';
import { WorkflowStepRow } from './WorkflowStepRow';

export interface PhaseAccordionListProps {
  readonly onMarkStepReceived?: (stepId: WorkflowStepId, referenceNumber?: string) => void;
  readonly onRequestDocumentVerify?: (
    stepId: WorkflowStepId,
    source: 'camera' | 'screen',
  ) => void;
  readonly nowMs?: number;
  readonly defaultOpenPhases?: readonly WorkflowPhaseId[];
  readonly className?: string;
}

function resolvePhaseSummaryStatus(
  phaseStepIds: readonly WorkflowStepId[],
  steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>,
) {
  const states = phaseStepIds.map((id) => steps[id].status);
  if (states.includes('blocked_waiting')) return 'blocked_waiting' as const;
  if (states.includes('active')) return 'active' as const;
  if (states.includes('async_waiting')) return 'async_waiting' as const;
  if (states.includes('action_required')) return 'action_required' as const;
  const activeCount = states.filter(
    (s) => s !== 'skipped_by_branch' && s !== 'optional_inactive',
  ).length;
  if (activeCount > 0 && states.every((s) => s === 'completed' || s === 'skipped_by_branch' || s === 'optional_inactive')) {
    return 'completed' as const;
  }
  if (states.every((s) => s === 'skipped_by_branch')) return 'skipped_by_branch' as const;
  return 'optional_inactive' as const;
}

export function PhaseAccordionList({
  onMarkStepReceived,
  onRequestDocumentVerify,
  nowMs,
  defaultOpenPhases,
  className,
}: PhaseAccordionListProps) {
  const { t } = useTranslation(['workflow']);
  const steps = useWorkflowStore((state) => state.steps);
  const activeStepId = useWorkflowStore((state) => state.activeStepId);

  const [openPhases, setOpenPhases] = useState<ReadonlySet<WorkflowPhaseId>>(() => {
    if (defaultOpenPhases) {
      return new Set(defaultOpenPhases);
    }
    const initial = new Set<WorkflowPhaseId>();
    for (const phase of WORKFLOW_PHASES) {
      const hasInteresting = phase.stepIds.some((stepId) => {
        const status = steps[stepId].status;
        return (
          stepId === activeStepId ||
          status === 'active' ||
          status === 'blocked_waiting' ||
          status === 'async_waiting'
        );
      });
      if (hasInteresting || phase.id === 0 || phase.id === 1) {
        initial.add(phase.id);
      }
    }
    return initial;
  });

  const togglePhase = (phaseId: WorkflowPhaseId) => {
    setOpenPhases((prev) => {
      const next = new Set(prev);
      if (next.has(phaseId)) {
        next.delete(phaseId);
      } else {
        next.add(phaseId);
      }
      return next;
    });
  };

  return (
    <div className={cn('flex flex-col gap-2.5', className)} data-testid="phase-accordion-list">
      {WORKFLOW_PHASES.map((phase) => {
        const isOpen = openPhases.has(phase.id);
        let completed = 0;
        let total = 0;
        for (const stepId of phase.stepIds) {
          const status = steps[stepId].status;
          if (status === 'skipped_by_branch' || status === 'optional_inactive') {
            continue;
          }
          total += 1;
          if (status === 'completed') {
            completed += 1;
          }
        }

        const summaryStatus = resolvePhaseSummaryStatus(phase.stepIds, steps);
        const visual = STEP_STATUS_META[summaryStatus];
        const statusKey = getStatusI18nKey(summaryStatus);

        return (
          <section
            key={phase.id}
            data-testid={`workflow-phase-${phase.id}`}
            className="rounded-[10px] border border-border-subtle bg-surface-card"
          >
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={`phase-panel-${phase.id}`}
              onClick={() => togglePhase(phase.id)}
              data-testid={`workflow-phase-toggle-${phase.id}`}
              className="flex min-h-11 w-full items-start justify-between gap-2.5 rounded-[10px] px-3 py-2.5 text-left transition-colors duration-150 hover:bg-surface-rail/70"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <span className="mt-0.5 inline-flex shrink-0 items-center rounded-[6px] border border-border-subtle bg-surface-rail px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-text-primary">
                  {t(`workflow:${phase.indexKey}`)}
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-semibold leading-snug text-text-primary de-compound-wrap">
                    {t(`workflow:${phase.titleKey}`)}
                  </h3>
                  <p className="mt-0.5 text-xs leading-snug text-text-secondary de-compound-wrap">
                    {t(`workflow:tracker.phaseProgress`, { completed, total })}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                <Badge variant={visual.badgeVariant}>{t(`workflow:${statusKey}`)}</Badge>
                {isOpen ? (
                  <CaretDown size={15} weight="bold" className="text-text-secondary" aria-hidden="true" />
                ) : (
                  <CaretRight size={15} weight="bold" className="text-text-secondary" aria-hidden="true" />
                )}
              </div>
            </button>

            {isOpen ? (
              <div
                id={`phase-panel-${phase.id}`}
                className="flex flex-col gap-2.5 border-t border-border-subtle px-3 py-3"
              >
                <p className="text-xs leading-relaxed text-text-secondary de-compound-wrap">
                  {t(`workflow:${phase.summaryKey}`)}
                </p>
                {phase.stepIds.map((stepId) => (
                  <WorkflowStepRow
                    key={stepId}
                    stepId={stepId}
                    onMarkStepReceived={onMarkStepReceived}
                    onRequestDocumentVerify={onRequestDocumentVerify}
                    nowMs={nowMs}
                  />
                ))}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
