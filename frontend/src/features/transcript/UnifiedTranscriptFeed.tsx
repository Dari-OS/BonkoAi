import * as React from 'react';
import { ArrowDown } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { AppLocale } from '@/contracts/protocol';
import type { ToolCallBadge, TranscriptItem } from '@/contracts/transcript';
import type { ConnectionActorRef, TurnTakingActorRef } from '@/machines/SessionMachineContext';
import { useConnectionStatus, useSessionActorRef } from '@/machines/SessionMachineContext';
import type { ClientControlEnvelopeInput } from '@/machines/sessionSystemMachine';
import { useTranscriptStore } from '@/stores/transcriptStore';
import { useUiStore } from '@/stores/uiStore';
import { useWorkflowStore, type ResolveFactProposalResult } from '@/stores/workflowStore';
import { Button, cn } from '@/components/ui';
import { FactProposalCard } from './FactProposalCard';
import { FirstRunEmptyState } from './FirstRunEmptyState';
import { TranscriptTurnRow } from './TranscriptTurnRow';

export interface UnifiedTranscriptFeedProps {
  readonly className?: string;
  readonly onStartVoiceSession?: () => void;
  readonly onFocusComposer?: () => void;
  readonly onSendStarterPrompt?: (promptText: string) => void;
  readonly onOpenCaseProfile?: () => void;
  readonly onOpenImportCompany?: () => void;
  readonly onRetryFailedItem?: (item: TranscriptItem) => void;
  readonly onUndoToolCall?: (
    toolCall: ToolCallBadge,
    mutationId: string,
    reverted: boolean,
  ) => void;
  readonly onFactProposalResolved?: (result: ResolveFactProposalResult) => void;
}

const BOTTOM_PIN_THRESHOLD_PX = 48;

function checkPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

let retryTempCounter = 0;

function createRetryTempId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `retry-${globalThis.crypto.randomUUID()}`;
  }
  retryTempCounter += 1;
  return `retry-${Date.now()}-${retryTempCounter}`;
}

