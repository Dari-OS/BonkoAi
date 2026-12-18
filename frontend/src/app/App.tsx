import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { TooltipProvider } from '@/components/ui';
import {
  AT_EINZELUNTERNEHMEN_2026_RULES,
  type WorkflowStepId,
} from '@/domain/einzelunternehmen';
import { workflowFactsToCompanyPatch } from '@/adapters/bonko';
import { BonkoAuthModal } from '@/features/auth';
import { SessionModalsHost, type SessionSummaryReason } from '@/features/session-modals';
import { ImportCompanySheet } from '@/features/companies';
import { LandingPage } from '@/features/landing';
import { SettingsSheet } from '@/features/settings';
import { TextComposerInput, UnifiedTranscriptFeed } from '@/features/transcript';
import { VideoStage, VisionTriggerControl } from '@/features/video';
import { MultimodalComposerBar } from '@/features/voice';
import {
  CaseProfileDrawer,
  ProcessTrackerRail,
  createWorkflowIcsSummaryMap,
  downloadIcsFile,
} from '@/features/workflow';
import { WorkspaceShell, WorkspaceSidebarRail } from '@/features/workspace';
import type { AppLocale } from '@/i18n';
import {
  useConnectionContext,
  useConnectionStatus,
  useIdleWarningState,
  useSessionActorRef,
} from '@/machines';
import {
  useCompanyStore,
  useMediaStore,
  useUiStore,
  useWorkflowStore,
  type MediaDeviceKind,
  type VideoMode,
} from '@/stores';
import {
  ServiceProvider,
  canLoadMocks,
  useLastFrameMeta,
  useServices,
  type MockController,
} from './providers/ServiceProvider';
import { ThemeProvider } from './providers/ThemeProvider';
import { FoundingSessionPanel } from '@/features/workflow/FoundingSessionPanel';
import { AdvisorWorkspace } from '@/features/advisor';
import { AudioUnlockBanner, ConnectionStatusPill } from '@/features/workspace';
import { Button } from '@/components/ui';
import { useBonkoStore } from '@/stores/bonkoStore';

const LazyMockDevToolsDrawer = canLoadMocks
  ? React.lazy(() =>
      import('@/mocks/MockDevToolsDrawer').then((mod) => ({
        default: mod.MockDevToolsDrawer,
      })),
    )
  : null;

