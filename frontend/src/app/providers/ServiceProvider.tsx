import * as React from 'react';
import { HttpSessionApiClient } from '@/adapters/http';
import type {
  RealtimeSessionAdapter,
  SessionApiClient,
} from '@/adapters/interfaces';
import { LiveKitSessionAdapter } from '@/adapters/livekit';
import {
  AudioAnalyserService,
  RemoteAudioPlayerService,
  VideoFrameController,
  bindTrackLifecycle,
  ensureAudioContextRunning,
  enumerateNormalizedDevices,
  probePermission,
  requestMediaAccess,
  stopMediaStream,
  subscribeDeviceChanges,
} from '@/adapters/media';
import type { VideoFrameMetadataView } from '@/features/video';
import type { AppLocale } from '@/i18n';
import {
  SessionMachineProvider,
  useSessionActorRef,
  type ConnectionActorRef,
  type SessionStoreSinks,
  type SessionSystemActorRef,
  type SessionSystemInput,
} from '@/machines';
import type { MockFaultId } from '@/mocks/MockDevToolsDrawer';
import type { MockRealtimeSessionAdapter } from '@/mocks/mock-realtime-session.adapter';
import type { MockSessionApiClient } from '@/mocks/mock-session-api.client';
import type {
  ScenarioPlayer,
  ScenarioPlayerState,
  ScenarioPlayerTarget,
  ScenarioSpeed,
} from '@/mocks/scenario-player';
import type { MockScenarioId, MockScenarioSummary } from '@/mocks/scenarios';
import {
  useMediaStore,
  useTranscriptStore,
  useUiStore,
  useWorkflowStore,
  type MediaDeviceItem,
} from '@/stores';

export const canLoadMocks: boolean =
  import.meta.env.DEV || import.meta.env.VITE_USE_MOCKS === 'true';

export function resolveShouldUseMocks(): boolean {
  if (!canLoadMocks) {
    return false;
  }

  const apiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const mocksParam = params.get('mocks');
    if (mocksParam === 'false' && Boolean(apiBaseUrl)) {
      return false;
    }
    if (mocksParam === 'true') {
      return true;
    }
  }

  if (import.meta.env.VITE_USE_MOCKS === 'true') {
    return true;
  }
  if (import.meta.env.VITE_USE_MOCKS === 'false' && Boolean(apiBaseUrl)) {
    return false;
  }

  return !apiBaseUrl;
}

export interface MediaDeviceService {
  readonly probePermission: typeof probePermission;
  readonly requestMediaAccess: typeof requestMediaAccess;
  readonly enumerateNormalizedDevices: typeof enumerateNormalizedDevices;
  readonly subscribeDeviceChanges: typeof subscribeDeviceChanges;
  readonly bindTrackLifecycle: typeof bindTrackLifecycle;
  readonly stopMediaStream: typeof stopMediaStream;
}

export interface MockController {
  readonly scenarios: readonly MockScenarioSummary[];
  readonly getPlayerState: () => ScenarioPlayerState;
  readonly subscribePlayerState: (
    listener: (state: ScenarioPlayerState) => void,
  ) => () => void;
  readonly getLatencyMs: () => number;
  readonly setLatencyMs: (latencyMs: number) => void;
  readonly runScenario: (scenarioId: MockScenarioId, locale?: AppLocale) => void;
  readonly pauseScenario: () => void;
  readonly resumeScenario: () => void;
  readonly stopScenario: () => void;
  readonly jumpToStep: (stepIndex: number) => void;
  readonly jumpToEnd: () => void;
  readonly setSpeed: (speed: ScenarioSpeed) => void;
  readonly injectFault: (faultId: MockFaultId) => void;
}

export interface ServiceContainer {
  readonly sessionApi: SessionApiClient;
  readonly realtimeAdapter: RealtimeSessionAdapter;
  readonly audioAnalyser: AudioAnalyserService;
  readonly remoteAudioPlayer: RemoteAudioPlayerService;
  readonly mediaDeviceService: MediaDeviceService;
  readonly videoFrameController: VideoFrameController;
  readonly useMocks: boolean;
  readonly mockController: MockController | null;
}

interface InternalServiceState {
  readonly container: ServiceContainer;
  readonly machineInput: SessionSystemInput;
}

const ServiceContext = React.createContext<ServiceContainer | null>(null);
const LastFrameMetaContext = React.createContext<VideoFrameMetadataView | undefined>(
  undefined,
);

