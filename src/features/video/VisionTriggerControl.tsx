import {
  Camera,
  Eye,
  EyeSlash,
  Monitor,
  VideoCameraSlash,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
  Badge,
  Button,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from '@/components/ui';
import {
  useMediaStore,
  type AiObservingState,
  type VideoMode,
} from '@/stores/mediaStore';
import { useUiStore } from '@/stores/uiStore';

export interface VisionTriggerControlProps {
  readonly videoMode?: VideoMode;
  readonly videoPaused?: boolean;
  readonly screenShareSupported?: boolean;
  readonly aiObserving?: AiObservingState;
  readonly disabled?: boolean;
  readonly onSelectMode?: (mode: VideoMode) => void | Promise<void>;
  readonly className?: string;
}

export function VisionTriggerControl({
  videoMode,
  videoPaused,
  screenShareSupported,
  aiObserving,
  disabled = false,
  onSelectMode,
  className,
}: VisionTriggerControlProps) {
  const { t } = useTranslation('video');

  const storeVideoMode = useMediaStore((state) => state.videoMode);
  const storeVideoPaused = useMediaStore((state) => state.videoPaused);
  const storeScreenShareSupported = useMediaStore((state) => state.screenShareSupported);
  const storeAiObserving = useMediaStore((state) => state.aiObserving);
  const setMediaVideoMode = useMediaStore((state) => state.setVideoMode);
  const setMediaAiObserving = useMediaStore((state) => state.setAiObserving);

  const stageMode = useUiStore((state) => state.videoStageMode);
  const setUiStageMode = useUiStore((state) => state.setVideoStageMode);

  const effectiveMode = videoMode ?? storeVideoMode;
  const effectivePaused = videoPaused ?? storeVideoPaused;
  const effectiveScreenSupported = screenShareSupported ?? storeScreenShareSupported;
  const effectiveAiObserving = aiObserving ?? storeAiObserving;

  const triggerMode = (target: 'camera' | 'screen') => {
    const nextMode: VideoMode = effectiveMode === target ? 'off' : target;
    if (onSelectMode) {
      void onSelectMode(nextMode);
      return;
    }

    setMediaVideoMode(nextMode, { paused: false, targetFps: nextMode === 'off' ? 0 : 2 });
    if (nextMode === 'off') {
      setMediaAiObserving({
        observing: false,
        source: 'none',
        lastProcessedFrameSeq: null,
      });
    } else {
      setMediaAiObserving({
        observing: true,
        source: nextMode,
        lastProcessedFrameSeq: effectiveAiObserving.lastProcessedFrameSeq,
      });
      if (stageMode === 'collapsed') {
        setUiStageMode('pip');
      }
    }
  };

  const turnOff = () => {
    if (onSelectMode) {
      void onSelectMode('off');
      return;
    }
    setMediaVideoMode('off');
    setMediaAiObserving({
      observing: false,
      source: 'none',
      lastProcessedFrameSeq: null,
    });
  };

  const observingVariant =
    effectiveMode === 'off'
      ? 'neutral'
      : effectivePaused
        ? 'async'
        : effectiveAiObserving.observing
          ? 'allowed'
          : 'neutral';

  const observingText =
    effectivePaused
      ? t('stage.aiPaused')
      : !effectiveAiObserving.observing
        ? t('stage.aiIdle')
        : effectiveMode === 'screen'
          ? t('stage.aiObservingScreen')
          : t('stage.aiObservingCamera');

  const screenTriggerButton = (
    <Button
      size="sm"
      variant={effectiveMode === 'screen' ? 'primary' : 'outline'}
      data-testid="vision-trigger-screen"
      aria-pressed={effectiveMode === 'screen'}
      disabled={disabled || !effectiveScreenSupported}
      aria-disabled={disabled || !effectiveScreenSupported || undefined}
      onClick={() => triggerMode('screen')}
      title={!effectiveScreenSupported ? t('errors.screenShareUnsupported') : undefined}
    >
      <Monitor size={16} weight="regular" aria-hidden="true" />
      <span className="sr-only sm:not-sr-only">{t('modes.screen')}</span>
    </Button>
  );

  return (
    <div
      data-testid="vision-trigger-control"
      role="group"
      aria-label={t('stage.title')}
      className={cn('inline-flex flex-wrap items-center gap-1.5', className)}
    >
      <Button
        size="sm"
        variant={effectiveMode === 'camera' ? 'primary' : 'outline'}
        data-testid="vision-trigger-camera"
        aria-pressed={effectiveMode === 'camera'}
        disabled={disabled}
        onClick={() => triggerMode('camera')}
      >
        <Camera size={16} weight="regular" aria-hidden="true" />
        <span className="sr-only sm:not-sr-only">{t('modes.camera')}</span>
      </Button>

      {!effectiveScreenSupported ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex">{screenTriggerButton}</span>
          </TooltipTrigger>
          <TooltipContent>{t('errors.screenShareUnsupported')}</TooltipContent>
        </Tooltip>
      ) : (
        screenTriggerButton
      )}

      {effectiveMode !== 'off' ? (
        <>
          <Button
            size="sm"
            variant="ghost"
            data-testid="vision-trigger-off"
            disabled={disabled}
            onClick={turnOff}
            aria-label={t('modes.off')}
            title={t('modes.off')}
          >
            <VideoCameraSlash size={16} weight="regular" aria-hidden="true" />
          </Button>

          <Badge
            variant={observingVariant}
            data-testid="vision-trigger-observing-badge"
            className="hidden md:inline-flex"
          >
            {effectivePaused || !effectiveAiObserving.observing ? (
              <EyeSlash size={13} weight="bold" aria-hidden="true" />
            ) : (
              <Eye size={13} weight="bold" aria-hidden="true" />
            )}
            <span>{observingText}</span>
          </Badge>
        </>
      ) : null}
    </div>
  );
}
