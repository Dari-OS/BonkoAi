import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AudioAnalyserService,
  AudioAnalyserSnapshot,
} from '@/adapters/media/audio-analyser.service';
import { cn } from '@/components/ui';
import type {
  ConnectionTopLevelState,
  TurnTakingPhase,
} from '@/machines/SessionMachineContext';

const BAR_COUNT = 20;
const REDUCED_MOTION_BAR_HEIGHTS = [6, 11, 16, 22, 14, 20, 12, 9, 6] as const;
const DEFAULT_WIDTH_PX = 144;
const DEFAULT_HEIGHT_PX = 36;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

interface VisualizerPalette {
  readonly localColor: string;
  readonly remoteColor: string;
  readonly neutralColor: string;
  readonly hairlineColor: string;
}

function readCssColor(
  styles: CSSStyleDeclaration | null,
  varName: string,
  fallback: string,
): string {
  if (!styles) {
    return fallback;
  }
  const value = styles.getPropertyValue(varName).trim();
  return value.length > 0 ? value : fallback;
}

function resolveCanvasPalette(element: HTMLElement | null): VisualizerPalette {
  const isDark =
    typeof document !== 'undefined' &&
    document.documentElement.classList.contains('dark');

  const fallbackLocal = isDark ? '#79BDF2' : '#164A73';
  const fallbackRemote = isDark ? '#86EFAC' : '#14532D';
  const fallbackNeutral = isDark ? '#B4B7BE' : '#54524D';
  const fallbackHairline = isDark ? '#757D8A' : '#7A766E';

  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return {
      localColor: fallbackLocal,
      remoteColor: fallbackRemote,
      neutralColor: fallbackNeutral,
      hairlineColor: fallbackHairline,
    };
  }

  const target = element ?? document.documentElement;
  const styles = window.getComputedStyle(target);

  return {
    localColor: readCssColor(styles, '--accent-primary', fallbackLocal),
    remoteColor: readCssColor(styles, '--status-allowed-fg', fallbackRemote),
    neutralColor: readCssColor(styles, '--text-secondary', fallbackNeutral),
    hairlineColor: readCssColor(styles, '--border-control', fallbackHairline),
  };
}

function queryReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia(REDUCED_MOTION_QUERY).matches;
  } catch {
    return false;
  }
}

function getDevicePixelRatio(): number {
  if (typeof window === 'undefined') {
    return 1;
  }
  const raw = window.devicePixelRatio;
  if (!Number.isFinite(raw) || raw <= 0) {
    return 1;
  }
  return Math.min(raw, 3);
}

function resolveIsActive(props: {
  readonly isActive?: boolean;
  readonly connectionStatus?: ConnectionTopLevelState;
  readonly turnState?: TurnTakingPhase;
  readonly analyserService?: AudioAnalyserService | null;
}): boolean {
  if (typeof props.isActive === 'boolean') {
    return props.isActive;
  }
  if (props.connectionStatus !== undefined || props.turnState !== undefined) {
    const connectedOk =
      props.connectionStatus === undefined || props.connectionStatus === 'connected';
    const turnActive =
      props.turnState === undefined
        ? true
        : props.turnState !== 'disabled' && props.turnState !== 'idle';
    return connectedOk && turnActive;
  }
  return Boolean(
    props.analyserService &&
      (props.analyserService.hasLocalStream() || props.analyserService.hasRemoteStream()),
  );
}

function getCanvas2dContext(
  canvas: HTMLCanvasElement | null,
): CanvasRenderingContext2D | null {
  if (!canvas || typeof canvas.getContext !== 'function') {
    return null;
  }
  try {
    return canvas.getContext('2d');
  } catch {
    return null;
  }
}

