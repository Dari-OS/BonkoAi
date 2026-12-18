import { CalendarPlus, SlidersHorizontal } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, cn } from '@/components/ui';
import {
  AT_EINZELUNTERNEHMEN_2026_RULES,
  WORKFLOW_STEP_IDS,
  type WorkflowStepId,
} from '@/domain/einzelunternehmen';
import type { AppLocale } from '@/i18n';
import {
  useConnectionStatus,
  useSessionActorRef,
} from '@/machines/SessionMachineContext';
import { useUiStore } from '@/stores/uiStore';
import { useWorkflowStore } from '@/stores/workflowStore';
import { LegalDisclaimerFooter } from './LegalDisclaimerFooter';
import { PendingAuthoritiesTray } from './PendingAuthoritiesTray';
import { PhaseAccordionList } from './PhaseAccordionList';
import { createWorkflowIcsSummaryMap, downloadIcsFile } from './download-ics';

export interface ProcessTrackerRailProps {
  readonly onRequestDocumentVerify?: (
    stepId: WorkflowStepId,
    source: 'camera' | 'screen',
  ) => void;
  readonly onMarkStepReceived?: (stepId: WorkflowStepId, referenceNumber?: string) => void;
  readonly onOpenCaseProfile?: () => void;
  readonly onIcsExported?: (icsContent: string) => void;
  readonly useSessionContext?: boolean;
  readonly nowMs?: number;
  readonly className?: string;
}

function ConnectedSessionTrackerRail({
  onRequestDocumentVerify,
  onMarkStepReceived,
  onOpenCaseProfile,
  onIcsExported,
  nowMs,
  className,
}: ProcessTrackerRailProps) {
  const sessionActor = useSessionActorRef();
  const connectionStatus = useConnectionStatus();
  const isConnected = connectionStatus === 'connected';
  const applyOptimisticStepAcknowledge = useWorkflowStore(
    (state) => state.applyOptimisticStepAcknowledge,
  );

  const handleMarkReceived = (stepId: WorkflowStepId, referenceNumber?: string) => {
    if (onMarkStepReceived) {
      onMarkStepReceived(stepId, referenceNumber);
      return;
    }
    const submittedAt = new Date().toISOString();
    const intent = applyOptimisticStepAcknowledge({
      stepId,
      targetStatus: 'completed',
      referenceNumber,
      submittedAt,
    });
    if (isConnected) {
      sessionActor.send({
        type: 'SEND_CONTROL',
        control: {
          type: 'workflow.step_acknowledge',
          payload: {
            mutationId: intent.mutationId,
            baseVersion: intent.baseVersion,
            stepId: intent.stepId,
            targetStatus: intent.targetStatus,
            ...(intent.referenceNumber !== undefined
              ? { referenceNumber: intent.referenceNumber }
              : {}),
            ...(intent.submittedAt !== undefined ? { submittedAt: intent.submittedAt } : {}),
          },
        },
      });
    }
  };

  const handleVerifyDoc = (stepId: WorkflowStepId, source: 'camera' | 'screen') => {
    if (onRequestDocumentVerify) {
      onRequestDocumentVerify(stepId, source);
      return;
    }
    if (isConnected) {
      sessionActor.send({
        type: 'SEND_CONTROL',
        control: {
          type: 'workflow.verify_document_intent',
          payload: { stepId, source },
        },
      });
    }
  };

  return (
    <BaseProcessTrackerRail
      onMarkStepReceived={handleMarkReceived}
      onRequestDocumentVerify={handleVerifyDoc}
      onOpenCaseProfile={onOpenCaseProfile}
      onIcsExported={onIcsExported}
      nowMs={nowMs}
      className={className}
    />
  );
}

