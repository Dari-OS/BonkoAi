import * as React from 'react';
import { PaperPlaneRight, StopCircle } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { AppLocale } from '@/contracts/protocol';
import {
  useConnectionStatus,
  useTurnTakingActor,
  useTurnTakingState,
} from '@/machines/SessionMachineContext';
import { useTranscriptStore } from '@/stores/transcriptStore';
import { useUiStore } from '@/stores/uiStore';
import { Button, Textarea, cn } from '@/components/ui';

export interface TextComposerInputProps {
  readonly className?: string;
  readonly isConnected?: boolean;
  readonly isAiActive?: boolean;
  readonly attachedFrameSeq?: number;
  readonly onTextSubmitted?: (payload: {
    readonly clientTempId: string;
    readonly text: string;
  }) => void;
}

let clientTempCounter = 0;

function nextClientTempId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `client-msg-${globalThis.crypto.randomUUID()}`;
  }
  clientTempCounter += 1;
  return `client-msg-${Date.now()}-${clientTempCounter}`;
}

export function TextComposerInput({
  className,
  isConnected: isConnectedProp,
  isAiActive: isAiActiveProp,
  attachedFrameSeq,
  onTextSubmitted,
}: TextComposerInputProps) {
  const { t, i18n } = useTranslation(['workspace', 'common']);
  const connectionStatus = useConnectionStatus();
  const turnTakingPhase = useTurnTakingState();
  const turnTakingActor = useTurnTakingActor();

  const composerDraft = useUiStore((state) => state.composerDraft);
  const setComposerDraft = useUiStore((state) => state.setComposerDraft);
  const clearComposerDraft = useUiStore((state) => state.clearComposerDraft);
  const uiLocale = useUiStore((state) => state.locale);

  const textareaRef = React.useRef<HTMLTextAreaElement>(null);

  const isConnected = isConnectedProp ?? connectionStatus === 'connected';
  const isAiActive =
    isAiActiveProp ??
    (turnTakingPhase === 'speaking' ||
      turnTakingPhase === 'thinking' ||
      turnTakingPhase === 'toolExecuting');

  const trimmedDraft = composerDraft.trim();
  const canSubmit = isConnected && trimmedDraft.length > 0;
  const activeLocale: AppLocale = uiLocale ?? (i18n.language === 'en' ? 'en' : 'de-AT');

  const submitMessage = React.useCallback(() => {
    if (!canSubmit) {
      return;
    }

    const clientTempId = nextClientTempId();
    useTranscriptStore.getState().addOptimisticTextMessage({
      clientTempId,
      text: trimmedDraft,
    });

    turnTakingActor.send({
      type: 'TEXT_SUBMITTED',
      clientTempId,
      text: trimmedDraft,
      locale: activeLocale,
      ...(attachedFrameSeq !== undefined ? { attachedFrameSeq } : {}),
    });

    clearComposerDraft();
    onTextSubmitted?.({ clientTempId, text: trimmedDraft });
    textareaRef.current?.focus();
  }, [
    activeLocale,
    attachedFrameSeq,
    canSubmit,
    clearComposerDraft,
    onTextSubmitted,
    trimmedDraft,
    turnTakingActor,
  ]);

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submitMessage();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submitMessage();
    }
  };

  const sendLabel = isAiActive
    ? t('workspace:composer.sendWithInterrupt')
    : t('workspace:composer.sendButton');

  const connectionStatusLabel = !isConnected
    ? t(`common:connection.${connectionStatus}`)
    : null;

  return (
    <form
      onSubmit={handleFormSubmit}
      className={cn('flex w-full flex-col gap-1.5', className)}
    >
      <div className="flex items-end gap-2">
        <Textarea
          ref={textareaRef}
          rows={1}
          value={composerDraft}
          disabled={!isConnected}
          aria-disabled={!isConnected}
          aria-label={t('workspace:composer.inputLabel')}
          placeholder={t('workspace:composer.inputPlaceholder')}
          data-testid="text-composer-input"
          onChange={(event) => setComposerDraft(event.target.value)}
          onKeyDown={handleKeyDown}
          className="min-h-11 max-h-36 resize-y border-0 bg-transparent px-1 py-2 leading-snug focus-visible:outline-none"
        />

        <Button
          type="submit"
          variant="primary"
          size="md"
          disabled={!canSubmit}
          aria-label={sendLabel}
          data-testid="text-composer-send"
          className="shrink-0 rounded-xl"
        >
          {isAiActive ? (
            <StopCircle size={16} weight="bold" aria-hidden="true" />
          ) : (
            <PaperPlaneRight size={16} weight="bold" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">{sendLabel}</span>
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary">
        <span className="de-compound-wrap">
          {connectionStatusLabel ?? t('workspace:composer.shortcutsHint')}
        </span>

        {composerDraft.length > 0 ? (
          <span className="ml-auto font-mono text-[11px] tabular-nums text-text-secondary">
            {t('workspace:composer.characterCount', { count: composerDraft.length })}
          </span>
        ) : null}
      </div>
    </form>
  );
}
