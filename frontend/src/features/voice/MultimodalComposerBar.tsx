import * as React from 'react';
import { WarningCircle } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { AudioAnalyserService } from '@/adapters/media/audio-analyser.service';
import { Alert, AlertDescription, cn } from '@/components/ui';
import type { VoiceI18nKey } from '@/i18n';
import {
  useConnectionStatus,
  useTurnTakingState,
} from '@/machines/SessionMachineContext';
import { useMediaStore } from '@/stores/mediaStore';
import { AiTurnStateIndicator } from './AiTurnStateIndicator';
import { AudioVisualizerCanvas } from './AudioVisualizerCanvas';
import { VoiceControls } from './VoiceControls';

function resolveHardwareWarningMessage(
  warningKey: string | null,
  tVoice: (key: VoiceI18nKey) => string,
): string | null {
  if (!warningKey) {
    return null;
  }
  const normalized = warningKey.startsWith('voice:')
    ? warningKey.slice('voice:'.length)
    : warningKey;

  switch (normalized) {
    case 'status.hardwareLost':
      return tVoice('status.hardwareLost');
    case 'status.audioLocked':
      return tVoice('status.audioLocked');
    case 'status.bargeInMuted':
      return tVoice('status.bargeInMuted');
    case 'status.waitingForSpeaker':
      return tVoice('status.waitingForSpeaker');
    default:
      return null;
  }
}

export interface MultimodalComposerBarProps {
  readonly textInputSlot: React.ReactNode;
  readonly visionTriggerSlot?: React.ReactNode;
  readonly analyserService?: AudioAnalyserService | null;
  readonly modalOpen?: boolean;
  readonly onHold?: (pressed: boolean) => void;
  readonly onMicToggle?: (muted: boolean) => void;
  readonly className?: string;
}

/**
 * Docked bottom multimodal bar combining AI turn state, 60fps Canvas audio meter,
 * voice controls, optional vision trigger slot, and text composer slot with
 * zero cross-feature imports and responsive <700px mobile reflow.
 */
export function MultimodalComposerBar({
  textInputSlot,
  visionTriggerSlot,
  analyserService,
  modalOpen,
  onHold,
  onMicToggle,
  className,
}: MultimodalComposerBarProps) {
  const { t } = useTranslation('voice');
  const connectionStatus = useConnectionStatus();
  const turnState = useTurnTakingState();
  const micMuted = useMediaStore((state) => state.micMuted);
  const hardwareWarningKey = useMediaStore((state) => state.hardwareWarningKey);

  const hardwareWarningText = resolveHardwareWarningMessage(hardwareWarningKey, t);

  return (
    <div
      data-testid="multimodal-composer-bar"
      className={cn(
        'w-full max-w-full bg-surface-canvas px-3 pt-2 sm:px-4',
        'pb-[max(0.75rem,env(safe-area-inset-bottom))]',
        className,
      )}
    >
      <div className="mx-auto flex w-full max-w-[72ch] min-w-0 flex-col gap-2.5 rounded-2xl border border-border-subtle bg-surface-card p-2.5 shadow-[var(--shadow-composer)] sm:p-3">
        {hardwareWarningText ? (
          <Alert variant="async" className="py-1.5 px-2.5 text-xs">
            <WarningCircle size={15} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
            <AlertDescription className="text-xs leading-snug">
              {hardwareWarningText}
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <AiTurnStateIndicator />
          <AudioVisualizerCanvas
            analyserService={analyserService}
            turnState={turnState}
            connectionStatus={connectionStatus}
            micMuted={micMuted}
            className="min-w-[96px] flex-1 basis-28 sm:max-w-[180px]"
          />
          <VoiceControls onHold={onHold} modalOpen={modalOpen} onMicToggle={onMicToggle} />
          {visionTriggerSlot ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {visionTriggerSlot}
            </div>
          ) : null}
        </div>

        <div className="min-w-0 w-full">{textInputSlot}</div>
      </div>
    </div>
  );
}
