import { useEffect, useMemo, useRef, useState } from 'react';
import {
  useConnectionContext,
  useConnectionStatus,
  useIdleWarningState,
  useSessionActorRef,
} from '@/machines';
import { useTranscriptStore, useWorkflowStore } from '@/stores';
import { ErrorRecoveryDialog } from './ErrorRecoveryDialog';
import { IdleCountdownModal } from './IdleCountdownModal';
import {
  isPermissionErrorCode,
  PermissionPreflightModal,
} from './PermissionPreflightModal';
import { ReconnectBanner } from './ReconnectBanner';
import {
  SessionSummaryModal,
  type SessionSummaryReason,
} from './SessionSummaryModal';

export interface SessionModalsHostProps {
  readonly summaryOpen?: boolean;
  readonly onSummaryOpenChange?: (open: boolean) => void;
  readonly summaryReason?: SessionSummaryReason;
  readonly onStartNewSession?: () => void;
  readonly onExportPlan?: () => void;
  readonly bannerClassName?: string;
}

export function SessionModalsHost({
  summaryOpen,
  onSummaryOpenChange,
  summaryReason = 'user_ended',
  onStartNewSession,
  onExportPlan,
  bannerClassName,
}: SessionModalsHostProps) {
  const sessionActor = useSessionActorRef();
  const status = useConnectionStatus();
  const connectionContext = useConnectionContext();
  const idleWarning = useIdleWarningState();

  const steps = useWorkflowStore((state) => state.steps);
  const activeDeadlines = useWorkflowStore(
    (state) => state.legalStatus.activeDeadlines,
  );
  const transcriptMessageCount = useTranscriptStore(
    (state) => state.orderedIds.length,
  );

  const [autoSummaryOpen, setAutoSummaryOpen] = useState(false);
  const hadLiveSessionRef = useRef(false);

  useEffect(() => {
    if (status === 'connected') {
      hadLiveSessionRef.current = true;
      setAutoSummaryOpen(false);
      return;
    }

    if (
      status === 'requestingPermissions' ||
      status === 'fetchingToken' ||
      status === 'connecting'
    ) {
      setAutoSummaryOpen(false);
      return;
    }

    if (status === 'error') {
      hadLiveSessionRef.current = false;
      setAutoSummaryOpen(false);
      return;
    }

    if (status === 'disconnected' && hadLiveSessionRef.current) {
      hadLiveSessionRef.current = false;
      if (summaryOpen === undefined) {
        setAutoSummaryOpen(true);
      }
    }
  }, [status, summaryOpen]);

  const workflowCounts = useMemo(() => {
    const stepValues = Object.values(steps);
    let completed = 0;
    let asyncWaiting = 0;
    let blockedWaiting = 0;
    for (const step of stepValues) {
      if (step.status === 'completed') {
        completed += 1;
      } else if (step.status === 'async_waiting') {
        asyncWaiting += 1;
      } else if (step.status === 'blocked_waiting') {
        blockedWaiting += 1;
      }
    }
    return {
      completed,
      total: stepValues.length,
      asyncWaiting,
      blockedWaiting,
    };
  }, [steps]);

  const lastError = connectionContext.lastError;
  const permissionErrorActive =
    status === 'error' && isPermissionErrorCode(lastError?.code);
  const showPermissionModal =
    status === 'requestingPermissions' || permissionErrorActive;

  const showNonPermissionErrorDialog =
    status === 'error' && !isPermissionErrorCode(lastError?.code);

  const showIdleModal =
    status === 'connected' && (idleWarning.isWarning || idleWarning.isExtending);

  const showReconnectBanner =
    status === 'reconnecting' ||
    ((status === 'fetchingToken' || status === 'connecting') &&
      connectionContext.reconnectAttempt > 0);

  const resolvedSummaryOpen =
    summaryOpen !== undefined ? summaryOpen : autoSummaryOpen;

  const handleSummaryOpenChange = (nextOpen: boolean) => {
    if (summaryOpen === undefined) {
      setAutoSummaryOpen(nextOpen);
    }
    onSummaryOpenChange?.(nextOpen);
  };

  const handlePermissionRetry = () => {
    if (lastError && !lastError.recoverable) {
      sessionActor.send({ type: 'RESET' });
      sessionActor.send({
        type: 'START_SESSION',
        requestedModalities: connectionContext.requestedModalities,
        locale: connectionContext.locale,
      });
      return;
    }
    sessionActor.send({ type: 'RETRY_NOW' });
  };

  const handleErrorRetry = () => {
    if (lastError && !lastError.recoverable) {
      sessionActor.send({ type: 'RESET' });
      sessionActor.send({
        type: 'START_SESSION',
        requestedModalities: connectionContext.requestedModalities,
        locale: connectionContext.locale,
      });
      return;
    }
    sessionActor.send({ type: 'RETRY_NOW' });
  };

  const handleStartNewSession = () => {
    handleSummaryOpenChange(false);
    if (onStartNewSession) {
      onStartNewSession();
      return;
    }
    sessionActor.send({
      type: 'START_SESSION',
      requestedModalities: connectionContext.requestedModalities,
      locale: connectionContext.locale,
    });
  };

  return (
    <>
      <ReconnectBanner
        open={showReconnectBanner}
        attempt={connectionContext.reconnectAttempt + 1}
        maxAttempts={connectionContext.maxReconnectAttempts}
        isAttemptInFlight={status !== 'reconnecting'}
        onRetryNow={() => sessionActor.send({ type: 'RETRY_NOW' })}
        onEndSession={() =>
          sessionActor.send({ type: 'END_SESSION', reason: 'user_ended' })
        }
        className={bannerClassName}
      />

      <PermissionPreflightModal
        open={showPermissionModal}
        mode={permissionErrorActive ? 'error' : 'requesting'}
        errorCode={
          isPermissionErrorCode(lastError?.code)
            ? lastError.code
            : 'PERMISSION_DENIED'
        }
        onRetry={handlePermissionRetry}
        onContinueTextOnly={() => sessionActor.send({ type: 'CONTINUE_TEXT_ONLY' })}
        onDismiss={() =>
          sessionActor.send({ type: 'END_SESSION', reason: 'user_ended' })
        }
      />

      <IdleCountdownModal
        open={showIdleModal}
        secondsRemaining={idleWarning.secondsRemaining ?? 0}
        isExtending={idleWarning.isExtending}
        extendError={idleWarning.extendError}
        onExtendSession={() => sessionActor.send({ type: 'EXTEND_SESSION' })}
        onEndSession={() =>
          sessionActor.send({ type: 'END_SESSION', reason: 'user_ended' })
        }
      />

      <ErrorRecoveryDialog
        open={showNonPermissionErrorDialog}
        error={lastError}
        canContinueTextOnly={lastError?.code !== 'SERVER_SHUTDOWN'}
        onRetry={handleErrorRetry}
        onContinueTextOnly={() => sessionActor.send({ type: 'CONTINUE_TEXT_ONLY' })}
        onReset={() => sessionActor.send({ type: 'RESET' })}
      />

      <SessionSummaryModal
        open={resolvedSummaryOpen}
        onOpenChange={handleSummaryOpenChange}
        reason={summaryReason}
        completedStepsCount={workflowCounts.completed}
        totalStepsCount={workflowCounts.total}
        asyncWaitCount={workflowCounts.asyncWaiting}
        blockedWaitCount={workflowCounts.blockedWaiting}
        transcriptMessageCount={transcriptMessageCount}
        activeDeadlines={activeDeadlines}
        onStartNewSession={handleStartNewSession}
        onExportPlan={onExportPlan}
      />
    </>
  );
}
