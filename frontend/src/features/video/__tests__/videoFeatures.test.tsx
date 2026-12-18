import * as React from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import i18n from '@/i18n';
import { TooltipProvider } from '@/components/ui';
import { useMediaStore, type MediaDeviceItem } from '@/stores/mediaStore';
import { useUiStore } from '@/stores/uiStore';
import {
  VideoControlsBar,
  VideoPreviewSurface,
  VideoStage,
  VisionTriggerControl,
} from '@/features/video';

function createMockStream(
  id = 'mock-video-stream-1',
  settings: { width?: number; height?: number } = { width: 1280, height: 720 },
): MediaStream {
  const mockTrack = {
    kind: 'video',
    id: `${id}-track`,
    enabled: true,
    stop: vi.fn(),
    getSettings: () => settings,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as MediaStreamTrack;

  return {
    id,
    getTracks: () => [mockTrack],
    getVideoTracks: () => [mockTrack],
    getAudioTracks: () => [],
  } as unknown as MediaStream;
}

function renderWithProviders(ui: React.ReactElement) {
  return render(
    <I18nextProvider i18n={i18n}>
      <TooltipProvider delayDuration={0}>{ui}</TooltipProvider>
    </I18nextProvider>,
  );
}

describe('features/video components', () => {
  beforeAll(async () => {
    if (typeof HTMLElement !== 'undefined') {
      if (!HTMLElement.prototype.hasPointerCapture) {
        HTMLElement.prototype.hasPointerCapture = () => false;
      }
      if (!HTMLElement.prototype.setPointerCapture) {
        HTMLElement.prototype.setPointerCapture = () => {};
      }
      if (!HTMLElement.prototype.releasePointerCapture) {
        HTMLElement.prototype.releasePointerCapture = () => {};
      }
      if (!HTMLElement.prototype.scrollIntoView) {
        HTMLElement.prototype.scrollIntoView = () => {};
      }
    }
    if (typeof HTMLMediaElement !== 'undefined') {
      HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
    }
    await i18n.changeLanguage('de-AT');
  });

  beforeEach(async () => {
    await i18n.changeLanguage('de-AT');
    useMediaStore.getState().resetSessionMedia();
    useMediaStore.setState({
      audioInputs: [],
      audioOutputs: [],
      videoInputs: [],
      selectedDeviceIds: { audioinput: null, audiooutput: null, videoinput: null },
      screenShareSupported: true,
      speakerSelectionSupported: false,
    });
    useUiStore.getState().resetUiPrefs();
  });

  describe('VideoPreviewSurface', () => {
    it('binds localVideoStream to an intrinsic 16:9 playsInline muted video element, renders fps & frame info, and shows privacy tip', () => {
      const stream = createMockStream('stream-finanzonline', { width: 1280, height: 720 });
      useMediaStore.setState({
        videoMode: 'screen',
        videoPaused: false,
        targetFps: 2,
        localVideoStream: stream,
        aiObserving: { observing: true, source: 'screen', lastProcessedFrameSeq: 17 },
      });

      const { container } = renderWithProviders(<VideoPreviewSurface />);

      expect(screen.getByTestId('video-preview-surface')).toBeInTheDocument();
      const videoEl = container.querySelector('video') as HTMLVideoElement | null;
      expect(videoEl).not.toBeNull();
      expect(videoEl!.className).toContain('aspect-video');
      expect(videoEl!.muted).toBe(true);
      expect(videoEl!.playsInline).toBe(true);
      expect(videoEl!.srcObject).toBe(stream);

      expect(screen.getByTestId('video-fps-indicator')).toHaveTextContent('2 fps');
      expect(screen.getByTestId('video-last-frame-info')).toHaveTextContent('#17');
      expect(screen.getByTestId('video-last-frame-info')).toHaveTextContent('1280x720');
      expect(screen.getByTestId('video-privacy-tip')).toHaveTextContent('FinanzOnline');
    });

    it('renders clean paused placeholder when videoPaused is true while preserving 16:9 layout', () => {
      const stream = createMockStream('stream-paused');
      useMediaStore.setState({
        videoMode: 'screen',
        videoPaused: true,
        targetFps: 1,
        localVideoStream: stream,
        aiObserving: { observing: false, source: 'none', lastProcessedFrameSeq: 4 },
      });

      const { container } = renderWithProviders(<VideoPreviewSurface />);

      const videoEl = container.querySelector('video');
      expect(videoEl).not.toBeNull();
      expect(videoEl!.className).toContain('aspect-video');
      expect(screen.getByTestId('video-paused-placeholder')).toHaveTextContent(
        'Bildübertragung pausiert',
      );
      expect(screen.getByTestId('video-fps-indicator')).toHaveTextContent('1 fps');
    });

    it('renders browser-ended share alert and dismisses cleanly', async () => {
      const user = userEvent.setup();
      useMediaStore.setState({
        videoMode: 'off',
        hardwareWarningKey: 'errors.trackEndedByBrowser',
      });

      renderWithProviders(<VideoPreviewSurface />);
      const alert = screen.getByTestId('video-track-ended-alert');
      expect(alert).toHaveTextContent('Die Freigabe wurde über das Browser-Menü beendet.');

      const dismissBtn = alert.querySelector('button');
      expect(dismissBtn).not.toBeNull();
      await user.click(dismissBtn!);

      expect(useMediaStore.getState().hardwareWarningKey).toBeNull();
      expect(screen.queryByTestId('video-track-ended-alert')).not.toBeInTheDocument();
    });
  });

  describe('VideoControlsBar', () => {
    it('supports mutually exclusive Off / Camera / Screen actions and updates mediaStore defaults when callbacks omitted', async () => {
      const user = userEvent.setup();
      renderWithProviders(<VideoControlsBar />);

      const offBtn = screen.getByTestId('video-mode-off');
      const camBtn = screen.getByTestId('video-mode-camera');
      const screenBtn = screen.getByTestId('video-mode-screen');

      expect(offBtn).toHaveAttribute('aria-pressed', 'true');
      expect(camBtn).toHaveAttribute('aria-pressed', 'false');
      expect(screenBtn).toHaveAttribute('aria-pressed', 'false');

      await user.click(camBtn);
      expect(useMediaStore.getState().videoMode).toBe('camera');
      expect(useMediaStore.getState().aiObserving).toMatchObject({
        observing: true,
        source: 'camera',
      });
      expect(camBtn).toHaveAttribute('aria-pressed', 'true');
      expect(screenBtn).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByTestId('video-ai-observing-badge')).toHaveTextContent('KI sieht Kamera');

      await user.click(screenBtn);
      expect(useMediaStore.getState().videoMode).toBe('screen');
      expect(useMediaStore.getState().aiObserving).toMatchObject({
        observing: true,
        source: 'screen',
      });
      expect(screenBtn).toHaveAttribute('aria-pressed', 'true');
      expect(camBtn).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByTestId('video-ai-observing-badge')).toHaveTextContent(
        'KI sieht Bildschirm',
      );

      await user.click(offBtn);
      expect(useMediaStore.getState().videoMode).toBe('off');
      expect(useMediaStore.getState().aiObserving.observing).toBe(false);
    });

    it('invokes injected onSelectMode, onTogglePause, and onSwitchCamera callbacks cleanly', async () => {
      const user = userEvent.setup();
      const onSelectMode = vi.fn();
      const onTogglePause = vi.fn();
      const onSwitchCamera = vi.fn();
      const cameras: MediaDeviceItem[] = [
        { deviceId: 'cam-front', label: 'FaceTime HD', kind: 'videoinput' },
        { deviceId: 'cam-doc', label: 'USB Dokumentenkamera', kind: 'videoinput' },
      ];

      renderWithProviders(
        <VideoControlsBar
          videoMode="camera"
          videoPaused={false}
          screenShareSupported={true}
          videoInputs={cameras}
          selectedCameraId="cam-front"
          aiObserving={{ observing: true, source: 'camera', lastProcessedFrameSeq: 5 }}
          onSelectMode={onSelectMode}
          onTogglePause={onTogglePause}
          onSwitchCamera={onSwitchCamera}
        />,
      );

      await user.click(screen.getByTestId('video-mode-screen'));
      expect(onSelectMode).toHaveBeenCalledWith('screen');

      await user.click(screen.getByTestId('video-pause-btn'));
      expect(onTogglePause).toHaveBeenCalledTimes(1);

      const camTrigger = screen.getByTestId('video-camera-select');
      expect(camTrigger).toHaveTextContent('FaceTime HD');
      await user.click(camTrigger);
      const docCamOption = await screen.findByRole('option', { name: 'USB Dokumentenkamera' });
      await user.click(docCamOption);
      expect(onSwitchCamera).toHaveBeenCalledWith('cam-doc');
    });

    it('hides camera switcher when camera labels are blank (pre-permission grant) and disables screen share on iOS/unsupported browsers with localized reason', () => {
      const unlabeledCameras: MediaDeviceItem[] = [
        { deviceId: '', label: '', kind: 'videoinput' },
      ];

      useMediaStore.setState({
        videoMode: 'camera',
        screenShareSupported: false,
        videoInputs: unlabeledCameras,
        aiObserving: { observing: true, source: 'camera', lastProcessedFrameSeq: null },
      });

      renderWithProviders(<VideoControlsBar />);

      const screenBtn = screen.getByTestId('video-mode-screen');
      expect(screenBtn).toBeDisabled();
      expect(screen.getByTestId('video-screen-unsupported-reason')).toHaveTextContent(
        'Bildschirmfreigabe wird auf diesem Gerät nicht unterstützt',
      );
      expect(screen.queryByTestId('video-camera-select')).not.toBeInTheDocument();
    });

    it('toggles Pause Vision state and updates aiObserving badge', async () => {
      const user = userEvent.setup();
      useMediaStore.setState({
        videoMode: 'screen',
        videoPaused: false,
        aiObserving: { observing: true, source: 'screen', lastProcessedFrameSeq: 12 },
      });

      renderWithProviders(<VideoControlsBar />);

      const pauseBtn = screen.getByTestId('video-pause-btn');
      expect(pauseBtn).toHaveTextContent('Übertragung pausieren');
      expect(pauseBtn).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByTestId('video-ai-observing-badge')).toHaveTextContent(
        'KI sieht Bildschirm',
      );

      await user.click(pauseBtn);
      expect(useMediaStore.getState().videoPaused).toBe(true);
      expect(useMediaStore.getState().aiObserving.observing).toBe(false);
      expect(pauseBtn).toHaveTextContent('Übertragung fortsetzen');
      expect(pauseBtn).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('video-ai-observing-badge')).toHaveTextContent(
        'Bildübertragung pausiert',
      );

      await user.click(pauseBtn);
      expect(useMediaStore.getState().videoPaused).toBe(false);
      expect(useMediaStore.getState().aiObserving.observing).toBe(true);
      expect(screen.getByTestId('video-ai-observing-badge')).toHaveTextContent(
        'KI sieht Bildschirm',
      );
    });
  });

  describe('VideoStage', () => {
    it('renders nothing when videoMode is off unless documentReviewOpen is true', () => {
      useMediaStore.setState({ videoMode: 'off' });
      const { rerender } = renderWithProviders(<VideoStage />);
      expect(screen.queryByTestId('video-stage')).not.toBeInTheDocument();

      rerender(
        <I18nextProvider i18n={i18n}>
          <TooltipProvider delayDuration={0}>
            <VideoStage documentReviewOpen />
          </TooltipProvider>
        </I18nextProvider>,
      );
      expect(screen.getByTestId('video-stage')).toBeInTheDocument();
    });

    it('switches cleanly across all 3 stage modes: collapsed, pip, and split', async () => {
      const user = userEvent.setup();
      const stream = createMockStream('stage-stream');
      useMediaStore.setState({
        videoMode: 'screen',
        videoPaused: false,
        targetFps: 2,
        localVideoStream: stream,
        aiObserving: { observing: true, source: 'screen', lastProcessedFrameSeq: 9 },
      });
      useUiStore.setState({ videoStageMode: 'collapsed' });

      renderWithProviders(<VideoStage />);

      // 1. Collapsed mode
      let stage = screen.getByTestId('video-stage');
      expect(stage).toHaveAttribute('data-stage-mode', 'collapsed');
      expect(screen.queryByTestId('video-preview-surface')).not.toBeInTheDocument();
      expect(screen.getByTestId('video-ai-observing-badge')).toHaveTextContent(
        'KI sieht Bildschirm',
      );

      // Expand to PiP
      await user.click(screen.getByTestId('video-expand-btn'));
      expect(useUiStore.getState().videoStageMode).toBe('pip');
      stage = screen.getByTestId('video-stage');
      expect(stage).toHaveAttribute('data-stage-mode', 'pip');
      expect(stage.className).toContain('lg:w-[300px]');
      expect(stage.className).toContain('md:w-[220px]');
      expect(stage.className).toContain('max-h-[24dvh]');
      expect(screen.getByTestId('video-preview-surface')).toBeInTheDocument();

      // Toggle to Document Review Split
      await user.click(screen.getByTestId('video-split-toggle'));
      expect(useUiStore.getState().videoStageMode).toBe('split');
      stage = screen.getByTestId('video-stage');
      expect(stage).toHaveAttribute('data-stage-mode', 'split');
      expect(screen.getByTestId('video-split-toggle')).toHaveTextContent('Als kleines Bild');

      // Toggle back to PiP
      await user.click(screen.getByTestId('video-split-toggle'));
      expect(useUiStore.getState().videoStageMode).toBe('pip');
      expect(screen.getByTestId('video-stage')).toHaveAttribute('data-stage-mode', 'pip');

      // Minimize back to collapsed
      await user.click(screen.getByTestId('video-minimize-btn'));
      expect(useUiStore.getState().videoStageMode).toBe('collapsed');
      expect(screen.getByTestId('video-stage')).toHaveAttribute('data-stage-mode', 'collapsed');
    });

    it('invokes onSendCurrentFrame in split mode and stops sharing cleanly', async () => {
      const user = userEvent.setup();
      const onSendCurrentFrame = vi.fn();
      const stream = createMockStream('split-stream');
      useMediaStore.setState({
        videoMode: 'camera',
        videoPaused: false,
        targetFps: 2,
        localVideoStream: stream,
        aiObserving: { observing: true, source: 'camera', lastProcessedFrameSeq: 3 },
      });
      useUiStore.setState({ videoStageMode: 'split' });

      renderWithProviders(<VideoStage onSendCurrentFrame={onSendCurrentFrame} />);

      await user.click(screen.getByTestId('video-send-frame-btn'));
      expect(onSendCurrentFrame).toHaveBeenCalledTimes(1);

      await user.click(screen.getByTestId('video-stop-btn'));
      expect(useMediaStore.getState().videoMode).toBe('off');
      expect(screen.queryByTestId('video-stage')).not.toBeInTheDocument();
    });
  });

  describe('VisionTriggerControl', () => {
    it('provides compact Camera/Screen triggers and active observing badge for MultimodalComposerBar', async () => {
      const user = userEvent.setup();
      renderWithProviders(<VisionTriggerControl />);

      const camBtn = screen.getByTestId('vision-trigger-camera');
      const screenBtn = screen.getByTestId('vision-trigger-screen');

      await user.click(camBtn);
      expect(useMediaStore.getState().videoMode).toBe('camera');
      expect(useUiStore.getState().videoStageMode).toBe('pip');
      expect(screen.getByTestId('vision-trigger-observing-badge')).toHaveTextContent(
        'KI sieht Kamera',
      );

      // Mutually exclusive switch to screen
      await user.click(screenBtn);
      expect(useMediaStore.getState().videoMode).toBe('screen');
      expect(screen.getByTestId('vision-trigger-observing-badge')).toHaveTextContent(
        'KI sieht Bildschirm',
      );

      // Clicking active button again toggles off
      await user.click(screenBtn);
      expect(useMediaStore.getState().videoMode).toBe('off');
      expect(screen.queryByTestId('vision-trigger-observing-badge')).not.toBeInTheDocument();
    });

    it('disables screen trigger on unsupported iOS browsers', () => {
      useMediaStore.setState({ screenShareSupported: false });
      renderWithProviders(<VisionTriggerControl />);

      expect(screen.getByTestId('vision-trigger-camera')).toBeEnabled();
      expect(screen.getByTestId('vision-trigger-screen')).toBeDisabled();
    });

    it('renders localized English labels cleanly when locale switches to en', async () => {
      await i18n.changeLanguage('en');
      useMediaStore.setState({
        videoMode: 'screen',
        videoPaused: false,
        targetFps: 2,
        aiObserving: { observing: true, source: 'screen', lastProcessedFrameSeq: 22 },
      });
      useUiStore.setState({ videoStageMode: 'split' });

      renderWithProviders(<VideoStage />);

      expect(screen.getByTestId('video-ai-observing-badge')).toHaveTextContent('AI sees screen');
      expect(screen.getByTestId('video-pause-btn')).toHaveTextContent('Pause vision');
      expect(screen.getByTestId('video-split-toggle')).toHaveTextContent(
        'Dock picture-in-picture',
      );
      expect(screen.getByTestId('video-last-frame-info')).toHaveTextContent('#22');
      expect(screen.getByTestId('video-privacy-tip')).toHaveTextContent('FinanzOnline');
    });
  });
});
