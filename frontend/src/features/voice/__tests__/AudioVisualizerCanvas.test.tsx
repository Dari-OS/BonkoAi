import * as React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import type {
  AudioAnalyserService,
  AudioAnalyserSnapshot,
} from '@/adapters/media/audio-analyser.service';
import { AudioVisualizerCanvas } from '../AudioVisualizerCanvas';

interface MockCanvas2D {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  globalAlpha: number;
  setTransform: ReturnType<typeof vi.fn>;
  clearRect: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  beginPath: ReturnType<typeof vi.fn>;
  moveTo: ReturnType<typeof vi.fn>;
  lineTo: ReturnType<typeof vi.fn>;
  stroke: ReturnType<typeof vi.fn>;
  fillRect: ReturnType<typeof vi.fn>;
}

function createMockCanvasContext(): MockCanvas2D {
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn(),
  };
}

function installMatchMediaMock(initialReducedMotion: boolean) {
  let matches = initialReducedMotion;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  const mql = {
    get matches() {
      return matches;
    },
    media: '(prefers-reduced-motion: reduce)',
    onchange: null,
    addEventListener: vi.fn((_type: string, cb: (event: MediaQueryListEvent) => void) => {
      listeners.add(cb);
    }),
    removeEventListener: vi.fn((_type: string, cb: (event: MediaQueryListEvent) => void) => {
      listeners.delete(cb);
    }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };

  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => mql as unknown as MediaQueryList),
  );

  return {
    setMatches(next: boolean) {
      matches = next;
      const event = { matches: next, media: mql.media } as MediaQueryListEvent;
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
  };
}

function installRafHarness() {
  let nextId = 1;
  const pending = new Map<number, FrameRequestCallback>();

  const rafSpy = vi.fn((cb: FrameRequestCallback) => {
    const id = nextId++;
    pending.set(id, cb);
    return id;
  });
  const cancelSpy = vi.fn((id: number) => {
    pending.delete(id);
  });

  vi.stubGlobal('requestAnimationFrame', rafSpy);
  vi.stubGlobal('cancelAnimationFrame', cancelSpy);

  return {
    rafSpy,
    cancelSpy,
    pendingCount: () => pending.size,
    flushFrames: (count: number) => {
      for (let i = 0; i < count; i++) {
        const entries = [...pending.entries()];
        if (entries.length === 0) {
          break;
        }
        const [id, cb] = entries[0];
        pending.delete(id);
        cb(performance.now());
      }
    },
  };
}

function installMockResizeObserver() {
  const observedCallbacks: ResizeObserverCallback[] = [];
  const disconnectSpy = vi.fn();
  const observeSpy = vi.fn();

  class MockResizeObserver {
    constructor(cb: ResizeObserverCallback) {
      observedCallbacks.push(cb);
    }
    observe = observeSpy;
    unobserve = vi.fn();
    disconnect = disconnectSpy;
  }

  vi.stubGlobal('ResizeObserver', MockResizeObserver);

  return {
    observeSpy,
    disconnectSpy,
    triggerResize(width: number, height: number) {
      for (const cb of observedCallbacks) {
        cb(
          [
            {
              contentRect: { width, height } as DOMRectReadOnly,
            } as ResizeObserverEntry,
          ],
          {} as ResizeObserver,
        );
      }
    },
  };
}