export function UnifiedTranscriptFeed({
  className,
  onStartVoiceSession,
  onFocusComposer,
  onSendStarterPrompt,
  onOpenCaseProfile,
  onOpenImportCompany,
  onRetryFailedItem,
  onUndoToolCall,
  onFactProposalResolved,
}: UnifiedTranscriptFeedProps) {
  const { t, i18n } = useTranslation(['workspace']);
  const orderedIds = useTranscriptStore((state) => state.orderedIds);
  const factProposals = useWorkflowStore((state) => state.factProposals);
  const sessionActor = useSessionActorRef();
  const connectionStatus = useConnectionStatus();
  const isConnected = connectionStatus === 'connected';

  const scrollContainerRef = React.useRef<HTMLDivElement>(null);
  const bottomAnchorRef = React.useRef<HTMLDivElement>(null);
  const isAtBottomRef = React.useRef(true);

  const [showJumpToLatest, setShowJumpToLatest] = React.useState(false);
  const [unseenCount, setUnseenCount] = React.useState(0);

  const isSessionConnected = React.useCallback((): boolean => {
    const connectionActor = sessionActor.system.get('connection') as
      | ConnectionActorRef
      | undefined;
    return Boolean(connectionActor?.getSnapshot()?.matches('connected'));
  }, [sessionActor]);

  const scrollToBottom = React.useCallback((behavior: ScrollBehavior = 'auto') => {
    const container = scrollContainerRef.current;
    if (container) {
      container.scrollTop = container.scrollHeight;
    }
    const anchor = bottomAnchorRef.current;
    if (anchor && typeof anchor.scrollIntoView === 'function') {
      const effectiveBehavior = checkPrefersReducedMotion() ? 'auto' : behavior;
      anchor.scrollIntoView({ behavior: effectiveBehavior, block: 'end' });
    }
  }, []);

  const handleJumpToLatest = React.useCallback(() => {
    isAtBottomRef.current = true;
    setShowJumpToLatest(false);
    setUnseenCount(0);
    scrollToBottom('smooth');
  }, [scrollToBottom]);

  const handleScroll = React.useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    const hasScrollableOverflow = container.scrollHeight > container.clientHeight;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    const nearBottom = !hasScrollableOverflow || distanceFromBottom <= BOTTOM_PIN_THRESHOLD_PX;

    isAtBottomRef.current = nearBottom;
    if (nearBottom) {
      setShowJumpToLatest(false);
      setUnseenCount(0);
    } else {
      setShowJumpToLatest(true);
    }
  }, []);

  React.useEffect(() => {
    if ((orderedIds.length > 0 || factProposals.length > 0) && isAtBottomRef.current) {
      scrollToBottom('auto');
    }
  }, [orderedIds.length, factProposals.length, scrollToBottom]);

  React.useEffect(() => {
    let rafId: number | null = null;

    const unsubscribe = useTranscriptStore.subscribe((state, prevState) => {
      if (state.orderedIds.length === 0) {
        isAtBottomRef.current = true;
        setShowJumpToLatest(false);
        setUnseenCount(0);
        return;
      }

      if (!isAtBottomRef.current) {
        if (state.orderedIds.length > prevState.orderedIds.length) {
          const addedCount = state.orderedIds.length - prevState.orderedIds.length;
          setUnseenCount((count) => count + addedCount);
          setShowJumpToLatest(true);
        }
        return;
      }

      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
        }
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          scrollToBottom('auto');
        });
      } else {
        scrollToBottom('auto');
      }
    });

    return () => {
      unsubscribe();
      if (rafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [scrollToBottom]);

  const handleSendControl = React.useCallback(
    (control: ClientControlEnvelopeInput) => {
      if (!isSessionConnected()) {
        return;
      }
      sessionActor.send({
        type: 'SEND_CONTROL',
        control,
      });
    },
    [isSessionConnected, sessionActor],
  );

  const handleStartVoice = React.useCallback(() => {
    if (onStartVoiceSession) {
      onStartVoiceSession();
      return;
    }
    if (!isSessionConnected()) {
      sessionActor.send({
        type: 'START_SESSION',
        requestedModalities: ['text', 'voice'],
      });
    }
  }, [isSessionConnected, onStartVoiceSession, sessionActor]);

  const handleFocusComposer = React.useCallback(() => {
    if (onFocusComposer) {
      onFocusComposer();
      return;
    }
    if (!isSessionConnected()) {
      sessionActor.send({
        type: 'START_SESSION',
        requestedModalities: ['text'],
      });
    }
    if (typeof document !== 'undefined') {
      const input = document.querySelector<HTMLTextAreaElement>(
        '[data-testid="text-composer-input"]',
      );
      input?.focus();
    }
  }, [isSessionConnected, onFocusComposer, sessionActor]);

  const handleStarterPrompt = React.useCallback(
    (promptText: string) => {
      if (onSendStarterPrompt) {
        onSendStarterPrompt(promptText);
        return;
      }

      const activeLocale: AppLocale =
        useUiStore.getState().locale ?? (i18n.language === 'en' ? 'en' : 'de-AT');

      if (isSessionConnected()) {
        const clientTempId = createRetryTempId();
        useTranscriptStore.getState().addOptimisticTextMessage({
          clientTempId,
          text: promptText,
        });
        const turnTakingActor = sessionActor.system.get('turnTaking') as
          | TurnTakingActorRef
          | undefined;
        turnTakingActor?.send({
          type: 'TEXT_SUBMITTED',
          clientTempId,
          text: promptText,
          locale: activeLocale,
        });
        return;
      }

      useUiStore.getState().setComposerDraft(promptText);
      sessionActor.send({
        type: 'START_SESSION',
        requestedModalities: ['text'],
      });
      if (typeof document !== 'undefined') {
        const input = document.querySelector<HTMLTextAreaElement>(
          '[data-testid="text-composer-input"]',
        );
        input?.focus();
      }
    },
    [i18n.language, isSessionConnected, onSendStarterPrompt, sessionActor],
  );

  const handleRetryFailed = React.useCallback(
    (item: TranscriptItem) => {
      if (onRetryFailedItem) {
        onRetryFailedItem(item);
        return;
      }
      if (!isSessionConnected()) {
        return;
      }
      const clientTempId = item.clientTempId ?? item.itemId;
      const activeLocale: AppLocale =
        useUiStore.getState().locale ?? (i18n.language === 'en' ? 'en' : 'de-AT');

      useTranscriptStore.getState().addOptimisticTextMessage({
        clientTempId,
        text: item.text,
      });

      const turnTakingActor = sessionActor.system.get('turnTaking') as
        | TurnTakingActorRef
        | undefined;
      turnTakingActor?.send({
        type: 'TEXT_SUBMITTED',
        clientTempId,
        text: item.text,
        locale: activeLocale,
      });
    },
    [i18n.language, isSessionConnected, onRetryFailedItem, sessionActor],
  );

  const handleUndoTool = React.useCallback(
    (toolCall: ToolCallBadge, mutationId: string, reverted: boolean) => {
      onUndoToolCall?.(toolCall, mutationId, reverted);
    },
    [onUndoToolCall],
  );

  const isEmpty = orderedIds.length === 0;

  return (
    <div className={cn('relative flex min-h-0 flex-1 flex-col', className)}>
      <div
        ref={scrollContainerRef}
        data-testid="transcript-feed"
        role="region"
        aria-label={t('workspace:transcript.feedAria')}
        aria-live="polite"
        aria-relevant="additions text"
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6"
      >
        <div className="mx-auto flex w-full max-w-[70ch] flex-col gap-3">
          {isEmpty ? (
            <FirstRunEmptyState
              onStartVoiceSession={handleStartVoice}
              onFocusComposer={handleFocusComposer}
              onSendStarterPrompt={handleStarterPrompt}
              onOpenCaseProfile={onOpenCaseProfile}
              onOpenImportCompany={onOpenImportCompany}
            />
          ) : (
            orderedIds.map((itemId) => (
              <TranscriptTurnRow
                key={itemId}
                itemId={itemId}
                isConnected={isConnected}
                onRetryFailed={handleRetryFailed}
                onSendControl={handleSendControl}
                onUndoToolCall={handleUndoTool}
              />
            ))
          )}

          {factProposals.map((proposal) => (
            <FactProposalCard
              key={proposal.proposalId}
              proposal={proposal}
              isConnected={isConnected}
              onSendControl={handleSendControl}
              onResolved={onFactProposalResolved}
            />
          ))}

          <div ref={bottomAnchorRef} aria-hidden="true" className="h-px w-full" />
        </div>
      </div>

      {showJumpToLatest && !isEmpty ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-4">
          <Button
            type="button"
            size="sm"
            variant="primary"
            data-testid="transcript-jump-to-latest"
            onClick={handleJumpToLatest}
            className="pointer-events-auto shadow-[var(--shadow-elevated)]"
          >
            <ArrowDown size={14} weight="bold" aria-hidden="true" />
            <span>
              {unseenCount > 0
                ? t('workspace:transcript.newMessagesAvailable', { count: unseenCount })
                : t('workspace:transcript.scrollToLatest')}
            </span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