function MockDevToolsHost({
  mockController,
  locale,
  isConnected,
  open,
  onOpenChange,
}: {
  readonly mockController: MockController;
  readonly locale: AppLocale;
  readonly isConnected: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const [playerState, setPlayerState] = React.useState(() =>
    mockController.getPlayerState(),
  );
  const [latencyMs, setLatencyMs] = React.useState(() =>
    mockController.getLatencyMs(),
  );

  React.useEffect(() => {
    return mockController.subscribePlayerState(setPlayerState);
  }, [mockController]);

  if (!LazyMockDevToolsDrawer) {
    return null;
  }

  return (
    <React.Suspense fallback={null}>
      <LazyMockDevToolsDrawer
        scenarios={mockController.scenarios}
        activeScenarioId={playerState.scenarioId}
        activeLocale={locale}
        playerStatus={playerState.status}
        currentStepIndex={playerState.currentStepIndex}
        speed={playerState.speed}
        latencyMs={latencyMs}
        isConnected={isConnected}
        open={open}
        onOpenChange={onOpenChange}
        onRunScenario={(scenarioId, runLocale) =>
          mockController.runScenario(scenarioId, runLocale)
        }
        onPauseScenario={() => mockController.pauseScenario()}
        onResumeScenario={() => mockController.resumeScenario()}
        onStopScenario={() => mockController.stopScenario()}
        onJumpToStep={(stepIndex) => mockController.jumpToStep(stepIndex)}
        onJumpToEnd={() => mockController.jumpToEnd()}
        onSpeedChange={(speed) => mockController.setSpeed(speed)}
        onLatencyChange={(nextLatency) => {
          setLatencyMs(nextLatency);
          mockController.setLatencyMs(nextLatency);
        }}
        onInjectFault={(faultId) => {
          if (faultId === 'idle_warning_10s' || faultId === 'permission_denied') {
            onOpenChange(false);
          }
          mockController.injectFault(faultId);
        }}
      />
    </React.Suspense>
  );
}

function resolveSummaryReason(
  disconnectReason: string | null,
): SessionSummaryReason {
  if (disconnectReason === 'idle_timeout') {
    return 'idle_timeout';
  }
  if (disconnectReason === 'max_duration') {
    return 'max_duration';
  }
  if (disconnectReason === 'server_shutdown') {
    return 'server_shutdown';
  }
  return 'user_ended';
}

/** Start/stop for the optional LiveKit voice session, shown inside the voice dock. */
function VoiceSessionControls({ locale }: { readonly locale: AppLocale }) {
  const { t } = useTranslation('modals');
  const sessionActor = useSessionActorRef();
  const status = useConnectionStatus();
  const { lastError } = useConnectionContext();
  const inactive = status === 'disconnected' || status === 'error';

  const start = () => {
    if (status === 'error' && lastError?.recoverable) {
      sessionActor.send({ type: 'RETRY' });
      return;
    }
    if (status === 'error') {
      sessionActor.send({ type: 'RESET' });
    }
    sessionActor.send({ type: 'START_SESSION', requestedModalities: ['text', 'voice'], locale });
  };

  return (
    <div className="mx-auto flex w-full max-w-[72ch] items-center justify-between gap-2 px-3 pt-2 sm:px-4">
      <ConnectionStatusPill />
      {inactive ? (
        <Button type="button" size="sm" variant="primary" data-testid="start-session-btn" onClick={start}>
          {t('sessionEnded.startNewSession')}
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="end-session-btn"
          onClick={() => sessionActor.send({ type: 'END_SESSION', reason: 'user_ended' })}
        >
          {t('idleWarning.endNow')}
        </Button>
      )}
    </div>
  );
}

type AppView = 'landing' | 'workspace';

function readInitialAppState(): { readonly view: AppView; readonly openImport: boolean } {
  if (typeof window === 'undefined') {
    return { view: 'landing', openImport: false };
  }
  const viewParam = new URLSearchParams(window.location.search).get('view');
  if (viewParam === 'import') {
    return { view: 'workspace', openImport: true };
  }
  if (viewParam === 'workspace' || viewParam === 'setup') {
    return { view: 'workspace', openImport: false };
  }
  return { view: 'landing', openImport: false };
}

function WorkspaceController() {
  const { t, i18n } = useTranslation(['workflow', 'workspace']);
  const {
    realtimeAdapter,
    audioAnalyser,
    remoteAudioPlayer,
    mediaDeviceService,
    videoFrameController,
    useMocks,
    mockController,
  } = useServices();
  const lastFrameMeta = useLastFrameMeta();

  const sessionActor = useSessionActorRef();
  const connectionStatus = useConnectionStatus();
  const connectionContext = useConnectionContext();
  const idleWarning = useIdleWarningState();
  const isConnected = connectionStatus === 'connected';

  const {
    locale,
    videoStageMode,
    caseProfileOpen,
    settingsOpen,
    setVideoStageMode,
    setCaseProfileOpen,
    setSettingsOpen,
  } = useUiStore(
    useShallow((state) => ({
      locale: state.locale,
      videoStageMode: state.videoStageMode,
      caseProfileOpen: state.caseProfileOpen,
      settingsOpen: state.settingsOpen,
      setVideoStageMode: state.setVideoStageMode,
      setCaseProfileOpen: state.setCaseProfileOpen,
      setSettingsOpen: state.setSettingsOpen,
    })),
  );

  const {
    videoMode,
    videoPaused,
    targetFps,
    aiObserving,
    localVideoStream,
    screenShareSupported,
    videoInputs,
    selectedDeviceIds,
    hardwareWarningKey,
    setVideoMode,
    setVideoPaused,
    setAiObserving,
    setHardwareWarning,
    selectDevice,
  } = useMediaStore(
    useShallow((state) => ({
      videoMode: state.videoMode,
      videoPaused: state.videoPaused,
      targetFps: state.targetFps,
      aiObserving: state.aiObserving,
      localVideoStream: state.localVideoStream,
      screenShareSupported: state.screenShareSupported,
      videoInputs: state.videoInputs,
      selectedDeviceIds: state.selectedDeviceIds,
      hardwareWarningKey: state.hardwareWarningKey,
      setVideoMode: state.setVideoMode,
      setVideoPaused: state.setVideoPaused,
      setAiObserving: state.setAiObserving,
      setHardwareWarning: state.setHardwareWarning,
      selectDevice: state.selectDevice,
    })),
  );

  const { activeDeadlines, applyOptimisticStepAcknowledge } = useWorkflowStore(
    useShallow((state) => ({
      activeDeadlines: state.legalStatus.activeDeadlines,
      applyOptimisticStepAcknowledge: state.applyOptimisticStepAcknowledge,
    })),
  );

  const [view, setView] = React.useState<AppView>(() => readInitialAppState().view);
  const [importSheetOpen, setImportSheetOpen] = React.useState<boolean>(
    () => readInitialAppState().openImport,
  );
  const inputs = useMediaStore(state => state.audioInputs);
  const muted = useMediaStore(state => state.micMuted);
  const meter = React.useRef<HTMLMeterElement>(null);
  const [micError, setMicError] = React.useState('');
  React.useEffect(() => {
    if (!isConnected || useMocks || muted) return;
    const samples = new Float32Array(1024);
    const timer = window.setInterval(() => {
      if (meter.current) meter.current.value = audioAnalyser.microphoneLevel(samples);
    }, 80);
    return () => window.clearInterval(timer);
  }, [audioAnalyser, isConnected, muted, useMocks]);
  const [speakerStatus, setSpeakerStatus] = React.useState<'' | 'active' | 'blocked'>('');
  const [documentReviewOpen, setDocumentReviewOpen] = React.useState(false);
  const [devDrawerOpen, setDevDrawerOpen] = React.useState(false);

  React.useEffect(() => {
    useCompanyStore.getState().hydrate();
  }, []);

  React.useEffect(() => {
    if (!useMocks) {
      void useBonkoStore.getState().bootstrap();
    }
  }, [useMocks]);

  const bonkoUser = useBonkoStore((s) => s.user);
  const bonkoAuthModalOpen = useBonkoStore((s) => s.authModalOpen);

  React.useEffect(() => {
    let lastSyncedUpdatedAt = useWorkflowStore.getState().updatedAt;
    return useWorkflowStore.subscribe((state) => {
      if (state.updatedAt === lastSyncedUpdatedAt) {
        return;
      }
      lastSyncedUpdatedAt = state.updatedAt;
      if (useCompanyStore.getState().hydrated) {
        useCompanyStore.getState().syncActiveFromWorkflow();
      }
    });
  }, []);

  const navigateTo = React.useCallback((nextView: AppView, openImport = false) => {
    setView(nextView);
    setImportSheetOpen(openImport);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (nextView === 'landing') {
        url.searchParams.delete('view');
      } else {
        url.searchParams.set('view', openImport ? 'import' : nextView);
      }
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);

  const activeLocale: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';

  const handleLocaleChanged = React.useCallback(
    (nextLocale: AppLocale, syncVoiceLanguage: boolean) => {
      if (isConnected) {
        sessionActor.send({
          type: 'SEND_CONTROL',
          control: {
            type: 'session.locale_changed',
            payload: {
              uiLocale: nextLocale,
              syncVoiceLanguage,
            },
          },
        });
      }
    },
    [isConnected, sessionActor],
  );

  const handleExportIcs = React.useCallback(() => {
    const summaryLabels = createWorkflowIcsSummaryMap(
      AT_EINZELUNTERNEHMEN_2026_RULES,
      {
        svsSummary: t('workflow:deadlines.svs1m'),
        finanzamtSummary: t('workflow:deadlines.finanzamtVerf241m'),
      },
    );
    downloadIcsFile({
      deadlines: activeDeadlines,
      locale: activeLocale,
      calendarName: t('workflow:tracker.title'),
      summaryLabels,
      alarmDescription: t('workspace:caseProfile.exportCalendarDescription'),
    });
  }, [activeDeadlines, activeLocale, t]);

  const handleSelectVideoMode = React.useCallback(
    async (nextMode: VideoMode) => {
      if (nextMode === 'off') {
        setDocumentReviewOpen(false);
        setVideoMode('off');
        setAiObserving({
          observing: false,
          source: 'none',
          lastProcessedFrameSeq: null,
        });
        setVideoStageMode('collapsed');
        await videoFrameController.stop();

        if (isConnected) {
          try {
            await realtimeAdapter.setCameraEnabled(false);
            await realtimeAdapter.setScreenShareEnabled(false);
          } catch {
            // Ignore teardown rejections when turning video off.
          }
          sessionActor.send({
            type: 'SEND_CONTROL',
            control: {
              type: 'video.state_changed',
              payload: {
                mode: 'off',
                paused: false,
                targetFps: 0,
                width: 0,
                height: 0,
                reason: 'user_action',
              },
            },
          });
        }
        return;
      }

      if (videoStageMode === 'collapsed') {
        setVideoStageMode('pip');
      }

      if (isConnected) {
        try {
          if (nextMode === 'camera') {
            await realtimeAdapter.setCameraEnabled(
              true,
              selectedDeviceIds.videoinput ?? undefined,
            );
          } else {
            await realtimeAdapter.setScreenShareEnabled(true, {
              maxFps: 2,
              contentHint: 'text',
            });
          }

          const activeStream = realtimeAdapter.getLocalVideoStream();
          const videoTrack = activeStream?.getVideoTracks?.()[0];
          const settings = videoTrack?.getSettings?.();

          sessionActor.send({
            type: 'SEND_CONTROL',
            control: {
              type: 'video.state_changed',
              payload: {
                mode: nextMode,
                paused: false,
                targetFps: 2,
                width: settings?.width ?? 1280,
                height: settings?.height ?? 720,
                reason: 'user_action',
              },
            },
          });
        } catch {
          if (!realtimeAdapter.getLocalVideoStream()) {
            setVideoMode('off');
            setAiObserving({
              observing: false,
              source: 'none',
              lastProcessedFrameSeq: null,
            });
            if (!documentReviewOpen) {
              setVideoStageMode('collapsed');
            }
          }
        }
        return;
      }

      try {
        const stream =
          nextMode === 'camera'
            ? await videoFrameController.startCamera({
                deviceId: selectedDeviceIds.videoinput ?? undefined,
              })
            : await videoFrameController.startScreenShare({
                maxFps: 2,
                contentHint: 'text',
              });
        useMediaStore.getState().setLocalVideoStream(stream);
        setVideoMode(nextMode, { paused: false, targetFps: 2 });
        setAiObserving({
          observing: true,
          source: nextMode,
          lastProcessedFrameSeq: aiObserving.lastProcessedFrameSeq,
        });
      } catch {
        setVideoMode('off');
      }
    },
    [
      aiObserving.lastProcessedFrameSeq,
      documentReviewOpen,
      isConnected,
      realtimeAdapter,
      selectedDeviceIds.videoinput,
      sessionActor,
      setAiObserving,
      setVideoMode,
      setVideoStageMode,
      videoFrameController,
      videoStageMode,
    ],
  );

  const handleToggleVideoPause = React.useCallback(async () => {
    if (videoMode === 'off') {
      return;
    }
    const nextPaused = !videoPaused;
    setVideoPaused(nextPaused);
    setAiObserving({
      observing: !nextPaused,
      source: nextPaused ? 'none' : videoMode,
      lastProcessedFrameSeq: aiObserving.lastProcessedFrameSeq,
    });
    videoFrameController.pauseVision(nextPaused);

    if (isConnected) {
      await realtimeAdapter.setVisionPaused(nextPaused);
      sessionActor.send({
        type: 'SEND_CONTROL',
        control: {
          type: 'video.state_changed',
          payload: {
            mode: videoMode,
            paused: nextPaused,
            targetFps: nextPaused ? 0 : 2,
            width: 1280,
            height: 720,
            reason: nextPaused ? 'privacy_pause' : 'user_action',
          },
        },
      });
    }
  }, [
    aiObserving.lastProcessedFrameSeq,
    isConnected,
    realtimeAdapter,
    sessionActor,
    setAiObserving,
    setVideoPaused,
    videoFrameController,
    videoMode,
    videoPaused,
  ]);

  const handleSwitchCamera = React.useCallback(
    async (deviceId: string) => {
      selectDevice('videoinput', deviceId);
      if (isConnected && videoMode === 'camera') {
        await realtimeAdapter.switchDevice('videoinput', deviceId);
      }
    },
    [isConnected, realtimeAdapter, selectDevice, videoMode],
  );

  const handleSendCurrentFrame = React.useCallback(async () => {
    if (videoMode === 'off' || videoPaused) {
      return;
    }
    const activeStream = realtimeAdapter.getLocalVideoStream() ?? localVideoStream;
    const activeTrack = activeStream?.getVideoTracks?.()[0];
    if (activeTrack && videoFrameController.getActiveTrack() !== activeTrack) {
      await videoFrameController.attachExternalTrack(activeTrack, videoMode, {
        stopTrackOnDispose: false,
      });
    }
    const captured = await videoFrameController.captureNow();
    if (captured && isConnected) {
      await realtimeAdapter.sendFrame(captured.blob, captured.metadata);
    }
  }, [
    isConnected,
    localVideoStream,
    realtimeAdapter,
    videoFrameController,
    videoMode,
    videoPaused,
  ]);

  const handleMarkStepReceived = React.useCallback(
    (stepId: WorkflowStepId, referenceNumber?: string) => {
      const submittedAt = new Date().toISOString();
      const intent = applyOptimisticStepAcknowledge({
        stepId,
        targetStatus: 'completed',
        referenceNumber,
        submittedAt,
      });
      if (isConnected) {
        sessionActor.send({
          type: 'SEND_CONTROL',
          control: {
            type: 'workflow.step_acknowledge',
            payload: {
              mutationId: intent.mutationId,
              baseVersion: intent.baseVersion,
              stepId: intent.stepId,
              targetStatus: intent.targetStatus,
              ...(intent.referenceNumber !== undefined
                ? { referenceNumber: intent.referenceNumber }
                : {}),
              ...(intent.submittedAt !== undefined
                ? { submittedAt: intent.submittedAt }
                : {}),
            },
          },
        });
      }
    },
    [applyOptimisticStepAcknowledge, isConnected, sessionActor],
  );

  const handleRequestDocumentVerify = React.useCallback(
    (stepId: WorkflowStepId, source: 'camera' | 'screen') => {
      setDocumentReviewOpen(true);
      setVideoStageMode('split');
      if (isConnected) {
        sessionActor.send({
          type: 'SEND_CONTROL',
          control: {
            type: 'workflow.verify_document_intent',
            payload: { stepId, source },
          },
        });
      }
      void handleSelectVideoMode(source);
    },
    [handleSelectVideoMode, isConnected, sessionActor, setVideoStageMode],
  );

  const handleSwitchDevice = React.useCallback(
    async (kind: MediaDeviceKind, deviceId: string) => {
      if (kind === 'audioinput') setMicError('');
      if (kind === 'audiooutput') {
        await remoteAudioPlayer.setOutputDevice(deviceId);
      }
      if (isConnected) {
        await realtimeAdapter.switchDevice(kind, deviceId);
      }
      selectDevice(kind, deviceId);
    },
    [isConnected, realtimeAdapter, remoteAudioPlayer, selectDevice],
  );

  const handleSelectNativeSpeaker = React.useCallback(async () => {
    const selected = await remoteAudioPlayer.selectOutputDeviceNative();
    if (selected?.deviceId && isConnected) {
      await realtimeAdapter.switchDevice('audiooutput', selected.deviceId);
    }
    return selected;
  }, [isConnected, realtimeAdapter, remoteAudioPlayer]);

  const handleRequestDevicePermissions = React.useCallback(async () => {
    const result = await mediaDeviceService.requestMediaAccess({
      audio: true,
      video: true,
    });
    if (result.ok) {
      result.release();
    }
  }, [mediaDeviceService]);

  const handleMicToggle = React.useCallback(
    (muted: boolean) => {
      if (isConnected) {
        void realtimeAdapter.setMicEnabled(
          !muted,
          selectedDeviceIds.audioinput ?? undefined,
        ).catch(() => {
          useMediaStore.getState().setMicMuted(true);
          useMediaStore.getState().setHardwareWarning('voice:status.hardwareLost');
        });
      }
    },
    [isConnected, realtimeAdapter, selectedDeviceIds.audioinput],
  );

  const handleHold = React.useCallback((pressed: boolean) => {
    if (pressed) {
      setMicError('');
      void audioAnalyser.ensureAudioContextRunning();
    }
    void realtimeAdapter.holdSpeech?.(pressed, selectedDeviceIds.audioinput ?? undefined)
      .catch(error => setMicError(error instanceof Error ? error.message : 'Audio failed'));
  }, [audioAnalyser, realtimeAdapter, selectedDeviceIds.audioinput]);

  const sessionBlockingModalOpen =
    connectionStatus === 'requestingPermissions' ||
    connectionStatus === 'error' ||
    (isConnected && (idleWarning.isWarning || idleWarning.isExtending));

  React.useEffect(() => {
    if (sessionBlockingModalOpen && devDrawerOpen) {
      setDevDrawerOpen(false);
    }
  }, [devDrawerOpen, sessionBlockingModalOpen]);

  const anyModalOpen =
    caseProfileOpen ||
    settingsOpen ||
    importSheetOpen ||
    bonkoAuthModalOpen ||
    devDrawerOpen ||
    sessionBlockingModalOpen;

  if (view === 'landing') {
    return (
      <LandingPage
        onOpenWorkspace={() => navigateTo('workspace', false)}
        onImportCompany={() => navigateTo('workspace', true)}
        onLocaleChanged={handleLocaleChanged}
      />
    );
  }

  if (!useMocks) {
    const videoStage = (
      <VideoStage
        videoMode={videoMode}
        videoPaused={videoPaused}
        stageMode={videoStageMode}
        documentReviewOpen={documentReviewOpen}
        localVideoStream={localVideoStream}
        targetFps={targetFps}
        aiObserving={aiObserving}
        screenShareSupported={screenShareSupported}
        videoInputs={videoInputs}
        selectedCameraId={selectedDeviceIds.videoinput}
        hardwareWarningKey={hardwareWarningKey}
        lastFrameMeta={lastFrameMeta}
        onSelectMode={handleSelectVideoMode}
        onTogglePause={handleToggleVideoPause}
        onSwitchCamera={handleSwitchCamera}
        onStageModeChange={setVideoStageMode}
        onSendCurrentFrame={handleSendCurrentFrame}
        onStopSharing={() => handleSelectVideoMode('off')}
        onDismissWarning={() => setHardwareWarning(null)}
      />
    );

    const voiceDock = (
      <div data-testid="advisor-voice-dock">
        <AudioUnlockBanner />
        <VoiceSessionControls locale={activeLocale} />
        {videoStage}
        <MultimodalComposerBar
          analyserService={audioAnalyser}
          modalOpen={anyModalOpen}
          onHold={handleHold}
          onMicToggle={handleMicToggle}
          textInputSlot={
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                aria-label={t('advisor.audio.microphone')}
                className="max-w-56 rounded-lg border border-border-subtle bg-surface-rail p-2"
                value={selectedDeviceIds.audioinput ?? 'default'}
                onChange={(event) => {
                  void audioAnalyser.ensureAudioContextRunning();
                  void handleSwitchDevice('audioinput', event.target.value).catch((error) =>
                    setMicError(error instanceof Error ? error.message : t('advisor.audio.micUnavailable')),
                  );
                }}
              >
                {!inputs.some((d) => d.deviceId === 'default') && (
                  <option value="default">{t('advisor.audio.systemMicrophone')}</option>
                )}
                {inputs
                  .filter((d) => d.deviceId)
                  .map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
              </select>
              {isConnected && !muted && (
                <meter ref={meter} aria-label={t('advisor.audio.micLevel')} min={0} max={1} className="w-24" />
              )}
              {micError && <span role="alert">{micError}</span>}
              <button
                type="button"
                className="rounded-lg border border-border-subtle px-3 py-2"
                onClick={() => {
                  void remoteAudioPlayer.testSpeaker().then(
                    () => setSpeakerStatus('active'),
                    () => setSpeakerStatus('blocked'),
                  );
                }}
              >
                {t('advisor.audio.testSound')}
              </button>
              <span role="status">
                {speakerStatus === 'active'
                  ? t('advisor.audio.speakerActive')
                  : speakerStatus === 'blocked'
                    ? t('advisor.audio.speakerBlocked')
                    : null}
              </span>
            </div>
          }
          visionTriggerSlot={
            <VisionTriggerControl
              videoMode={videoMode}
              videoPaused={videoPaused}
              screenShareSupported={screenShareSupported}
              aiObserving={aiObserving}
              onSelectMode={handleSelectVideoMode}
            />
          }
        />
      </div>
    );

    return (
      <AdvisorWorkspace
        onNavigateHome={() => navigateTo('landing')}
        onOpenSettings={() => setSettingsOpen(true)}
        onLocaleChanged={handleLocaleChanged}
        legacyPanel={<FoundingSessionPanel />}
        voiceDock={voiceDock}
        overlays={
          <>
            <SessionModalsHost
              summaryReason={resolveSummaryReason(connectionContext.disconnectReason)}
              onExportPlan={handleExportIcs}
            />
            <BonkoAuthModal />
            <SettingsSheet
              open={settingsOpen}
              onOpenChange={setSettingsOpen}
              onLocaleChanged={handleLocaleChanged}
              onSwitchDevice={handleSwitchDevice}
              onSelectNativeSpeaker={handleSelectNativeSpeaker}
              onRequestPermissions={handleRequestDevicePermissions}
            />
          </>
        }
      />
    );
  }

  return (
    <WorkspaceShell
      onNavigateHome={() => navigateTo('landing')}
      onLocaleChanged={handleLocaleChanged}
      onOpenCaseProfile={() => setCaseProfileOpen(true)}
      onOpenSettings={() => setSettingsOpen(true)}
      authUsername={bonkoUser?.username ?? null}
      trackerSlot={
        <WorkspaceSidebarRail
          onOpenImport={() => setImportSheetOpen(true)}
          onExportIcs={handleExportIcs}
          planSlot={
            <ProcessTrackerRail
              onOpenCaseProfile={() => setCaseProfileOpen(true)}
              onMarkStepReceived={handleMarkStepReceived}
              onRequestDocumentVerify={handleRequestDocumentVerify}
            />
          }
        />
      }
      transcriptSlot={
        <UnifiedTranscriptFeed
          onOpenCaseProfile={() => setCaseProfileOpen(true)}
          onOpenImportCompany={() => setImportSheetOpen(true)}
        />
      }
      videoSlot={
        <VideoStage
          videoMode={videoMode}
          videoPaused={videoPaused}
          stageMode={videoStageMode}
          documentReviewOpen={documentReviewOpen}
          localVideoStream={localVideoStream}
          targetFps={targetFps}
          aiObserving={aiObserving}
          screenShareSupported={screenShareSupported}
          videoInputs={videoInputs}
          selectedCameraId={selectedDeviceIds.videoinput}
          hardwareWarningKey={hardwareWarningKey}
          lastFrameMeta={lastFrameMeta}
          onSelectMode={handleSelectVideoMode}
          onTogglePause={handleToggleVideoPause}
          onSwitchCamera={handleSwitchCamera}
          onStageModeChange={setVideoStageMode}
          onSendCurrentFrame={handleSendCurrentFrame}
          onStopSharing={() => handleSelectVideoMode('off')}
          onDismissWarning={() => setHardwareWarning(null)}
        />
      }
      composerSlot={
        <MultimodalComposerBar
          analyserService={audioAnalyser}
          modalOpen={anyModalOpen}
          onMicToggle={handleMicToggle}
          textInputSlot={
            <TextComposerInput attachedFrameSeq={lastFrameMeta?.frameSeq ?? undefined} />
          }
          visionTriggerSlot={
            <VisionTriggerControl
              videoMode={videoMode}
              videoPaused={videoPaused}
              screenShareSupported={screenShareSupported}
              aiObserving={aiObserving}
              onSelectMode={handleSelectVideoMode}
            />
          }
        />
      }
      modalsSlot={
        <>
          <SessionModalsHost
            summaryReason={resolveSummaryReason(connectionContext.disconnectReason)}
            onExportPlan={handleExportIcs}
          />
          <ImportCompanySheet
            open={importSheetOpen}
            onOpenChange={(open) => {
              setImportSheetOpen(open);
              if (!open && typeof window !== 'undefined') {
                const url = new URL(window.location.href);
                if (url.searchParams.get('view') === 'import') {
                  url.searchParams.set('view', 'workspace');
                  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
                }
              }
            }}
          />
        </>
      }
      settingsSlot={
        <SettingsSheet
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          onLocaleChanged={handleLocaleChanged}
          onSwitchDevice={handleSwitchDevice}
          onSelectNativeSpeaker={handleSelectNativeSpeaker}
          onRequestPermissions={handleRequestDevicePermissions}
        />
      }
      profileDrawerSlot={
        <CaseProfileDrawer
          open={caseProfileOpen}
          onOpenChange={setCaseProfileOpen}
          onFactOverrideCommitted={(intent) => {
            if (!useMocks) {
              void useBonkoStore
                .getState()
                .syncCompanyPatch(workflowFactsToCompanyPatch(intent.changes));
            }
            if (isConnected) {
              sessionActor.send({
                type: 'SEND_CONTROL',
                control: {
                  type: 'workflow.fact_override',
                  payload: intent,
                },
              });
            }
          }}
        />
      }
      devDrawerSlot={
        canLoadMocks && useMocks && mockController ? (
          <MockDevToolsHost
            mockController={mockController}
            locale={locale}
            isConnected={isConnected}
            open={devDrawerOpen}
            onOpenChange={setDevDrawerOpen}
          />
        ) : null
      }
    />
  );
}

export function App() {
  return (
    <ThemeProvider>
      <TooltipProvider delayDuration={250}>
        <ServiceProvider>
          <WorkspaceController />
        </ServiceProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}

export default App;