function BaseProcessTrackerRail({
  onRequestDocumentVerify,
  onMarkStepReceived,
  onOpenCaseProfile,
  onIcsExported,
  nowMs,
  className,
}: ProcessTrackerRailProps) {
  const { t, i18n } = useTranslation(['workflow', 'workspace', 'common']);
  const locale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';

  const steps = useWorkflowStore((state) => state.steps);
  const activeDeadlines = useWorkflowStore((state) => state.legalStatus.activeDeadlines);
  const applyOptimisticStepAcknowledge = useWorkflowStore(
    (state) => state.applyOptimisticStepAcknowledge,
  );
  const setCaseProfileOpen = useUiStore((state) => state.setCaseProfileOpen);

  let completedSteps = 0;
  let totalSteps = 0;
  for (const stepId of WORKFLOW_STEP_IDS) {
    const status = steps[stepId].status;
    if (status === 'skipped_by_branch' || status === 'optional_inactive') {
      continue;
    }
    totalSteps += 1;
    if (status === 'completed') {
      completedSteps += 1;
    }
  }

  const handleMarkReceived = (stepId: WorkflowStepId, referenceNumber?: string) => {
    if (onMarkStepReceived) {
      onMarkStepReceived(stepId, referenceNumber);
      return;
    }
    applyOptimisticStepAcknowledge({
      stepId,
      targetStatus: 'completed',
      referenceNumber,
    });
  };

  const handleExportIcs = () => {
    const summaryLabels = createWorkflowIcsSummaryMap(
      AT_EINZELUNTERNEHMEN_2026_RULES,
      {
        svsSummary: t('workflow:deadlines.svs1m'),
        finanzamtSummary: t('workflow:deadlines.finanzamtVerf241m'),
      },
    );
    const icsContent = downloadIcsFile({
      deadlines: activeDeadlines,
      locale,
      calendarName: t('workflow:tracker.title'),
      summaryLabels,
      alarmDescription: t('workspace:caseProfile.exportCalendarDescription'),
    });
    onIcsExported?.(icsContent);
  };

  const handleOpenProfile = () => {
    if (onOpenCaseProfile) {
      onOpenCaseProfile();
    } else {
      setCaseProfileOpen(true);
    }
  };

  return (
    <aside
      data-testid="process-tracker"
      aria-label={t('workflow:tracker.title')}
      className={cn(
        'flex flex-col gap-3.5 text-text-primary',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold leading-snug text-text-primary de-compound-wrap">
            {t('workflow:tracker.title')}
          </h2>
          <p className="font-mono text-xs tabular-nums text-text-secondary">
            {t('workflow:tracker.phaseProgress', {
              completed: completedSteps,
              total: totalSteps,
            })}
          </p>
        </div>

        <Button
          size="sm"
          variant="outline"
          onClick={handleOpenProfile}
          data-testid="tracker-case-profile-btn"
          className="border-border-subtle bg-surface-canvas"
        >
          <SlidersHorizontal size={14} weight="regular" aria-hidden="true" />
          {t('workspace:topBar.caseProfileButton')}
        </Button>
      </div>

      <PendingAuthoritiesTray
        onMarkStepReceived={handleMarkReceived}
        onRequestDocumentVerify={onRequestDocumentVerify}
        nowMs={nowMs}
      />

      <PhaseAccordionList
        onMarkStepReceived={handleMarkReceived}
        onRequestDocumentVerify={onRequestDocumentVerify}
        nowMs={nowMs}
      />

      <div className="flex flex-col gap-2 rounded-xl border border-border-subtle/85 bg-surface-canvas p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-text-primary de-compound-wrap">
            {t('workspace:caseProfile.exportCalendarIcs')}
          </span>
          <Badge variant="accent" className="font-mono tabular-nums">
            {activeDeadlines.length}
          </Badge>
        </div>
        <p className="text-xs leading-relaxed text-text-secondary de-compound-wrap">
          {t('workspace:caseProfile.exportCalendarDescription')}
        </p>
        <Button
          size="sm"
          variant="outline"
          onClick={handleExportIcs}
          data-testid="ics-export-btn"
          className="justify-center border-border-subtle bg-surface-canvas"
        >
          <CalendarPlus size={15} weight="bold" aria-hidden="true" />
          {t('workspace:caseProfile.exportCalendarIcs')}
        </Button>
      </div>

      <LegalDisclaimerFooter />
    </aside>
  );
}

export function ProcessTrackerRail(props: ProcessTrackerRailProps) {
  if (props.useSessionContext === false) {
    return <BaseProcessTrackerRail {...props} />;
  }
  return <ConnectedSessionTrackerRail {...props} />;
}
