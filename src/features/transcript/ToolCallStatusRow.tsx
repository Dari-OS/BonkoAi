import * as React from 'react';
import {
  ArrowCounterClockwise,
  Check,
  CheckCircle,
  CircleNotch,
  WarningCircle,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { ClientControlEnvelopeInput } from '@/machines/sessionSystemMachine';
import type { ToolCallBadge } from '@/contracts/transcript';
import type { EinzelunternehmenFacts } from '@/domain/einzelunternehmen/types';
import { useWorkflowStore } from '@/stores/workflowStore';
import { Badge, Button, cn } from '@/components/ui';

export type SendTranscriptControlFn = (control: ClientControlEnvelopeInput) => void;

export interface ToolCallStatusRowProps {
  readonly toolCall: ToolCallBadge;
  readonly isConnected?: boolean;
  readonly onSendControl?: SendTranscriptControlFn;
  readonly onUndo?: (
    toolCall: ToolCallBadge,
    mutationId: string,
    reverted: boolean,
  ) => void;
  readonly className?: string;
}

const KNOWN_TOOL_NAMES = new Set([
  'update_workflow_facts',
  'update_workflow_step',
  'lookup_gisa_trade',
  'check_kleinunternehmer_rule',
  'analyze_shared_screen',
  'verify_authority_document',
]);

function createUndoRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `undo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function ToolCallStatusRow({
  toolCall,
  isConnected = false,
  onSendControl,
  onUndo,
  className,
}: ToolCallStatusRowProps) {
  const { t } = useTranslation(['workspace', 'workflow', 'common']);
  const [isUndone, setIsUndone] = React.useState(false);

  const toolLabel = React.useMemo(() => {
    if (KNOWN_TOOL_NAMES.has(toolCall.toolName)) {
      return t(
        `workspace:tools.names.${toolCall.toolName as
          | 'update_workflow_facts'
          | 'update_workflow_step'
          | 'lookup_gisa_trade'
          | 'check_kleinunternehmer_rule'
          | 'analyze_shared_screen'
          | 'verify_authority_document'}`,
      );
    }
    return t('workspace:tools.names.fallback', { toolName: toolCall.toolName });
  }, [t, toolCall.toolName]);

  const affectedStepsLabel = React.useMemo(() => {
    if (!toolCall.affectedStepIds || toolCall.affectedStepIds.length === 0) {
      return null;
    }
    const stepTitles = toolCall.affectedStepIds.map((stepId) =>
      t(`workflow:steps.${stepId}.title`),
    );
    return t('workspace:tools.affectedSteps', { steps: stepTitles.join(', ') });
  }, [t, toolCall.affectedStepIds]);

  const statusBadge = React.useMemo(() => {
    if (isUndone) {
      return {
        variant: 'neutral' as const,
        label: t('workspace:tools.undoneLabel'),
      };
    }
    switch (toolCall.status) {
      case 'running':
        return {
          variant: 'accent' as const,
          label: t('workspace:tools.statusRunning'),
        };
      case 'succeeded':
        return {
          variant: 'allowed' as const,
          label: t('workspace:tools.statusSucceeded'),
        };
      case 'failed':
        return {
          variant: 'blocked' as const,
          label: t('workspace:tools.statusFailed'),
        };
    }
  }, [isUndone, t, toolCall.status]);

  const handleUndo = React.useCallback(() => {
    const undoMutationId = toolCall.undoMutationId;
    if (!undoMutationId || isUndone) {
      return;
    }

    const beforeState = useWorkflowStore.getState();
    const historyEntry = beforeState.mutationHistory.find(
      (entry) => entry.mutationId === undoMutationId,
    );
    const baseVersion = beforeState.version;

    const reverted = beforeState.revertByMutationId(undoMutationId);

    if (reverted && isConnected && onSendControl) {
      const afterState = useWorkflowStore.getState();
      if (historyEntry && historyEntry.changedFactKeys.length > 0) {
        const changes: Record<string, unknown> = {};
        for (const factKey of historyEntry.changedFactKeys) {
          changes[factKey] = afterState.facts[factKey];
        }
        onSendControl({
          type: 'workflow.fact_override',
          payload: {
            mutationId: createUndoRequestId(),
            baseVersion,
            changes: changes as Partial<EinzelunternehmenFacts>,
            lockFacts: false,
          },
        });
      } else if (historyEntry && historyEntry.changedStepIds.length > 0) {
        const targetStepId = historyEntry.changedStepIds[0];
        const revertedStep = afterState.steps[targetStepId];
        if (
          revertedStep &&
          (revertedStep.status === 'active' ||
            revertedStep.status === 'async_waiting' ||
            revertedStep.status === 'completed')
        ) {
          onSendControl({
            type: 'workflow.step_acknowledge',
            payload: {
              mutationId: createUndoRequestId(),
              baseVersion,
              stepId: targetStepId,
              targetStatus: revertedStep.status,
              ...(revertedStep.waitMetadata?.referenceNumber
                ? { referenceNumber: revertedStep.waitMetadata.referenceNumber }
                : {}),
            },
          });
        }
      }
    }

    if (reverted || onUndo) {
      setIsUndone(true);
    }
    onUndo?.(toolCall, undoMutationId, reverted);
  }, [isConnected, isUndone, onSendControl, onUndo, toolCall]);

  const showUndoButton = Boolean(toolCall.undoMutationId) && toolCall.status !== 'running';

  return (
    <div
      data-testid={`tool-call-${toolCall.toolCallId}`}
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-border-subtle bg-surface-rail px-3 py-2 text-xs text-text-primary',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <span className="mt-0.5 shrink-0">
          {toolCall.status === 'running' ? (
            <CircleNotch
              size={14}
              weight="bold"
              className="motion-safe:animate-spin text-accent-primary"
              aria-hidden="true"
            />
          ) : toolCall.status === 'failed' ? (
            <WarningCircle
              size={14}
              weight="bold"
              className="text-status-blocked-fg"
              aria-hidden="true"
            />
          ) : isUndone ? (
            <ArrowCounterClockwise
              size={14}
              weight="bold"
              className="text-text-secondary"
              aria-hidden="true"
            />
          ) : (
            <CheckCircle
              size={14}
              weight="bold"
              className="text-status-allowed-fg"
              aria-hidden="true"
            />
          )}
        </span>

        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-text-primary de-compound-wrap">{toolLabel}</span>
            <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
          </div>
          {affectedStepsLabel ? (
            <span className="text-text-secondary de-compound-wrap">{affectedStepsLabel}</span>
          ) : null}
          {toolCall.errorCode ? (
            <span className="font-mono text-[11px] text-status-blocked-fg">
              {toolCall.errorCode}
            </span>
          ) : null}
        </div>
      </div>

      {showUndoButton ? (
        <Button
          type="button"
          size="sm"
          variant={isUndone ? 'ghost' : 'outline'}
          disabled={isUndone}
          data-testid={`tool-undo-${toolCall.toolCallId}`}
          onClick={handleUndo}
          className="shrink-0"
        >
          {isUndone ? (
            <Check size={14} weight="bold" aria-hidden="true" />
          ) : (
            <ArrowCounterClockwise size={14} weight="bold" aria-hidden="true" />
          )}
          <span>{isUndone ? t('workspace:tools.undoneLabel') : t('workspace:tools.undoAction')}</span>
        </Button>
      ) : null}
    </div>
  );
}
