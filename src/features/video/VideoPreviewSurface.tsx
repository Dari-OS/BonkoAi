import * as React from 'react';
import {
  Camera,
  Monitor,
  PauseCircle,
  ShieldCheck,
  Warning,
  X,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, cn } from '@/components/ui';
import {
  useMediaStore,
  type AiObservingState,
  type TargetFps,
  type VideoMode,
} from '@/stores/mediaStore';

export interface VideoFrameMetadataView {
  readonly frameSeq?: number | null;
  readonly capturedAtMs?: number;
  readonly width?: number;
  readonly height?: number;
}

export interface VideoPreviewSurfaceProps {
  readonly stream?: MediaStream | null;
  readonly videoMode?: VideoMode;
  readonly videoPaused?: boolean;
  readonly targetFps?: TargetFps;
  readonly aiObserving?: AiObservingState;
  readonly hardwareWarningKey?: string | null;
  readonly lastFrameMeta?: VideoFrameMetadataView;
  readonly compact?: boolean;
  readonly showPrivacyTip?: boolean;
  readonly onDismissWarning?: () => void;
  readonly className?: string;
}

function getTrackDimensions(
  stream: MediaStream | null,
): { readonly width: number; readonly height: number } | null {
  if (!stream || typeof stream.getVideoTracks !== 'function') {
    return null;
  }
  const track = stream.getVideoTracks()[0];
  if (!track || typeof track.getSettings !== 'function') {
    return null;
  }
  const settings = track.getSettings();
  if (
    typeof settings.width === 'number' &&
    settings.width > 0 &&
    typeof settings.height === 'number' &&
    settings.height > 0
  ) {
    return { width: settings.width, height: settings.height };
  }
  return null;
}

function formatCapturedTime(capturedAtMs: number | undefined, locale: string): string | null {
  if (capturedAtMs === undefined || !Number.isFinite(capturedAtMs)) {
    return null;
  }
  try {
    return new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date(capturedAtMs));
  } catch {
    return null;
  }
}