const MEDIA_DEVICE_SERVICE: MediaDeviceService = {
  probePermission,
  requestMediaAccess,
  enumerateNormalizedDevices,
  subscribeDeviceChanges,
  bindTrackLifecycle,
  stopMediaStream,
};

async function syncMediaDevicesIntoStore(): Promise<void> {
  const enumerated = await enumerateNormalizedDevices();
  const toStoreItems = (
    devices: ReadonlyArray<{
      readonly deviceId: string;
      readonly label: string;
      readonly kind: MediaDeviceKind;
    }>,
  ): MediaDeviceItem[] =>
    devices.map((d) => ({
      deviceId: d.deviceId,
      label: d.label,
      kind: d.kind,
    }));

  useMediaStore.getState().setDeviceLists({
    audioInputs: toStoreItems(enumerated.audioInputs),
    audioOutputs: toStoreItems(enumerated.audioOutputs),
    videoInputs: toStoreItems(enumerated.videoInputs),
  });
}

function SessionActorBridge({
  actorRefSlot,
  onReconnectReplayCheck,
}: {
  readonly actorRefSlot: React.MutableRefObject<SessionSystemActorRef | null>;
  readonly onReconnectReplayCheck: () => void;
}) {
  const actorRef = useSessionActorRef();

  React.useEffect(() => {
    actorRefSlot.current = actorRef;

    const connActor = actorRef.system.get('connection') as ConnectionActorRef | undefined;
    if (!connActor) {
      return () => {
        if (actorRefSlot.current === actorRef) {
          actorRefSlot.current = null;
        }
      };
    }

    const sub = connActor.subscribe((snapshot) => {
      if (snapshot.matches('connected')) {
        onReconnectReplayCheck();
      }
    });

    return () => {
      sub.unsubscribe();
      if (actorRefSlot.current === actorRef) {
        actorRefSlot.current = null;
      }
    };
  }, [actorRef, actorRefSlot, onReconnectReplayCheck]);

  return null;
}

export interface ServiceProviderProps {
  readonly children: React.ReactNode;
  readonly initialServices?: ServiceContainer;
  readonly initialMachineInput?: SessionSystemInput;
}

