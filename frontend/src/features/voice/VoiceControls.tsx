import * as React from 'react';
import {
  Keyboard,
  Microphone,
  MicrophoneSlash,
  Record,
  Stop,
  Waveform,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Button, cn } from '@/components/ui';
import {
  useConnectionStatus,
  useSessionActorRef,
  useTurnTakingState,
} from '@/machines/SessionMachineContext';
import { useMediaStore } from '@/stores/mediaStore';
import { useUiStore } from '@/stores/uiStore';

interface ActivePttSession {
  readonly startedAtMs: number;
  readonly clientTurnId: string;
}

function isAnyModalOpen(
  modalOpenProp: boolean | undefined,
  settingsOpen: boolean,
  caseProfileOpen: boolean,
): boolean {
  if (modalOpenProp || settingsOpen || caseProfileOpen) {
    return true;
  }
  if (typeof document === 'undefined') {
    return false;
  }
  const dialogs = document.querySelectorAll(
    '[role="dialog"], [role="alertdialog"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"]',
  );
  for (const el of dialogs) {
    if (el.getAttribute('data-state') === 'closed') {
      continue;
    }
    if (!el.hasAttribute('hidden') && el.getAttribute('aria-hidden') !== 'true') {
      return true;
    }
  }
  return false;
}

function shouldIgnoreSpaceShortcut(
  target: EventTarget | null,
  pttButton: HTMLButtonElement | null,
): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  if (pttButton && (target === pttButton || pttButton.contains(target))) {
    return false;
  }
  const tagName = target.tagName.toLowerCase();
  if (
    tagName === 'input' ||
    tagName === 'textarea' ||
    tagName === 'select' ||
    tagName === 'option'
  ) {
    return true;
  }
  if (
    (target as HTMLElement).isContentEditable ||
    target.closest(
      '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
    )
  ) {
    return true;
  }
  if (
    target.closest(
      'button, a[href], summary, [role="button"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], [role="combobox"], [role="slider"]',
    )
  ) {
    return true;
  }
  return false;
}

export interface VoiceControlsProps {
  readonly modalOpen?: boolean;
  readonly onHold?: (pressed: boolean) => void;
  readonly onMicToggle?: (muted: boolean) => void;
  readonly className?: string;
}

/**
 * Voice control cluster providing:
 * - Mic mute/unmute toggle (>= 44x44px tap target, aria-pressed)
 * - Continuous VAD vs Push-to-Talk mode toggle
 * - Hold-to-Talk PTT button (plus Space hold when focus is not in editable inputs)
 * - Manual barge-in Stop button (active in speaking/thinking, wired to Escape when no modal is open)
 */