export function VideoPreviewSurface({
  stream,
  videoMode,
  videoPaused,
  targetFps,
  aiObserving,
  hardwareWarningKey,
  lastFrameMeta,
  compact = false,
  showPrivacyTip = true,
  onDismissWarning,
  className,
}: VideoPreviewSurfaceProps) {
  const { t, i18n } = useTranslation(['video', 'settings', 'common']);

  const storeStream = useMediaStore((state) => state.localVideoStream);
  const storeMode = useMediaStore((state) => state.videoMode);
  const storePaused = useMediaStore((state) => state.videoPaused);
  const storeFps = useMediaStore((state) => state.targetFps);
  const storeAiObserving = useMediaStore((state) => state.aiObserving);
  const storeWarningKey = useMediaStore((state) => state.hardwareWarningKey);
  const setHardwareWarning = useMediaStore((state) => state.setHardwareWarning);

  const effectiveStream = stream !== undefined ? stream : storeStream;
  const effectiveMode = videoMode ?? storeMode;
  const effectivePaused = videoPaused ?? storePaused;
  const effectiveTargetFps = targetFps ?? storeFps;
  const effectiveAiObserving = aiObserving ?? storeAiObserving;
  const effectiveWarningKey =
    hardwareWarningKey !== undefined ? hardwareWarningKey : storeWarningKey;

  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const [measuredSize, setMeasuredSize] = React.useState<{
    readonly width: number;
    readonly height: number;
  } | null>(null);

  React.useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) {
      return;
    }

    videoEl.muted = true;
    videoEl.playsInline = true;

    if (videoEl.srcObject !== effectiveStream) {
      videoEl.srcObject = effectiveStream ?? null;
    }

    if (!effectiveStream) {
      setMeasuredSize(null);
      return;
    }

    if (!effectivePaused && typeof videoEl.play === 'function') {
      try {
        const playResult = videoEl.play();
        if (playResult && typeof playResult.catch === 'function') {
          void playResult.catch(() => {
            // Headless environments or deferred autoplay should not raise unhandled rejections.
          });
        }
      } catch {
        // Ignore synchronous play errors in simulated DOM environments.
      }
    }
  }, [effectiveStream, effectivePaused]);

  React.useEffect(() => {
    const videoEl = videoRef.current;
    return () => {
      if (videoEl && videoEl.srcObject) {
        videoEl.srcObject = null;
      }
    };
  }, []);

  const handleVideoMetadata = React.useCallback(() => {
    const videoEl = videoRef.current;
    if (!videoEl) {
      return;
    }
    if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
      setMeasuredSize({ width: videoEl.videoWidth, height: videoEl.videoHeight });
    }
  }, []);

  const trackSize = React.useMemo(
    () => getTrackDimensions(effectiveStream),
    [effectiveStream],
  );

  const frameWidth = lastFrameMeta?.width ?? measuredSize?.width ?? trackSize?.width ?? null;
  const frameHeight = lastFrameMeta?.height ?? measuredSize?.height ?? trackSize?.height ?? null;
  const lastFrameSeq =
    lastFrameMeta?.frameSeq !== undefined
      ? lastFrameMeta.frameSeq
      : effectiveAiObserving.lastProcessedFrameSeq;

  const fpsToken = effectiveTargetFps > 0 ? effectiveTargetFps : '1-2';
  const fpsAriaLabel = t('settings:video.fpsInfoLabel', { fps: fpsToken });

  const capturedTime = formatCapturedTime(lastFrameMeta?.capturedAtMs, i18n.language || 'de-AT');
  const frameTimeOrSeq =
    lastFrameSeq !== null && lastFrameSeq !== undefined
      ? capturedTime
        ? `${capturedTime} (#${lastFrameSeq})`
        : `#${lastFrameSeq}`
      : capturedTime;

  const previewAlt =
    effectiveMode === 'camera'
      ? t('video:stage.cameraPreviewAlt')
      : t('video:stage.screenPreviewAlt');

  const isTrackEndedWarning =
    effectiveWarningKey === 'errors.trackEndedByBrowser' ||
    effectiveWarningKey === 'video:errors.trackEndedByBrowser';

  const handleDismissWarning = () => {
    if (onDismissWarning) {
      onDismissWarning();
    } else {
      setHardwareWarning(null);
    }
  };

  const showLastFrameDetails = lastFrameSeq !== null && lastFrameSeq !== undefined;

  return (
    <div
      data-testid="video-preview-surface"
      className={cn('flex flex-col gap-2', className)}
    >
      <div className="relative aspect-video w-full overflow-hidden rounded-[8px] border border-border-subtle bg-surface-rail">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          onLoadedMetadata={handleVideoMetadata}
          onResize={handleVideoMetadata}
          aria-label={previewAlt}
          aria-hidden={effectivePaused || !effectiveStream ? true : undefined}
          className={cn(
            'aspect-video h-full w-full object-contain transition-opacity duration-150',
            effectivePaused || !effectiveStream ? 'opacity-0' : 'opacity-100',
          )}
        />

        {effectivePaused ? (
          <div
            data-testid="video-paused-placeholder"
            role="status"
            className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-surface-rail px-3 text-center"
          >
            <PauseCircle
              size={compact ? 22 : 28}
              weight="regular"
              className="text-status-async-wait-fg"
              aria-hidden="true"
            />
            <span className="text-xs font-semibold text-text-primary sm:text-sm">
              {t('video:stage.aiPaused')}
            </span>
            {!compact ? (
              <span className="max-w-[36ch] text-xs leading-snug text-text-secondary de-compound-wrap">
                {t('video:privacy.tabShareTip')}
              </span>
            ) : null}
          </div>
        ) : !effectiveStream ? (
          <div
            data-testid="video-empty-placeholder"
            className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-surface-rail px-3 text-center"
          >
            {effectiveMode === 'camera' ? (
              <Camera
                size={compact ? 22 : 28}
                weight="regular"
                className="text-text-secondary"
                aria-hidden="true"
              />
            ) : (
              <Monitor
                size={compact ? 22 : 28}
                weight="regular"
                className="text-text-secondary"
                aria-hidden="true"
              />
            )}
            <span className="text-xs font-medium text-text-secondary">
              {effectiveMode === 'off' ? t('video:stage.aiIdle') : previewAlt}
            </span>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant="neutral"
            data-testid="video-fps-indicator"
            title={fpsAriaLabel}
            aria-label={fpsAriaLabel}
            className="font-mono tabular-nums"
          >
            {`${fpsToken} fps`}
          </Badge>
          {!compact ? (
            <span className="text-xs text-text-secondary de-compound-wrap">
              {fpsAriaLabel}
            </span>
          ) : null}
        </div>

        <div
          data-testid="video-last-frame-info"
          className="font-mono text-xs tabular-nums text-text-secondary"
        >
          {showLastFrameDetails ? (
            frameWidth !== null && frameHeight !== null ? (
              <span>
                {t('video:stage.lastFrameLabel', {
                  time: frameTimeOrSeq ?? '',
                  width: frameWidth,
                  height: frameHeight,
                })}
              </span>
            ) : (
              <span>{frameTimeOrSeq}</span>
            )
          ) : (
            <span className="font-sans">
              {effectivePaused
                ? t('video:stage.aiPaused')
                : effectiveStream
                  ? t('common:states.ready')
                  : t('video:stage.aiIdle')}
            </span>
          )}
        </div>
      </div>

      {isTrackEndedWarning ? (
        <div
          role="status"
          data-testid="video-track-ended-alert"
          className="flex items-center justify-between gap-2 rounded-[8px] bg-status-async-wait-bg px-3 py-2 text-status-async-wait-fg"
        >
          <div className="flex items-start gap-2">
            <Warning size={16} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="text-xs leading-snug de-compound-wrap">
              {t('video:errors.trackEndedByBrowser')}
            </span>
          </div>
          <Button
            size="icon"
            variant="ghost"
            onClick={handleDismissWarning}
            aria-label={t('common:actions.close')}
            className="min-h-8 min-w-8 p-1 text-status-async-wait-fg"
          >
            <X size={14} weight="bold" aria-hidden="true" />
          </Button>
        </div>
      ) : null}

      {showPrivacyTip ? (
        compact ? (
          <div
            data-testid="video-privacy-tip"
            title={t('video:privacy.sensitiveFormTip')}
            className="flex items-center gap-1.5 text-xs text-text-secondary"
          >
            <ShieldCheck
              size={14}
              weight="regular"
              className="shrink-0 text-accent-primary"
              aria-hidden="true"
            />
            <span className="truncate">{t('video:privacy.tabShareTip')}</span>
          </div>
        ) : (
          <div
            data-testid="video-privacy-tip"
            role="note"
            className="flex items-start gap-2.5 rounded-[8px] bg-surface-rail px-3 py-2 text-xs leading-relaxed text-text-secondary"
          >
            <ShieldCheck
              size={16}
              weight="regular"
              className="mt-0.5 shrink-0 text-accent-primary"
              aria-hidden="true"
            />
            <div className="flex flex-col gap-0.5">
              <span className="font-semibold text-text-primary de-compound-wrap">
                {t('video:privacy.sensitiveFormTitle')}
              </span>
              <span className="de-compound-wrap">
                {t('video:privacy.sensitiveFormTip')}
              </span>
            </div>
          </div>
        )
      ) : null}
    </div>
  );
}
