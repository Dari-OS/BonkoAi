import {
  ArrowsInSimple,
  ArrowsOutSimple,
  Camera,
  Eye,
  EyeSlash,
  Monitor,
  Pause,
  Play,
  VideoCameraSlash,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
  Badge,
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
} from '@/components/ui';
import {
  useMediaStore,
  type AiObservingState,
  type MediaDeviceItem,
  type VideoMode,
} from '@/stores/mediaStore';
import { useUiStore, type VideoStageMode } from '@/stores/uiStore';

export interface VideoControlsBarProps {
  readonly videoMode?: VideoMode;
  readonly videoPaused?: boolean;
  readonly screenShareSupported?: boolean;
  readonly videoInputs?: readonly MediaDeviceItem[];
  readonly selectedCameraId?: string | null;
  readonly aiObserving?: AiObservingState;
  readonly stageMode?: VideoStageMode;
  readonly showStageToggle?: boolean;
  readonly compact?: boolean;
  readonly onSelectMode?: (mode: VideoMode) => void | Promise<void>;
  readonly onTogglePause?: () => void | Promise<void>;
  readonly onSwitchCamera?: (deviceId: string) => void | Promise<void>;
  readonly onToggleStageMode?: (nextMode: VideoStageMode) => void;
  readonly className?: string;
}

