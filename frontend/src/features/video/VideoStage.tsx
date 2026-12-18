import {
  ArrowsOutSimple,
  Camera,
  Eye,
  EyeSlash,
  Minus,
  Monitor,
  PaperPlaneTilt,
  Pause,
  Play,
  X,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, Card, cn } from '@/components/ui';
import {
  useMediaStore,
  type AiObservingState,
  type MediaDeviceItem,
  type TargetFps,
  type VideoMode,
} from '@/stores/mediaStore';
import { useUiStore, type VideoStageMode } from '@/stores/uiStore';
import { VideoControlsBar } from './VideoControlsBar';
import { VideoPreviewSurface, type VideoFrameMetadataView } from './VideoPreviewSurface';

export interface VideoStageProps {
  readonly videoMode?: VideoMode;
  readonly videoPaused?: boolean;
  readonly stageMode?: VideoStageMode;
  readonly documentReviewOpen?: boolean;
  readonly localVideoStream?: MediaStream | null;
  readonly targetFps?: TargetFps;
  readonly aiObserving?: AiObservingState;
  readonly screenShareSupported?: boolean;
  readonly videoInputs?: readonly MediaDeviceItem[];
  readonly selectedCameraId?: string | null;
  readonly hardwareWarningKey?: string | null;
  readonly lastFrameMeta?: VideoFrameMetadataView;
  readonly onSelectMode?: (mode: VideoMode) => void | Promise<void>;
  readonly onTogglePause?: () => void | Promise<void>;
  readonly onSwitchCamera?: (deviceId: string) => void | Promise<void>;
  readonly onStageModeChange?: (mode: VideoStageMode) => void;
  readonly onSendCurrentFrame?: () => void | Promise<void>;
  readonly onStopSharing?: () => void | Promise<void>;
  readonly onDismissWarning?: () => void;
  readonly className?: string;
}