export function VoiceControls({
  modalOpen,
  onHold,
  onMicToggle,
  className,
}: VoiceControlsProps) {
  const { t } = useTranslation('voice');
  const sessionActor = useSessionActorRef();
  const connectionStatus = useConnectionStatus();
  const turnState = useTurnTakingState();

  const micMuted = useMediaStore((state) => state.micMuted);
  const setMicMuted = useMediaStore((state) => state.setMicMuted);

  const voiceInputMode = useUiStore((state) => state.voiceInputMode);
  const setVoiceInputMode = useUiStore((state) => state.setVoiceInputMode);
  const settingsOpen = useUiStore((state) => state.settingsOpen);
  const caseProfileOpen = useUiStore((state) => state.caseProfileOpen);

  const [isPttPressed, setIsPttPressed] = React.useState(false);
  const pttActiveRef = React.useRef<ActivePttSession | null>(null);
  const pttButtonRef = React.useRef<HTMLButtonElement | null>(null);

  const isConnected = connectionStatus === 'connected';
  const isPttMode = voiceInputMode === 'ptt';
  const canInterrupt =
    turnState === 'speaking' ||
    turnState === 'thinking' ||
    turnState === 'toolExecuting';

  const startPtt = React.useCallback(() => {
    if (pttActiveRef.current || !isConnected || turnState === 'disabled') {
      return;
    }
    const startedAtMs = Date.now();
    const clientTurnId = `ptt-${startedAtMs}`;
    pttActiveRef.current = { startedAtMs, clientTurnId };
    setIsPttPressed(true);
    setMicMuted(false);
    sessionActor.send({ type: 'LOCAL_USER_ACTIVITY' });
    if (onHold) { onHold(true); return; }
    sessionActor.send({ type: 'PTT_START', clientTurnId });
  }, [isConnected, onHold, sessionActor, setMicMuted, turnState]);

  const stopPtt = React.useCallback(() => {
    const active = pttActiveRef.current;
    if (!active) {
      return;
    }
    pttActiveRef.current = null;
    setIsPttPressed(false);
    setMicMuted(true);
    if (onHold) { onHold(false); return; }
    const holdDurationMs = Math.max(0, Date.now() - active.startedAtMs);
    sessionActor.send({
      type: 'PTT_END',
      clientTurnId: active.clientTurnId,
      holdDurationMs,
    });
  }, [onHold, sessionActor, setMicMuted]);

  const handleToggleMute = React.useCallback(() => {
    const nextMuted = !micMuted;
    setMicMuted(nextMuted);
    onMicToggle?.(nextMuted);

    if (isConnected) {
      sessionActor.send({ type: 'LOCAL_USER_ACTIVITY' });
      sessionActor.send({
        type: 'SEND_CONTROL',
        control: {
          type: 'mic.mute',
          payload: { muted: nextMuted, reason: 'user_toggle' },
        },
      });
    }
  }, [isConnected, micMuted, onMicToggle, sessionActor, setMicMuted]);

  const handleToggleMode = React.useCallback(() => {
    if (isPttMode) {
      stopPtt();
      setVoiceInputMode('vad');
      setMicMuted(false);
      onMicToggle?.(false);
      return;
    }
    setVoiceInputMode('ptt');
    setMicMuted(true);
  }, [isPttMode, onMicToggle, setMicMuted, setVoiceInputMode, stopPtt]);

  React.useEffect(() => {
    if (isConnected && isPttMode) {
      setMicMuted(true);
      onMicToggle?.(true);
    }
  }, [isConnected, isPttMode, onMicToggle, setMicMuted]);

  const handleInterrupt = React.useCallback(
    (trigger: 'manual_button' | 'keyboard_shortcut') => {
      if (!canInterrupt) {
        return;
      }
      sessionActor.send({ type: 'LOCAL_USER_ACTIVITY' });
      sessionActor.send({ type: 'MANUAL_INTERRUPT', trigger });
    },
    [canInterrupt, sessionActor],
  );

  // Release active PTT cleanly if connection drops or user switches back to VAD.
  React.useEffect(() => {
    if (!isPttMode || !isConnected) {
      stopPtt();
    }
  }, [isConnected, isPttMode, stopPtt]);

  // Global Space-to-talk hold listener in PTT mode when focus is outside editable fields.
  React.useEffect(() => {
    if (!isPttMode || !isConnected) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' && event.key !== ' ') {
        return;
      }
      if (
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.defaultPrevented
      ) {
        return;
      }
      if (isAnyModalOpen(modalOpen, settingsOpen, caseProfileOpen)) {
        return;
      }
      if (shouldIgnoreSpaceShortcut(event.target, pttButtonRef.current)) {
        return;
      }

      event.preventDefault();
      startPtt();
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space' && event.key !== ' ') {
        return;
      }
      if (!pttActiveRef.current) {
        return;
      }
      event.preventDefault();
      stopPtt();
    };

    const handleWindowBlur = () => {
      stopPtt();
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [
    caseProfileOpen,
    isConnected,
    isPttMode,
    modalOpen,
    settingsOpen,
    startPtt,
    stopPtt,
  ]);

  // Global Escape barge-in shortcut when AI is thinking or speaking and no modal is open.
  React.useEffect(() => {
    if (!canInterrupt) {
      return;
    }

    const handleEscapeKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented) {
        return;
      }
      if (isAnyModalOpen(modalOpen, settingsOpen, caseProfileOpen)) {
        return;
      }
      event.preventDefault();
      handleInterrupt('keyboard_shortcut');
    };

    window.addEventListener('keydown', handleEscapeKey);
    return () => window.removeEventListener('keydown', handleEscapeKey);
  }, [canInterrupt, caseProfileOpen, handleInterrupt, modalOpen, settingsOpen]);

  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)}>
      <Button
        type="button"
        size="icon"
        variant={micMuted ? 'danger' : 'outline'}
        data-testid="mic-mute-btn"
        aria-pressed={micMuted}
        disabled={isPttMode}
        aria-label={micMuted ? t('controls.micUnmute') : t('controls.micMute')}
        title={micMuted ? t('controls.micMutedNotice') : t('controls.micMute')}
        onClick={handleToggleMute}
        className="min-h-11 min-w-11 shrink-0"
      >
        {micMuted ? (
          <MicrophoneSlash size={18} weight="bold" aria-hidden="true" />
        ) : (
          <Microphone size={18} weight="bold" aria-hidden="true" />
        )}
      </Button>

      <Button
        type="button"
        size="sm"
        variant={isPttMode ? 'primary' : 'outline'}
        data-testid="ptt-toggle-btn"
        aria-pressed={isPttMode}
        onClick={handleToggleMode}
        className="min-h-11 min-w-11 shrink-0 px-3"
      >
        {isPttMode ? (
          <Keyboard size={16} weight="bold" aria-hidden="true" />
        ) : (
          <Waveform size={16} weight="bold" aria-hidden="true" />
        )}
        <span>{isPttMode ? t('controls.modePtt') : t('controls.modeVad')}</span>
        <span className="sr-only"> ({t('controls.modeToggleAria')})</span>
      </Button>

      {isPttMode ? (
        <Button
          style={{ touchAction: "none", userSelect: "none" }}
          ref={pttButtonRef}
          type="button"
          size="sm"
          variant={isPttPressed ? 'primary' : 'secondary'}
          data-testid="ptt-hold-btn"
          disabled={!isConnected}
          aria-pressed={isPttPressed}
          aria-label={
            isPttPressed ? t('controls.pttActiveLabel') : t('controls.pttHoldLabel')
          }
          title={t('controls.pttHoldHint')}
          onPointerDown={(event) => {
            if (event.pointerType === 'mouse' && event.button !== 0) {
              return;
            }
            if (typeof event.currentTarget.setPointerCapture === 'function') {
              try {
                event.currentTarget.setPointerCapture(event.pointerId);
              } catch {
                // Synthetic test events may omit active pointer registration.
              }
            }
            startPtt();
          }}
          onPointerUp={() => stopPtt()}
          onPointerCancel={() => stopPtt()}
          onLostPointerCapture={() => stopPtt()}
          onMouseDown={(event) => {
            if (event.button !== 0) {
              return;
            }
            startPtt();
          }}
          onMouseUp={() => stopPtt()}
          onBlur={() => stopPtt()}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.repeat) {
              event.preventDefault();
              startPtt();
            }
          }}
          onKeyUp={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              stopPtt();
            }
          }}
          className="min-h-11 min-w-11 shrink-0 px-3"
        >
          <Record
            size={15}
            weight={isPttPressed ? 'fill' : 'bold'}
            aria-hidden="true"
          />
          <span>
            {isPttPressed ? t('controls.pttActiveLabel') : t('controls.pttHoldLabel')}
          </span>
        </Button>
      ) : null}

      <Button
        type="button"
        size="sm"
        variant={canInterrupt ? 'danger' : 'outline'}
        data-testid="interrupt-btn"
        disabled={!canInterrupt}
        aria-keyshortcuts="Escape"
        onClick={() => handleInterrupt('manual_button')}
        className="min-h-11 min-w-11 shrink-0 px-3"
      >
        <Stop size={15} weight="fill" aria-hidden="true" />
        <span>{t('controls.interruptButton')}</span>
        <kbd className="hidden rounded-[4px] border border-current/30 px-1 py-0.5 font-mono text-[11px] leading-none sm:inline-block">
          {t('controls.interruptHint')}
        </kbd>
      </Button>
    </div>
  );
}