export function VideoControlsBar({
  videoMode,
  videoPaused,
  screenShareSupported,
  videoInputs,
  selectedCameraId,
  aiObserving,
  stageMode,
  showStageToggle = true,
  compact = false,
  onSelectMode,
  onTogglePause,
  onSwitchCamera,
  onToggleStageMode,
  className,
}: VideoControlsBarProps) {
  const { t } = useTranslation(['video', 'settings', 'common']);

  const storeVideoMode = useMediaStore((state) => state.videoMode);
  const storeVideoPaused = useMediaStore((state) => state.videoPaused);
  const storeScreenShareSupported = useMediaStore((state) => state.screenShareSupported);
  const storeVideoInputs = useMediaStore((state) => state.videoInputs);
  const storeSelectedCameraId = useMediaStore((state) => state.selectedDeviceIds.videoinput);
  const storeAiObserving = useMediaStore((state) => state.aiObserving);
  const setMediaVideoMode = useMediaStore((state) => state.setVideoMode);
  const setMediaVideoPaused = useMediaStore((state) => state.setVideoPaused);
  const selectMediaDevice = useMediaStore((state) => state.selectDevice);
  const setMediaAiObserving = useMediaStore((state) => state.setAiObserving);

  const storeStageMode = useUiStore((state) => state.videoStageMode);
  const setUiStageMode = useUiStore((state) => state.setVideoStageMode);

  const effectiveMode = videoMode ?? storeVideoMode;
  const effectivePaused = videoPaused ?? storeVideoPaused;
  const effectiveScreenSupported = screenShareSupported ?? storeScreenShareSupported;
  const effectiveVideoInputs = videoInputs ?? storeVideoInputs;
  const effectiveCameraId =
    selectedCameraId !== undefined ? selectedCameraId : storeSelectedCameraId;
  const effectiveAiObserving = aiObserving ?? storeAiObserving;
  const effectiveStageMode = stageMode ?? storeStageMode;

  const grantedCameras = effectiveVideoInputs.filter(
    (device) => device.deviceId.trim().length > 0 && device.label.trim().length > 0,
  );
  const showCameraSwitcher = effectiveMode === 'camera' && grantedCameras.length > 0;

  const handleSelectMode = (nextMode: VideoMode) => {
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
      if (effectiveStageMode === 'collapsed') {
        setUiStageMode('pip');
      }
    }
  };

  const handleTogglePause = () => {
    if (onTogglePause) {
      void onTogglePause();
      return;
    }
    if (effectiveMode === 'off') {
      return;
    }
    const nextPaused = !effectivePaused;
    setMediaVideoPaused(nextPaused);
    setMediaAiObserving({
      observing: !nextPaused,
      source: nextPaused ? 'none' : effectiveMode,
      lastProcessedFrameSeq: effectiveAiObserving.lastProcessedFrameSeq,
    });
  };

  const handleSwitchCamera = (deviceId: string) => {
    if (onSwitchCamera) {
      void onSwitchCamera(deviceId);
      return;
    }
    selectMediaDevice('videoinput', deviceId);
  };

  const nextStageMode: VideoStageMode = effectiveStageMode === 'split' ? 'pip' : 'split';
  const handleToggleStage = () => {
    if (onToggleStageMode) {
      onToggleStageMode(nextStageMode);
      return;
    }
    setUiStageMode(nextStageMode);
  };

  const activeObservationSource =
    effectiveAiObserving.source !== 'none'
      ? effectiveAiObserving.source
      : effectiveMode !== 'off'
        ? effectiveMode
        : null;

  const observingVariant =
    effectiveMode === 'off'
      ? 'neutral'
      : effectivePaused
        ? 'async'
        : effectiveAiObserving.observing
          ? 'allowed'
          : 'neutral';

  const observingLabel =
    effectiveMode === 'off'
      ? t('video:stage.aiIdle')
      : effectivePaused
        ? t('video:stage.aiPaused')
        : !effectiveAiObserving.observing
          ? t('video:stage.aiIdle')
          : activeObservationSource === 'screen'
            ? t('video:stage.aiObservingScreen')
            : activeObservationSource === 'camera'
              ? t('video:stage.aiObservingCamera')
              : t('video:stage.aiIdle');

  const resolvedCameraValue =
    effectiveCameraId && grantedCameras.some((cam) => cam.deviceId === effectiveCameraId)
      ? effectiveCameraId
      : (grantedCameras[0]?.deviceId ?? '');

  const screenButton = (
    <Button
      size="sm"
      variant={effectiveMode === 'screen' ? 'primary' : 'outline'}
      data-testid="video-mode-screen"
      aria-pressed={effectiveMode === 'screen'}
      disabled={!effectiveScreenSupported}
      aria-disabled={!effectiveScreenSupported || undefined}
      onClick={() => handleSelectMode('screen')}
      title={!effectiveScreenSupported ? t('video:errors.screenShareUnsupported') : undefined}
    >
      <Monitor size={16} weight="regular" aria-hidden="true" />
      <span className="de-compound-wrap">{t('video:modes.screen')}</span>
    </Button>
  );

  return (
    <div
      data-testid="video-controls-bar"
      className={cn('flex flex-col gap-2', className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label={t('video:stage.title')}
          className="flex flex-wrap items-center gap-1.5"
        >
          <Button
            size="sm"
            variant={effectiveMode === 'off' ? 'primary' : 'outline'}
            data-testid="video-mode-off"
            aria-pressed={effectiveMode === 'off'}
            onClick={() => handleSelectMode('off')}
          >
            <VideoCameraSlash size={16} weight="regular" aria-hidden="true" />
            <span>{t('video:modes.off')}</span>
          </Button>

          <Button
            size="sm"
            variant={effectiveMode === 'camera' ? 'primary' : 'outline'}
            data-testid="video-mode-camera"
            aria-pressed={effectiveMode === 'camera'}
            onClick={() => handleSelectMode('camera')}
          >
            <Camera size={16} weight="regular" aria-hidden="true" />
            <span>{t('video:modes.camera')}</span>
          </Button>

          {!effectiveScreenSupported ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex">{screenButton}</span>
              </TooltipTrigger>
              <TooltipContent>{t('video:errors.screenShareUnsupported')}</TooltipContent>
            </Tooltip>
          ) : (
            screenButton
          )}
        </div>

        <Badge
          variant={observingVariant}
          data-testid="video-ai-observing-badge"
          role="status"
          aria-live="polite"
          className="shrink-0"
        >
          {effectivePaused || effectiveMode === 'off' || !effectiveAiObserving.observing ? (
            <EyeSlash size={14} weight="bold" aria-hidden="true" />
          ) : (
            <Eye size={14} weight="bold" aria-hidden="true" />
          )}
          <span className="de-compound-wrap">{observingLabel}</span>
        </Badge>
      </div>

      {!effectiveScreenSupported ? (
        <p
          data-testid="video-screen-unsupported-reason"
          className="text-xs leading-snug text-text-secondary de-compound-wrap"
        >
          {t('video:errors.screenShareUnsupported')}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {effectiveMode !== 'off' ? (
          <Button
            size="sm"
            variant={effectivePaused ? 'primary' : 'secondary'}
            data-testid="video-pause-btn"
            aria-pressed={effectivePaused}
            onClick={handleTogglePause}
          >
            {effectivePaused ? (
              <Play size={15} weight="bold" aria-hidden="true" />
            ) : (
              <Pause size={15} weight="bold" aria-hidden="true" />
            )}
            <span>
              {effectivePaused
                ? t('video:stage.resumeVision')
                : t('video:stage.pauseVision')}
            </span>
          </Button>
        ) : null}

        {showStageToggle ? (
          <Button
            size="sm"
            variant="outline"
            data-testid="video-split-toggle"
            aria-pressed={effectiveStageMode === 'split'}
            onClick={handleToggleStage}
          >
            {effectiveStageMode === 'split' ? (
              <ArrowsInSimple size={15} weight="bold" aria-hidden="true" />
            ) : (
              <ArrowsOutSimple size={15} weight="bold" aria-hidden="true" />
            )}
            <span>
              {effectiveStageMode === 'split'
                ? t('video:stage.collapsePip')
                : t('video:stage.expandSplit')}
            </span>
          </Button>
        ) : null}

        {showCameraSwitcher ? (
          <div className={cn('min-w-[160px]', compact ? 'w-full' : 'flex-1 sm:max-w-[240px]')}>
            <Select value={resolvedCameraValue} onValueChange={handleSwitchCamera}>
              <SelectTrigger
                data-testid="video-camera-select"
                aria-label={t('settings:video.cameraSelectLabel')}
                className="min-h-11 md:min-h-8 py-1 text-xs"
              >
                <SelectValue placeholder={t('settings:video.cameraSelectLabel')} />
              </SelectTrigger>
              <SelectContent>
                {grantedCameras.map((device) => (
                  <SelectItem key={device.deviceId} value={device.deviceId}>
                    {device.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>
    </div>
  );
}