export function VideoStage({
  videoMode,
  videoPaused,
  stageMode,
  documentReviewOpen = false,
  localVideoStream,
  targetFps,
  aiObserving,
  screenShareSupported,
  videoInputs,
  selectedCameraId,
  hardwareWarningKey,
  lastFrameMeta,
  onSelectMode,
  onTogglePause,
  onSwitchCamera,
  onStageModeChange,
  onSendCurrentFrame,
  onStopSharing,
  onDismissWarning,
  className,
}: VideoStageProps) {
  const { t } = useTranslation(['video', 'common']);

  const storeVideoMode = useMediaStore((state) => state.videoMode);
  const storeVideoPaused = useMediaStore((state) => state.videoPaused);
  const storeStream = useMediaStore((state) => state.localVideoStream);
  const storeAiObserving = useMediaStore((state) => state.aiObserving);
  const setMediaVideoMode = useMediaStore((state) => state.setVideoMode);
  const setMediaVideoPaused = useMediaStore((state) => state.setVideoPaused);
  const setMediaAiObserving = useMediaStore((state) => state.setAiObserving);

  const storeStageMode = useUiStore((state) => state.videoStageMode);
  const setUiStageMode = useUiStore((state) => state.setVideoStageMode);

  const effectiveMode = videoMode ?? storeVideoMode;
  const effectivePaused = videoPaused ?? storeVideoPaused;
  const effectiveStream = localVideoStream !== undefined ? localVideoStream : storeStream;
  const effectiveAiObserving = aiObserving ?? storeAiObserving;
  const effectiveStageMode = stageMode ?? storeStageMode;

  if (effectiveMode === 'off' && !documentReviewOpen) {
    return null;
  }

  const updateStageMode = (nextMode: VideoStageMode) => {
    if (onStageModeChange) {
      onStageModeChange(nextMode);
      return;
    }
    setUiStageMode(nextMode);
  };

  const handleStop = () => {
    if (onStopSharing) {
      void onStopSharing();
      return;
    }
    if (onSelectMode) {
      void onSelectMode('off');
      return;
    }
    setMediaVideoMode('off');
    setMediaAiObserving({ observing: false, source: 'none', lastProcessedFrameSeq: null });
    updateStageMode('collapsed');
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

  const statusBadgeVariant =
    effectiveMode === 'off'
      ? 'neutral'
      : effectivePaused
        ? 'async'
        : effectiveAiObserving.observing
          ? 'allowed'
          : 'neutral';

  const statusBadgeLabel =
    effectiveMode === 'off'
      ? t('video:stage.aiIdle')
      : effectivePaused
        ? t('video:stage.aiPaused')
        : !effectiveAiObserving.observing
          ? t('video:stage.aiIdle')
          : effectiveAiObserving.source === 'screen' || effectiveMode === 'screen'
            ? t('video:stage.aiObservingScreen')
            : t('video:stage.aiObservingCamera');

  const sourceLabel =
    effectiveMode === 'camera'
      ? t('video:modes.camera')
      : effectiveMode === 'screen'
        ? t('video:modes.screen')
        : t('video:modes.off');

  if (effectiveStageMode === 'collapsed') {
    return (
      <section
        data-testid="video-stage"
        data-stage-mode="collapsed"
        aria-label={t('video:stage.title')}
        className={cn(
          'flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border-subtle bg-surface-card px-3 py-2',
          className,
        )}
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          {effectiveMode === 'camera' ? (
            <Camera size={16} weight="regular" className="shrink-0 text-accent-primary" aria-hidden="true" />
          ) : (
            <Monitor size={16} weight="regular" className="shrink-0 text-accent-primary" aria-hidden="true" />
          )}
          <span className="text-sm font-medium text-text-primary">{sourceLabel}</span>
          <Badge variant={statusBadgeVariant} data-testid="video-ai-observing-badge">
            {effectivePaused || effectiveMode === 'off' || !effectiveAiObserving.observing ? (
              <EyeSlash size={13} weight="bold" aria-hidden="true" />
            ) : (
              <Eye size={13} weight="bold" aria-hidden="true" />
            )}
            <span>{statusBadgeLabel}</span>
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {effectiveMode !== 'off' ? (
            <Button
              size="sm"
              variant={effectivePaused ? 'primary' : 'outline'}
              data-testid="video-pause-btn"
              aria-pressed={effectivePaused}
              onClick={handleTogglePause}
            >
              {effectivePaused ? (
                <Play size={14} weight="bold" aria-hidden="true" />
              ) : (
                <Pause size={14} weight="bold" aria-hidden="true" />
              )}
              <span>
                {effectivePaused
                  ? t('video:stage.resumeVision')
                  : t('video:stage.pauseVision')}
              </span>
            </Button>
          ) : null}

          <Button
            size="sm"
            variant="secondary"
            data-testid="video-expand-btn"
            onClick={() => updateStageMode('pip')}
          >
            <ArrowsOutSimple size={14} weight="bold" aria-hidden="true" />
            <span>{t('video:stage.collapsedPill')}</span>
          </Button>

          <Button
            size="sm"
            variant="outline"
            data-testid="video-split-toggle"
            onClick={() => updateStageMode('split')}
          >
            <span>{t('video:stage.expandSplit')}</span>
          </Button>

          {effectiveMode !== 'off' ? (
            <Button
              size="sm"
              variant="ghost"
              data-testid="video-stop-btn"
              onClick={handleStop}
              aria-label={t('video:stage.stopSharing')}
            >
              <X size={15} weight="bold" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </section>
    );
  }

  if (effectiveStageMode === 'pip') {
    return (
      <section
        data-testid="video-stage"
        data-stage-mode="pip"
        aria-label={t('video:stage.title')}
        className={cn(
          'w-full max-h-[24dvh] overflow-y-auto md:max-h-none md:overflow-visible md:w-[220px] lg:w-[300px] md:self-end',
          className,
        )}
      >
        <Card className="p-2.5 shadow-[var(--shadow-elevated)]">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="truncate text-xs font-semibold text-text-primary">
                {sourceLabel}
              </span>
            </div>

            <div className="flex items-center gap-1">
              <Button
                size="icon"
                variant="ghost"
                data-testid="video-minimize-btn"
                aria-label={t('video:stage.minimizePill')}
                title={t('video:stage.minimizePill')}
                onClick={() => updateStageMode('collapsed')}
                className="min-h-11 min-w-11 md:min-h-7 md:min-w-7 p-1"
              >
                <Minus size={14} weight="bold" aria-hidden="true" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                data-testid="video-stop-btn"
                aria-label={t('video:stage.stopSharing')}
                title={t('video:stage.stopSharing')}
                onClick={handleStop}
                className="min-h-11 min-w-11 md:min-h-7 md:min-w-7 p-1"
              >
                <X size={14} weight="bold" aria-hidden="true" />
              </Button>
            </div>
          </div>

          <VideoPreviewSurface
            stream={effectiveStream}
            videoMode={effectiveMode}
            videoPaused={effectivePaused}
            targetFps={targetFps}
            aiObserving={effectiveAiObserving}
            hardwareWarningKey={hardwareWarningKey}
            lastFrameMeta={lastFrameMeta}
            onDismissWarning={onDismissWarning}
            compact
            showPrivacyTip={effectiveMode === 'screen'}
          />

          <div className="mt-2 pt-2 border-t border-border-subtle">
            <VideoControlsBar
              videoMode={effectiveMode}
              videoPaused={effectivePaused}
              screenShareSupported={screenShareSupported}
              videoInputs={videoInputs}
              selectedCameraId={selectedCameraId}
              aiObserving={effectiveAiObserving}
              stageMode={effectiveStageMode}
              onSelectMode={onSelectMode}
              onTogglePause={onTogglePause}
              onSwitchCamera={onSwitchCamera}
              onToggleStageMode={updateStageMode}
              compact
            />
          </div>
        </Card>
      </section>
    );
  }

  return (
    <section
      data-testid="video-stage"
      data-stage-mode="split"
      aria-label={t('video:stage.title')}
      className={cn('w-full', className)}
    >
      <Card className="p-3 sm:p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-text-primary sm:text-base">
              {t('video:stage.title')}
            </h2>
            <Badge variant="neutral">{sourceLabel}</Badge>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {onSendCurrentFrame && effectiveMode !== 'off' && !effectivePaused ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="video-send-frame-btn"
                onClick={() => void onSendCurrentFrame()}
              >
                <PaperPlaneTilt size={14} weight="bold" aria-hidden="true" />
                <span>{t('video:stage.sendCurrentFrame')}</span>
              </Button>
            ) : null}

            <Button
              size="sm"
              variant="ghost"
              data-testid="video-minimize-btn"
              onClick={() => updateStageMode('collapsed')}
            >
              <Minus size={14} weight="bold" aria-hidden="true" />
              <span>{t('video:stage.minimizePill')}</span>
            </Button>

            {effectiveMode !== 'off' ? (
              <Button
                size="sm"
                variant="outline"
                data-testid="video-stop-btn"
                onClick={handleStop}
              >
                <X size={14} weight="bold" aria-hidden="true" />
                <span>{t('video:stage.stopSharing')}</span>
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <VideoPreviewSurface
            stream={effectiveStream}
            videoMode={effectiveMode}
            videoPaused={effectivePaused}
            targetFps={targetFps}
            aiObserving={effectiveAiObserving}
            hardwareWarningKey={hardwareWarningKey}
            lastFrameMeta={lastFrameMeta}
            onDismissWarning={onDismissWarning}
            showPrivacyTip
          />

          <VideoControlsBar
            videoMode={effectiveMode}
            videoPaused={effectivePaused}
            screenShareSupported={screenShareSupported}
            videoInputs={videoInputs}
            selectedCameraId={selectedCameraId}
            aiObserving={effectiveAiObserving}
            stageMode={effectiveStageMode}
            onSelectMode={onSelectMode}
            onTogglePause={onTogglePause}
            onSwitchCamera={onSwitchCamera}
            onToggleStageMode={updateStageMode}
          />
        </div>
      </Card>
    </section>
  );
}