function drawVisualizerFrame(
  ctx: CanvasRenderingContext2D | null,
  width: number,
  height: number,
  dpr: number,
  snapshot: AudioAnalyserSnapshot,
  palette: VisualizerPalette,
  active: boolean,
  turnState: TurnTakingPhase | undefined,
  micMuted: boolean | undefined,
): void {
  if (!ctx || width <= 0 || height <= 0) {
    return;
  }

  if (typeof ctx.setTransform === 'function') {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  ctx.clearRect(0, 0, width, height);

  const padX = 4;
  const innerWidth = Math.max(8, width - padX * 2);
  const midY = Math.floor(height / 2) + 0.5;

  // Always anchor with a calm 1px hairline so idle states stay crisp and quiet.
  ctx.save();
  ctx.strokeStyle = palette.hairlineColor;
  ctx.lineWidth = 1;
  ctx.globalAlpha = active ? 0.35 : 0.65;
  ctx.beginPath();
  ctx.moveTo(padX, midY);
  ctx.lineTo(padX + innerWidth, midY);
  ctx.stroke();

  if (!active) {
    ctx.restore();
    return;
  }

  const localLevel = micMuted ? 0 : Math.min(1, Math.max(0, snapshot.localRms));
  const remoteLevel = Math.min(1, Math.max(0, snapshot.remoteRms));
  const bothActive = localLevel > 0.02 && remoteLevel > 0.02;

  let hasBands = false;
  for (let i = 0; i < snapshot.bands.length; i++) {
    if (snapshot.bands[i] > 0.001) {
      hasBands = true;
      break;
    }
  }

  const step = innerWidth / BAR_COUNT;
  const barWidth = Math.max(2, Math.floor(step * 0.55));
  const maxBarHeight = Math.max(4, height - 8);
  const dominantFallback = Math.max(localLevel, remoteLevel);

  let defaultColor = palette.neutralColor;
  if (remoteLevel > localLevel + 0.005 || (turnState === 'speaking' && localLevel <= 0.02)) {
    defaultColor = palette.remoteColor;
  } else if (localLevel > 0.005 || (turnState === 'listening' && !micMuted)) {
    defaultColor = palette.localColor;
  }

  ctx.globalAlpha = 1;
  for (let i = 0; i < BAR_COUNT; i++) {
    let rawLevel: number;
    if (hasBands) {
      rawLevel = snapshot.bands[i] ?? 0;
    } else if (dominantFallback > 0) {
      const envelope = 0.5 + 0.5 * Math.sin((Math.PI * (i + 0.5)) / BAR_COUNT);
      rawLevel = dominantFallback * envelope;
    } else {
      rawLevel = 0;
    }

    const scaled = rawLevel > 0.005 ? Math.min(1, Math.pow(rawLevel, 0.72) * 1.15) : 0;
    const barHeight = Math.max(2, Math.round(scaled * maxBarHeight));
    const barX = Math.round(padX + i * step + (step - barWidth) / 2);
    const barY = Math.round((height - barHeight) / 2);

    if (bothActive) {
      ctx.fillStyle = i % 2 === 0 ? palette.localColor : palette.remoteColor;
    } else if (scaled === 0) {
      ctx.fillStyle = palette.hairlineColor;
    } else {
      ctx.fillStyle = defaultColor;
    }

    ctx.fillRect(barX, barY, barWidth, barHeight);
  }

  ctx.restore();
}

export interface AudioVisualizerCanvasProps {
  readonly analyserService?: AudioAnalyserService | null;
  readonly turnState?: TurnTakingPhase;
  readonly connectionStatus?: ConnectionTopLevelState;
  readonly micMuted?: boolean;
  readonly isActive?: boolean;
  readonly className?: string;
}

/**
 * Zero-React-render 60fps Canvas 2D level meter reading AudioAnalyserService
 * snapshots into pre-allocated typed arrays. Automatically pauses when
 * document.hidden is true or when disconnected/idle, and renders a calm
 * static stepped indicator when prefers-reduced-motion: reduce is active.
 */
export function AudioVisualizerCanvas({
  analyserService,
  turnState,
  connectionStatus,
  micMuted,
  isActive,
  className,
}: AudioVisualizerCanvasProps) {
  const { t } = useTranslation('voice');
  const [prefersReducedMotion, setPrefersReducedMotion] = React.useState<boolean>(() =>
    queryReducedMotion(),
  );

  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const snapshotRef = React.useRef<AudioAnalyserSnapshot>({
    localRms: 0,
    remoteRms: 0,
    bands: new Float32Array(BAR_COUNT),
  });
  const sizeRef = React.useRef<{ width: number; height: number; dpr: number }>({
    width: DEFAULT_WIDTH_PX,
    height: DEFAULT_HEIGHT_PX,
    dpr: getDevicePixelRatio(),
  });
  const paletteRef = React.useRef<VisualizerPalette>(resolveCanvasPalette(null));
  const rafIdRef = React.useRef<number | null>(null);
  const isHiddenRef = React.useRef<boolean>(
    typeof document !== 'undefined' ? document.hidden : false,
  );

  const activeResolved = resolveIsActive({
    isActive,
    connectionStatus,
    turnState,
    analyserService,
  });
  const shouldAnimate = activeResolved && !prefersReducedMotion;

  const runtimeRef = React.useRef({
    shouldAnimate,
    turnState,
    micMuted,
    analyserService,
  });
  runtimeRef.current = {
    shouldAnimate,
    turnState,
    micMuted,
    analyserService,
  };

  // Subscribe to prefers-reduced-motion changes.
  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(REDUCED_MOTION_QUERY);
    setPrefersReducedMotion(mql.matches);

    const onChange = (event: MediaQueryListEvent) => {
      setPrefersReducedMotion(event.matches);
    };

    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    if (typeof mql.addListener === 'function') {
      mql.addListener(onChange);
      return () => mql.removeListener(onChange);
    }
    return undefined;
  }, []);

  // Track active theme changes via document root class/style mutations.
  React.useEffect(() => {
    const refreshPalette = () => {
      paletteRef.current = resolveCanvasPalette(containerRef.current);
      if (!runtimeRef.current.shouldAnimate && canvasRef.current) {
        const ctx = getCanvas2dContext(canvasRef.current);
        const { width, height, dpr } = sizeRef.current;
        drawVisualizerFrame(
          ctx,
          width,
          height,
          dpr,
          snapshotRef.current,
          paletteRef.current,
          false,
          runtimeRef.current.turnState,
          runtimeRef.current.micMuted,
        );
      }
    };

    refreshPalette();

    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') {
      return;
    }
    const observer = new MutationObserver(refreshPalette);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    return () => observer.disconnect();
  }, []);

  // Observe container dimensions and devicePixelRatio cleanly without React re-renders.
  React.useEffect(() => {
    if (prefersReducedMotion) {
      return;
    }

    const syncCanvasDimensions = (rectWidth?: number, rectHeight?: number) => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) {
        return;
      }

      const rect =
        rectWidth === undefined || rectHeight === undefined
          ? container.getBoundingClientRect()
          : null;
      const nextWidth = Math.max(
        1,
        Math.round((rectWidth ?? rect?.width ?? 0) || DEFAULT_WIDTH_PX),
      );
      const nextHeight = Math.max(
        1,
        Math.round((rectHeight ?? rect?.height ?? 0) || DEFAULT_HEIGHT_PX),
      );
      const nextDpr = getDevicePixelRatio();

      sizeRef.current = { width: nextWidth, height: nextHeight, dpr: nextDpr };

      const targetPixelWidth = Math.max(1, Math.round(nextWidth * nextDpr));
      const targetPixelHeight = Math.max(1, Math.round(nextHeight * nextDpr));
      if (canvas.width !== targetPixelWidth) {
        canvas.width = targetPixelWidth;
      }
      if (canvas.height !== targetPixelHeight) {
        canvas.height = targetPixelHeight;
      }

      if (!runtimeRef.current.shouldAnimate || isHiddenRef.current) {
        const ctx = getCanvas2dContext(canvas);
        drawVisualizerFrame(
          ctx,
          nextWidth,
          nextHeight,
          nextDpr,
          snapshotRef.current,
          paletteRef.current,
          false,
          runtimeRef.current.turnState,
          runtimeRef.current.micMuted,
        );
      }
    };

    syncCanvasDimensions();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && containerRef.current) {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) {
          syncCanvasDimensions(entry.contentRect.width, entry.contentRect.height);
        } else {
          syncCanvasDimensions();
        }
      });
      resizeObserver.observe(containerRef.current);
    }

    const handleWindowResize = () => {
      syncCanvasDimensions();
    };
    window.addEventListener('resize', handleWindowResize);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', handleWindowResize);
    };
  }, [prefersReducedMotion]);

  // Manage 60fps requestAnimationFrame loop, pausing on hidden tabs or idle/disconnected.
  React.useEffect(() => {
    const cancelPendingFrame = () => {
      if (rafIdRef.current !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };

    if (prefersReducedMotion) {
      cancelPendingFrame();
      return;
    }

    const renderSingleIdleFrame = () => {
      snapshotRef.current.localRms = 0;
      snapshotRef.current.remoteRms = 0;
      snapshotRef.current.bands.fill(0);
      const canvas = canvasRef.current;
      if (!canvas) {
        return;
      }
      const ctx = getCanvas2dContext(canvas);
      const { width, height, dpr } = sizeRef.current;
      drawVisualizerFrame(
        ctx,
        width,
        height,
        dpr,
        snapshotRef.current,
        paletteRef.current,
        false,
        runtimeRef.current.turnState,
        runtimeRef.current.micMuted,
      );
    };

    const tick = () => {
      rafIdRef.current = null;
      const current = runtimeRef.current;
      if (!current.shouldAnimate || isHiddenRef.current) {
        return;
      }

      if (current.analyserService) {
        current.analyserService.readSnapshot(snapshotRef.current);
      } else {
        snapshotRef.current.localRms = 0;
        snapshotRef.current.remoteRms = 0;
        snapshotRef.current.bands.fill(0);
      }

      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = getCanvas2dContext(canvas);
        const { width, height, dpr } = sizeRef.current;
        drawVisualizerFrame(
          ctx,
          width,
          height,
          dpr,
          snapshotRef.current,
          paletteRef.current,
          true,
          current.turnState,
          current.micMuted,
        );
      }

      if (runtimeRef.current.shouldAnimate && !isHiddenRef.current) {
        rafIdRef.current = window.requestAnimationFrame(tick);
      }
    };

    const startOrPauseLoop = () => {
      if (typeof document !== 'undefined') {
        isHiddenRef.current = document.hidden;
      }
      if (!runtimeRef.current.shouldAnimate) {
        cancelPendingFrame();
        renderSingleIdleFrame();
        return;
      }
      if (isHiddenRef.current) {
        cancelPendingFrame();
        return;
      }
      if (rafIdRef.current === null && typeof window !== 'undefined') {
        rafIdRef.current = window.requestAnimationFrame(tick);
      }
    };

    startOrPauseLoop();

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', startOrPauseLoop);
    }

    return () => {
      cancelPendingFrame();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', startOrPauseLoop);
      }
    };
  }, [shouldAnimate, prefersReducedMotion, analyserService, turnState, micMuted]);

  const reducedMotionBarClass =
    turnState === 'speaking'
      ? 'bg-status-allowed-fg'
      : turnState === 'listening' && !micMuted
        ? 'bg-accent-primary'
        : 'bg-text-secondary';

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={
        prefersReducedMotion
          ? t('controls.visualizerReducedMotionLabel')
          : t('controls.visualizerAria')
      }
      data-testid="audio-visualizer-canvas"
      data-reduced-motion={prefersReducedMotion ? 'true' : 'false'}
      data-active={activeResolved ? 'true' : 'false'}
      className={cn(
        'relative flex h-9 min-w-[96px] items-center justify-center overflow-hidden rounded-[6px] border border-border-subtle bg-surface-card px-1.5',
        className,
      )}
    >
      {prefersReducedMotion ? (
        <div
          data-testid="audio-visualizer-reduced-motion"
          aria-hidden="true"
          className="flex h-full w-full items-center justify-center gap-1 px-1"
        >
          {activeResolved ? (
            REDUCED_MOTION_BAR_HEIGHTS.map((barHeight, index) => (
              <span
                key={index}
                style={{ height: `${barHeight}px` }}
                className={cn('w-0.5 rounded-[1px]', reducedMotionBarClass)}
              />
            ))
          ) : (
            <span className="h-px w-full bg-border-control/70" />
          )}
        </div>
      ) : (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="block h-full w-full"
        />
      )}
    </div>
  );
}