describe('AudioVisualizerCanvas', () => {
  let hiddenValue = false;

  beforeEach(async () => {
    await i18n.changeLanguage('de-AT');
    document.documentElement.classList.remove('dark');
    hiddenValue = false;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => hiddenValue,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.documentElement.classList.remove('dark');
  });

  it('drives 60fps Canvas 2D bars via readSnapshot with ZERO React re-renders and reuses one Float32Array', () => {
    installMatchMediaMock(false);
    const raf = installRafHarness();
    const resizeMock = installMockResizeObserver();

    const mockCtx = createMockCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      mockCtx as unknown as CanvasRenderingContext2D,
    );
    Object.defineProperty(window, 'devicePixelRatio', {
      configurable: true,
      value: 2,
    });

    const bandRefs = new Set<Float32Array>();
    let nextLocal = 0.65;
    let nextRemote = 0;

    const analyserService = {
      hasLocalStream: () => true,
      hasRemoteStream: () => false,
      readSnapshot: vi.fn((out: AudioAnalyserSnapshot) => {
        bandRefs.add(out.bands);
        out.localRms = nextLocal;
        out.remoteRms = nextRemote;
        out.bands.fill(Math.max(nextLocal, nextRemote));
      }),
    } as unknown as AudioAnalyserService;

    let renderCount = 0;
    const onRender: React.ProfilerOnRenderCallback = () => {
      renderCount += 1;
    };

    render(
      <React.Profiler id="visualizer" onRender={onRender}>
        <AudioVisualizerCanvas
          analyserService={analyserService}
          connectionStatus="connected"
          turnState="listening"
          micMuted={false}
        />
      </React.Profiler>,
    );

    expect(renderCount).toBe(1);
    expect(resizeMock.observeSpy).toHaveBeenCalledTimes(1);

    // Resize updates backing canvas dimensions by DPR without React re-render
    resizeMock.triggerResize(180, 40);
    const canvas = screen.getByTestId('audio-visualizer-canvas').querySelector('canvas');
    expect(canvas?.width).toBe(360);
    expect(canvas?.height).toBe(80);
    expect(renderCount).toBe(1);

    // Run 60 animation frames: first 30 local mic (Danube Ink), next 30 AI speech (Spruce Green)
    raf.flushFrames(30);
    expect(mockCtx.fillStyle).toBe('#164A73');

    nextLocal = 0;
    nextRemote = 0.72;
    raf.flushFrames(30);
    expect(mockCtx.fillStyle).toBe('#14532D');

    expect(analyserService.readSnapshot).toHaveBeenCalledTimes(60);
    expect(bandRefs.size).toBe(1);
    expect(renderCount).toBe(1);
  });

  it('pauses rAF when disconnected, idle, or document.hidden === true and draws a calm hairline', () => {
    installMatchMediaMock(false);
    const raf = installRafHarness();
    installMockResizeObserver();

    const mockCtx = createMockCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      mockCtx as unknown as CanvasRenderingContext2D,
    );

    const analyserService = {
      hasLocalStream: () => true,
      hasRemoteStream: () => false,
      readSnapshot: vi.fn(),
    } as unknown as AudioAnalyserService;

    const { rerender } = render(
      <AudioVisualizerCanvas
        analyserService={analyserService}
        connectionStatus="disconnected"
        turnState="disabled"
      />,
    );

    expect(raf.pendingCount()).toBe(0);
    expect(mockCtx.stroke).toHaveBeenCalled();
    expect(mockCtx.fillRect).not.toHaveBeenCalled();

    // Idle while connected still pauses rAF and draws calm hairline
    rerender(
      <AudioVisualizerCanvas
        analyserService={analyserService}
        connectionStatus="connected"
        turnState="idle"
      />,
    );
    expect(raf.pendingCount()).toBe(0);

    // Speaking activates rAF loop
    rerender(
      <AudioVisualizerCanvas
        analyserService={analyserService}
        connectionStatus="connected"
        turnState="speaking"
      />,
    );
    expect(raf.pendingCount()).toBe(1);

    // Tab becomes hidden -> pauses rAF immediately
    hiddenValue = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(raf.pendingCount()).toBe(0);
    expect(raf.cancelSpy).toHaveBeenCalled();

    // Tab becomes visible again -> resumes rAF
    hiddenValue = false;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(raf.pendingCount()).toBe(1);
  });

  it('renders a static reduced-motion fallback without rAF and handles missing Canvas/ResizeObserver safely', () => {
    const mediaMock = installMatchMediaMock(true);
    const raf = installRafHarness();

    // Simulate missing ResizeObserver and null Canvas context
    vi.stubGlobal('ResizeObserver', undefined);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    const analyserService = {
      hasLocalStream: () => true,
      hasRemoteStream: () => false,
      readSnapshot: vi.fn(),
    } as unknown as AudioAnalyserService;

    render(
      <AudioVisualizerCanvas
        analyserService={analyserService}
        connectionStatus="connected"
        turnState="listening"
      />,
    );

    const root = screen.getByTestId('audio-visualizer-canvas');
    expect(root).toHaveAttribute('data-reduced-motion', 'true');
    expect(root).toHaveAttribute(
      'aria-label',
      'Statische Pegelanzeige (reduzierte Bewegung aktiv)',
    );
    expect(screen.getByTestId('audio-visualizer-reduced-motion')).toBeInTheDocument();
    expect(root.querySelector('canvas')).toBeNull();
    expect(raf.rafSpy).not.toHaveBeenCalled();
    expect(analyserService.readSnapshot).not.toHaveBeenCalled();

    // Toggling prefers-reduced-motion off transitions cleanly without throwing even with null canvas context
    act(() => {
      mediaMock.setMatches(false);
    });
    expect(root).toHaveAttribute('data-reduced-motion', 'false');
    expect(root.querySelector('canvas')).toBeInTheDocument();
    expect(raf.rafSpy).toHaveBeenCalled();
    expect(() => raf.flushFrames(3)).not.toThrow();
  });

  it('switches dynamically to Dark mode palette tokens', () => {
    installMatchMediaMock(false);
    const raf = installRafHarness();
    installMockResizeObserver();

    const mockCtx = createMockCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      mockCtx as unknown as CanvasRenderingContext2D,
    );

    const analyserService = {
      hasLocalStream: () => true,
      hasRemoteStream: () => false,
      readSnapshot: vi.fn((out: AudioAnalyserSnapshot) => {
        out.localRms = 0.7;
        out.remoteRms = 0;
        out.bands.fill(0.7);
      }),
    } as unknown as AudioAnalyserService;

    document.documentElement.classList.add('dark');

    render(
      <AudioVisualizerCanvas
        analyserService={analyserService}
        connectionStatus="connected"
        turnState="listening"
      />,
    );

    raf.flushFrames(1);
    expect(mockCtx.fillStyle).toBe('#79BDF2');
  });
});