export function ServiceProvider({
  children,
  initialServices,
  initialMachineInput,
}: ServiceProviderProps) {
  const actorRefSlot = React.useRef<SessionSystemActorRef | null>(null);
  const activeSessionIdRef = React.useRef<string | null>(null);
  const pendingReplaySeqRef = React.useRef<number | null>(null);
  const mockAdapterRef = React.useRef<MockRealtimeSessionAdapter | null>(null);
  const lastFrameMetaSetterRef = React.useRef<
    React.Dispatch<React.SetStateAction<VideoFrameMetadataView | undefined>> | null
  >(null);

  const [lastFrameMeta, setLastFrameMeta] = React.useState<
    VideoFrameMetadataView | undefined
  >(undefined);
  lastFrameMetaSetterRef.current = setLastFrameMeta;

  const [serviceState, setServiceState] = React.useState<InternalServiceState | null>(
    () => {
      if (initialServices) {
        return {
          container: initialServices,
          machineInput: initialMachineInput ?? {
            apiClient: initialServices.sessionApi,
            adapter: initialServices.realtimeAdapter,
          },
        };
      }
      return null;
    },
  );

  const handleReconnectReplayCheck = React.useCallback(() => {
    const seqBeforeDrop = pendingReplaySeqRef.current;
    const mockAdapter = mockAdapterRef.current;
    if (seqBeforeDrop === null || !mockAdapter) {
      return;
    }
    pendingReplaySeqRef.current = null;
    queueMicrotask(() => {
      mockAdapter.replayFromSeq(seqBeforeDrop);
    });
  }, []);

  React.useEffect(() => {
    if (initialServices) {
      return;
    }

    let cancelled = false;
    const cleanups: Array<() => void> = [];

    const audioAnalyser = new AudioAnalyserService();
    const videoFrameController = new VideoFrameController();
    const remoteAudioPlayer = new RemoteAudioPlayerService({
      onPlaybackBlockedChange: (blocked) => {
        if (!blocked) {
          return;
        }
        const connActor = actorRefSlot.current?.system.get('connection') as
          | ConnectionActorRef
          | undefined;
        connActor?.send({ type: 'AUDIO_PLAYBACK_CHANGED', canPlaybackAudio: false });
      },
    });

    const initialize = async () => {
      const wantMocks = canLoadMocks && resolveShouldUseMocks();

      let sessionApi: SessionApiClient;
      let realtimeAdapter: RealtimeSessionAdapter;
      let mockController: MockController | null = null;
      let mockAdapterInstance: MockRealtimeSessionAdapter | null = null;
      let mockScenarioPlayer: ScenarioPlayer | null = null;
      let bargeInTimerId: ReturnType<typeof setTimeout> | null = null;
      let mockTurnSeq = 0;

      if (canLoadMocks && wantMocks) {
        const [mockApiMod, mockAdapterMod, scenarioMod, scenariosMod] =
          await Promise.all([
            import('@/mocks/mock-session-api.client'),
            import('@/mocks/mock-realtime-session.adapter'),
            import('@/mocks/scenario-player'),
            import('@/mocks/scenarios'),
          ]);

        if (cancelled) {
          remoteAudioPlayer.dispose();
          audioAnalyser.dispose();
          await videoFrameController.dispose();
          return;
        }

        const mockApiClient: MockSessionApiClient =
          new mockApiMod.MockSessionApiClient();
        const mockAdapter: MockRealtimeSessionAdapter =
          new mockAdapterMod.MockRealtimeSessionAdapter({
            locale: useUiStore.getState().locale,
          });
        mockAdapterInstance = mockAdapter;
        mockAdapterRef.current = mockAdapter;

        const target: ScenarioPlayerTarget = {
          get sessionId() {
            return activeSessionIdRef.current ?? 'mock-sess-0';
          },
          emitTranscript: (event) => {
            mockAdapter.emitWireTranscript(event);
          },
          emitWorkflow: (event) => {
            mockAdapter.emitWireWorkflow(event);
          },
          emitControl: (event) => {
            mockAdapter.emitWireControl(event);
          },
          setAiSpeakingAudio: (speaking) => {
            mockAdapter.setAiSpeakingAudio(speaking);
          },
        };

        const player = new scenarioMod.ScenarioPlayer(target, {
          clearTranscriptOnPlay: true,
        });
        mockScenarioPlayer = player;
        let currentLatencyMs = mockApiClient.latencyMs;

        const ensureConnectedForScenario = async () => {
          const root = actorRefSlot.current;
          const connActor = root?.system.get('connection') as
            | ConnectionActorRef
            | undefined;
          if (!root || !connActor) {
            return false;
          }
          if (connActor.getSnapshot().matches('connected')) {
            return true;
          }
          root.send({
            type: 'START_SESSION',
            requestedModalities: ['text'],
            locale: useUiStore.getState().locale,
          });

          await new Promise<void>((resolve) => {
            const timeout = globalThis.setTimeout(() => {
              sub.unsubscribe();
              resolve();
            }, 3000);
            const sub = connActor.subscribe((snap) => {
              if (snap.matches('connected') || snap.matches('error')) {
                globalThis.clearTimeout(timeout);
                sub.unsubscribe();
                resolve();
              }
            });
          });
          return connActor.getSnapshot().matches('connected');
        };

        const triggerBargeInFault = () => {
          if (bargeInTimerId !== null) {
            globalThis.clearTimeout(bargeInTimerId);
            bargeInTimerId = null;
          }
          const sessionId = activeSessionIdRef.current ?? 'mock-sess-0';
          const locale = useUiStore.getState().locale;
          const turnId = `turn-fault-bargein-${++mockTurnSeq}`;
          const itemId = `item-fault-bargein-${mockTurnSeq}`;
          const baseSeq = mockAdapter.getServerSeq();
          const nowMs = Date.now();
          const initialText =
            locale === 'en'
              ? 'Let us check your sole proprietorship filing details step by step so every SVS and Verf 24 deadline '
              : 'Lassen Sie uns die Details Ihrer Einzelunternehmen-Gruendung Schritt fuer Schritt durchgehen, damit alle Fristen bei SVS ';

          mockAdapter.setAiSpeakingAudio(true);
          mockAdapter.emitWireControl({
            protocolVersion: '1.0',
            sessionId,
            eventId: `fault-bargein-evt-${mockTurnSeq}-1`,
            seq: baseSeq + 1,
            sentAtMs: nowMs,
            type: 'agent.turn_state',
            payload: {
              turnId,
              state: 'speaking',
              activeItemId: itemId,
            },
          });

          mockAdapter.emitWireTranscript({
            protocolVersion: '1.0',
            sessionId,
            eventId: `fault-bargein-evt-${mockTurnSeq}-2`,
            seq: baseSeq + 2,
            sentAtMs: nowMs + 1,
            type: 'transcript.item.upsert',
            payload: {
              itemId,
              turnId,
              revision: 1,
              timestampMs: nowMs + 1,
              role: 'assistant',
              modality: 'voice',
              status: 'streaming',
              text: initialText,
            },
          });

          bargeInTimerId = globalThis.setTimeout(() => {
            bargeInTimerId = null;
            const turnTakingActor = actorRefSlot.current?.system.get('turnTaking');
            const snap = turnTakingActor?.getSnapshot() as
              | { matches: (state: string) => boolean }
              | undefined;
            if (snap?.matches('speaking')) {
              actorRefSlot.current?.send({
                type: 'VAD_BARGE_IN',
                turnId,
                estimatedPlaybackCharOffset: initialText.length,
              });
            }
          }, 1200);
        };

        mockController = {
          scenarios: scenariosMod.MOCK_SCENARIO_SUMMARIES,
          getPlayerState: () => player.getState(),
          subscribePlayerState: (listener) => player.subscribe(listener),
          getLatencyMs: () => currentLatencyMs,
          setLatencyMs: (ms) => {
            currentLatencyMs = Math.max(0, ms);
            mockApiClient.setLatencyMs(currentLatencyMs);
            mockAdapter.setLatencyMs(currentLatencyMs);
          },
          runScenario: (scenarioId, locale) => {
            const effectiveLocale = locale ?? useUiStore.getState().locale;
            const startPlay = () => {
              player.setCurrentSeq(mockAdapter.getServerSeq());
              player.setWorkflowVersion(
                Math.max(
                  mockAdapter.getWorkflowSnapshot().version,
                  useWorkflowStore.getState().version,
                ),
              );
              player.play(scenarioId, effectiveLocale);
            };
            if (mockAdapter.isConnected()) {
              startPlay();
              return;
            }
            void ensureConnectedForScenario().then((connected) => {
              if (connected && !cancelled) {
                startPlay();
              }
            });
          },
          pauseScenario: () => {
            player.pause();
          },
          resumeScenario: () => {
            player.resume();
          },
          stopScenario: () => {
            player.stop();
          },
          jumpToStep: (stepIndex) => {
            player.jumpToStep(stepIndex);
          },
          jumpToEnd: () => {
            player.setCurrentSeq(mockAdapter.getServerSeq());
            player.jumpToEnd();
          },
          setSpeed: (speed) => {
            player.setSpeed(speed);
          },
          injectFault: (faultId) => {
            switch (faultId) {
              case 'mid_speech_barge_in': {
                triggerBargeInFault();
                break;
              }
              case 'ai_observing_screen': {
                const mediaState = useMediaStore.getState();
                if (mediaState.videoPaused) {
                  mediaState.setVideoPaused(false);
                  videoFrameController.pauseVision(false);
                  void mockAdapter.setVisionPaused(false);
                }
                const sessionId = activeSessionIdRef.current ?? 'mock-sess-0';
                const nextSeq = mockAdapter.getServerSeq() + 1;
                const lastSeq =
                  mediaState.aiObserving.lastProcessedFrameSeq ??
                  videoFrameController.getLastFrame()?.metadata.frameSeq ??
                  1;
                mockAdapter.emitWireControl({
                  protocolVersion: '1.0',
                  sessionId,
                  eventId: `fault-vision-evt-${Date.now()}-${nextSeq}`,
                  seq: nextSeq,
                  sentAtMs: Date.now(),
                  type: 'agent.video_attention',
                  payload: {
                    observing: true,
                    source: 'screen',
                    lastProcessedFrameSeq: lastSeq,
                  },
                });
                break;
              }
              case 'network_drop_replay': {
                pendingReplaySeqRef.current = mockAdapter.getLastDeliveredSeq();
                mockAdapter.simulateNetworkDrop(0, 2, { autoRecover: false });
                break;
              }
              case 'autoplay_blocked': {
                mockAdapter.simulateAutoplayBlocked();
                break;
              }
              case 'idle_warning_10s': {
                mockAdapter.simulateIdleWarning(10);
                break;
              }
              case 'permission_denied': {
                mockAdapter.simulatePermissionDenied('mic');
                break;
              }
              case 'hardware_unplugged': {
                const currentVideoMode = useMediaStore.getState().videoMode;
                if (currentVideoMode !== 'off') {
                  mockAdapter.simulateHardwareUnplug(currentVideoMode);
                  useMediaStore
                    .getState()
                    .setHardwareWarning('errors.trackEndedByBrowser');
                } else {
                  mockAdapter.simulateHardwareUnplug('mic');
                  useMediaStore
                    .getState()
                    .setHardwareWarning('voice:status.hardwareLost');
                }
                break;
              }
              case 'workflow_occ_conflict': {
                mockAdapter.simulateWorkflowConflict({ immediate: true });
                break;
              }
            }
          },
        };

        sessionApi = mockApiClient;
        realtimeAdapter = mockAdapter;
      } else {
        sessionApi = new HttpSessionApiClient({
          baseUrl: import.meta.env.VITE_API_BASE_URL ?? '',
        });
        realtimeAdapter = new LiveKitSessionAdapter({
          videoController: videoFrameController,
          initiallyEnableMic: () => useUiStore.getState().voiceInputMode !== 'ptt',
        });
      }

      if (cancelled) {
        remoteAudioPlayer.dispose();
        audioAnalyser.dispose();
        await videoFrameController.dispose();
        return;
      }

      let localAudioLifecycleCleanup: (() => void) | null = null;
      let localVideoLifecycleCleanup: (() => void) | null = null;

      cleanups.push(() => {
        localAudioLifecycleCleanup?.();
        localAudioLifecycleCleanup = null;
        localVideoLifecycleCleanup?.();
        localVideoLifecycleCleanup = null;
      });

      cleanups.push(
        realtimeAdapter.on('remoteAudioTrackChanged', ({ stream }) => {
          useMediaStore.getState().setRemoteAudioActive(Boolean(stream));
          void remoteAudioPlayer.attachStream(stream);
          audioAnalyser.attachRemoteStream(stream);
        }),
      );

      cleanups.push(
        realtimeAdapter.on('localAudioTrackChanged', ({ stream, muted }) => {
          localAudioLifecycleCleanup?.();
          localAudioLifecycleCleanup = null;

          useMediaStore.getState().setMicMuted(muted);
          audioAnalyser.attachLocalStream(muted ? null : stream);

          const audioTrack = stream?.getAudioTracks?.()[0];
          if (audioTrack) {
            if (useMediaStore.getState().hardwareWarningKey === 'voice:status.hardwareLost') {
              useMediaStore.getState().setHardwareWarning(null);
            }
            if (!muted) void syncMediaDevicesIntoStore();
            localAudioLifecycleCleanup = bindTrackLifecycle(audioTrack, {
              onEnded: () => {
                useMediaStore
                  .getState()
                  .setHardwareWarning('voice:status.hardwareLost');
                void syncMediaDevicesIntoStore();
              },
            });
          }
        }),
      );

      cleanups.push(
        realtimeAdapter.on('localVideoTrackChanged', ({ stream, source, endedByBrowser }) => {
          localVideoLifecycleCleanup?.();
          localVideoLifecycleCleanup = null;

          const mediaStore = useMediaStore.getState();
          if (source === 'off') {
            mediaStore.setLocalVideoStream(null);
            mediaStore.setVideoMode('off');
            if (endedByBrowser) {
              mediaStore.setHardwareWarning('errors.trackEndedByBrowser');
            }
            void videoFrameController.stop();
            return;
          }

          mediaStore.setLocalVideoStream(stream);
          mediaStore.setVideoMode(source, { paused: false, targetFps: 2 });
          mediaStore.setHardwareWarning(null);

          const videoTrack = stream?.getVideoTracks?.()[0];
          if (videoTrack) {
            if (videoFrameController.getActiveTrack() !== videoTrack) {
              void videoFrameController.attachExternalTrack(videoTrack, source, {
                stopTrackOnDispose: false,
              });
            }

            const connActor = actorRefSlot.current?.system.get('connection') as
              | ConnectionActorRef
              | undefined;
            const capabilities = connActor?.getSnapshot().context.capabilities;
            if (capabilities?.videoIngestionMode === 'byte_stream_snapshots') {
              videoFrameController.startSnapshotSampler({
                fps: capabilities.maxVideoFps,
                maxWidth: capabilities.maxFrameDimensionPx,
              });
            }

            localVideoLifecycleCleanup = bindTrackLifecycle(videoTrack, {
              onEnded: () => {
                useMediaStore.getState().setLocalVideoStream(null);
                useMediaStore.getState().setVideoMode('off');
                useMediaStore
                  .getState()
                  .setHardwareWarning('errors.trackEndedByBrowser');
              },
            });
          }
        }),
      );

      cleanups.push(
        videoFrameController.onFrame((frame) => {
          lastFrameMetaSetterRef.current?.({
            frameSeq: frame.metadata.frameSeq,
            capturedAtMs: frame.metadata.capturedAtMs,
            width: frame.metadata.width,
            height: frame.metadata.height,
          });
          if (realtimeAdapter.isConnected()) {
            void realtimeAdapter.sendFrame(frame.blob, frame.metadata);
          }
        }),
      );

      cleanups.push(
        videoFrameController.onTrackEnded(({ endedByBrowser }) => {
          const mediaStore = useMediaStore.getState();
          mediaStore.setLocalVideoStream(null);
          mediaStore.setVideoMode('off');
          if (endedByBrowser) {
            mediaStore.setHardwareWarning('errors.trackEndedByBrowser');
          }
          if (actorRefSlot.current && realtimeAdapter.isConnected()) {
            actorRefSlot.current.send({
              type: 'SEND_CONTROL',
              control: {
                type: 'video.state_changed',
                payload: {
                  mode: 'off',
                  paused: false,
                  targetFps: 0,
                  width: 0,
                  height: 0,
                  reason: 'track_ended',
                },
              },
            });
          }
        }),
      );

      void syncMediaDevicesIntoStore();
      cleanups.push(
        subscribeDeviceChanges(() => {
          void syncMediaDevicesIntoStore();
        }),
      );

      const handlePageHide = () => {
        const connActor = actorRefSlot.current?.system.get('connection') as
          | ConnectionActorRef
          | undefined;
        const connSnap = connActor?.getSnapshot();
        const sessionId =
          connSnap?.context.sessionId ?? activeSessionIdRef.current;

        if (sessionId) {
          sessionApi.endSessionBeacon(sessionId, 'user_ended');
          activeSessionIdRef.current = null;
        }
        if (realtimeAdapter.isConnected()) {
          void realtimeAdapter.disconnect('pagehide');
        }
      };

      if (typeof window !== 'undefined') {
        window.addEventListener('pagehide', handlePageHide);
        cleanups.push(() => {
          window.removeEventListener('pagehide', handlePageHide);
        });
      }

      const sinks: SessionStoreSinks = {
        onSessionCreated: (session) => {
          activeSessionIdRef.current = session.sessionId;
          useWorkflowStore.getState().applySnapshot(session.initialWorkflow);
          mockAdapterInstance?.setWorkflowSnapshot(session.initialWorkflow);
        },
        onTranscriptEvent: (event) => {
          useTranscriptStore.getState().applyWireEvent(event);
        },
        onWorkflowEvent: (event) => {
          const wfStore = useWorkflowStore.getState();
          switch (event.type) {
            case 'workflow.snapshot':
              wfStore.applySnapshot(event.payload);
              break;
            case 'workflow.patch':
              wfStore.applyPatch(event.payload, {
                onVersionGap: () => {
                  actorRefSlot.current?.send({
                    type: 'SEND_CONTROL',
                    control: {
                      type: 'workflow.resync_request',
                      payload: {
                        lastKnownVersion: useWorkflowStore.getState().version,
                      },
                    },
                  });
                },
              });
              break;
            case 'workflow.fact_proposal':
              wfStore.applyFactProposal(event.payload);
              break;
            case 'workflow.mutation_rejected':
              wfStore.applyMutationRejected(event.payload);
              break;
          }
        },
        onVideoAttention: (payload) => {
          useMediaStore.getState().setAiObserving({
            observing: payload.observing,
            source: payload.source,
            lastProcessedFrameSeq: payload.lastProcessedFrameSeq ?? null,
          });
        },
        duckAiAudio: () => {
          // Percept stops its own audio on interrupt. A local sticky mute
          // can outlive the turn when no legacy resume event arrives.
          if (wantMocks) remoteAudioPlayer.muteForBargeIn();
        },
        unduckAiAudio: () => {
          remoteAudioPlayer.unmuteForSpeech();
        },
        markItemInterruptedOptimistic: ({ itemId, interruptedAtChar, reason }) => {
          if (itemId) {
            useTranscriptStore
              .getState()
              .markItemInterruptedOptimistic(itemId, interruptedAtChar, reason);
          }
        },
        onConnectionLostCleanup: () => {
          useTranscriptStore.getState().finalizeActiveInterimOnConnectionLost();
        },
        onClientControlPublished: (event) => {
          if (mockScenarioPlayer && mockScenarioPlayer.getState().status === 'playing') {
            if (event.type === 'turn.interrupt') {
              const reason =
                event.payload.trigger === 'text_submit'
                  ? 'text_override'
                  : event.payload.trigger === 'manual_button' ||
                      event.payload.trigger === 'keyboard_shortcut'
                    ? 'manual_stop'
                    : 'user_barge_in';
              mockScenarioPlayer.interruptActiveTurn(reason);
            } else if (
              event.type === 'text.send' &&
              event.payload.interruptActiveTurn
            ) {
              mockScenarioPlayer.interruptActiveTurn('text_override');
            }
          }
        },
      };

      const container: ServiceContainer = {
        sessionApi,
        realtimeAdapter,
        audioAnalyser,
        remoteAudioPlayer,
        mediaDeviceService: MEDIA_DEVICE_SERVICE,
        videoFrameController,
        useMocks: Boolean(mockController),
        mockController,
      };

      const machineInput: SessionSystemInput = {
        apiClient: sessionApi,
        adapter: realtimeAdapter,
        sinks,
        locale: useUiStore.getState().locale,
        resumeAudioContext: async () => {
          await ensureAudioContextRunning();
          await remoteAudioPlayer.unlockPlayback();
          if (remoteAudioPlayer.isPlaybackBlocked()) {
            throw new Error('Audio playback is still blocked by the browser.');
          }
        },
        ...(mockController
          ? {
              requestMediaPermissions: async () => ({
                audioGranted: true,
                videoGranted: false,
              }),
            }
          : {}),
      };

      cleanups.push(() => {
        if (bargeInTimerId !== null) {
          globalThis.clearTimeout(bargeInTimerId);
          bargeInTimerId = null;
        }
        mockScenarioPlayer?.stop();
        mockAdapterRef.current = null;
        if (realtimeAdapter.isConnected()) {
          void realtimeAdapter.disconnect('provider_unmount');
        }
        remoteAudioPlayer.dispose();
        audioAnalyser.dispose();
        void videoFrameController.dispose();
      });

      if (!cancelled) {
        setServiceState({ container, machineInput });
      } else {
        for (const fn of cleanups) {
          fn();
        }
      }
    };

    void initialize();

    return () => {
      cancelled = true;
      for (const fn of cleanups) {
        fn();
      }
    };
  }, [initialServices]);

  if (!serviceState) {
    return (
      <div
        className="min-h-dvh bg-surface-canvas text-text-primary"
        aria-busy="true"
      />
    );
  }

  return (
    <ServiceContext.Provider value={serviceState.container}>
      <LastFrameMetaContext.Provider value={lastFrameMeta}>
        <SessionMachineProvider input={serviceState.machineInput}>
          <SessionActorBridge
            actorRefSlot={actorRefSlot}
            onReconnectReplayCheck={handleReconnectReplayCheck}
          />
          {children}
        </SessionMachineProvider>
      </LastFrameMetaContext.Provider>
    </ServiceContext.Provider>
  );
}

export function useServices(): ServiceContainer {
  const ctx = React.useContext(ServiceContext);
  if (!ctx) {
    throw new Error('useServices must be used inside ServiceProvider');
  }
  return ctx;
}

export function useSessionApi(): SessionApiClient {
  return useServices().sessionApi;
}

export function useRealtimeAdapter(): RealtimeSessionAdapter {
  return useServices().realtimeAdapter;
}

export function useAudioAnalyser(): AudioAnalyserService {
  return useServices().audioAnalyser;
}

export function useRemoteAudioPlayer(): RemoteAudioPlayerService {
  return useServices().remoteAudioPlayer;
}

export function useMediaDeviceService(): MediaDeviceService {
  return useServices().mediaDeviceService;
}

export function useVideoFrameController(): VideoFrameController {
  return useServices().videoFrameController;
}

export function useMockController(): MockController | null {
  return useServices().mockController;
}

export function useLastFrameMeta(): VideoFrameMetadataView | undefined {
  return React.useContext(LastFrameMetaContext);
}
