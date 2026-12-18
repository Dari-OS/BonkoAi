import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '@/i18n';
import {
  PROTOCOL_VERSION,
  WORKFLOW_STEP_ID_VALUES,
  type CreateSessionResponse,
  type ServerControlEvent,
  type TranscriptWireEvent,
  type WorkflowSnapshotPayload,
  type WorkflowStepRuntimeState,
} from '@/contracts';
import type { WorkflowStepId } from '@/domain/einzelunternehmen/types';
import type {
  RealtimeSessionAdapter,
  SessionApiClient,
  TransportEvents,
} from '@/adapters/interfaces';
import {
  SessionMachineProvider,
  useConnectionStatus,
  useSessionActorRef,
  useTurnTakingState,
} from '@/machines/SessionMachineContext';
import { useTranscriptStore } from '@/stores/transcriptStore';
import { useUiStore } from '@/stores/uiStore';
import { TextComposerInput } from '../TextComposerInput';

function makeWorkflowSnapshot(): WorkflowSnapshotPayload {
  const steps = Object.fromEntries(
    WORKFLOW_STEP_ID_VALUES.map((stepId) => [
      stepId,
      {
        stepId,
        status: 'action_required',
        updatedAt: '2026-04-10T09:00:00.000Z',
        updatedBy: 'system',
      } satisfies WorkflowStepRuntimeState,
    ]),
  ) as Record<WorkflowStepId, WorkflowStepRuntimeState>;

  return {
    version: 1,
    updatedAt: '2026-04-10T09:00:00.000Z',
    facts: {
      rulesYear: 2026,
      businessStartDate: null,
      citizenshipGroup: 'at',
      idAustriaStatus: 'full',
      isFirstTimeFounder: true,
      useUspEgruendungBundle: true,
      activityDescription: null,
      tradeCategory: 'unknown',
      qualificationProof: 'unknown',
      expectedAnnualGrossRevenueEur: null,
      expectedAnnualProfitEur: null,
      isAlsoEmployedAsvg: false,
      vatRegime: 'unknown',
      hasEuCrossBorderServices: null,
      finanzamtRequestedClarification: false,
      plansEmployees: false,
      wantsFantasyName: false,
    },
    userLockedFacts: [],
    steps,
    legalStatus: {
      canWork: 'not_yet',
      canIssueInvoices: 'not_yet',
      canWorkReasonKey: 'capabilities.work.notYetClassificationMissing',
      canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
      activeDeadlines: [],
      warningKeys: [],
    },
    activeStepId: 'activity_classification',
  };
}

function createComposerHarness() {
  const listeners = new Map<keyof TransportEvents, Set<(payload: unknown) => void>>();
  let connected = false;

  const adapter: RealtimeSessionAdapter & {
    emit<K extends keyof TransportEvents>(event: K, payload: TransportEvents[K]): void;
  } = {
    connect: vi.fn(async () => {
      connected = true;
    }),
    disconnect: vi.fn(async () => {
      connected = false;
    }),
    isConnected: () => connected,
    canPlaybackAudio: () => true,
    unlockAudioPlayback: vi.fn(async () => true),
    setMicEnabled: vi.fn(async () => {}),
    setCameraEnabled: vi.fn(async () => {}),
    setScreenShareEnabled: vi.fn(async () => {}),
    setVisionPaused: vi.fn(async () => {}),
    switchDevice: vi.fn(async () => {}),
    publishControl: vi.fn(async () => {}),
    sendFrame: vi.fn(async () => {}),
    invokeRpc: vi.fn(async () => '{}'),
    registerRpcHandler: vi.fn(() => () => {}),
    getLocalAudioStream: () => null,
    getRemoteAudioStream: () => null,
    getLocalVideoStream: () => null,
    on(event, handler) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(handler as (payload: unknown) => void);
      return () => {
        set?.delete(handler as (payload: unknown) => void);
      };
    },
    emit(event, payload) {
      for (const handler of listeners.get(event) ?? []) {
        handler(payload);
      }
    },
  };

  const sessionResponse: CreateSessionResponse = {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 'sess-composer-1',
    createdAt: '2026-04-10T09:00:00.000Z',
    locale: 'de-AT',
    transport: {
      provider: 'mock',
      wsUrl: 'wss://rtc.example.at',
      roomName: 'room-composer-1',
      participantIdentity: 'user-1',
      token: 'jwt-composer-1',
      tokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
    },
    timing: {
      idleWarningAfterSec: 240,
      idleTimeoutAfterSec: 300,
      maxDurationSec: 3600,
      heartbeatIntervalSec: 15,
    },
    capabilities: {
      voiceEnabled: true,
      cameraEnabled: true,
      screenShareEnabled: true,
      serverVadEnabled: true,
      bargeInEnabled: true,
      videoIngestionMode: 'webrtc_track',
      maxVideoFps: 2,
      maxFrameDimensionPx: 1280,
    },
    initialWorkflow: makeWorkflowSnapshot(),
    latestSeq: 0,
  };

  const apiClient: SessionApiClient = {
    createSession: vi.fn(async () => sessionResponse),
    refreshToken: vi.fn(async () => ({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-composer-1',
      token: 'jwt-composer-2',
      tokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      wsUrl: 'wss://rtc.example.at',
      requiresFullResync: false,
    })),
    extendSession: vi.fn(async () => ({
      sessionId: 'sess-composer-1',
      newIdleTimeoutAt: new Date(Date.now() + 600_000).toISOString(),
    })),
    endSession: vi.fn(async () => {}),
    endSessionBeacon: vi.fn(() => true),
  };

  return { adapter, apiClient };
}

function ComposerHarness() {
  const sessionActor = useSessionActorRef();
  const connStatus = useConnectionStatus();
  const turnState = useTurnTakingState();

  return (
    <div>
      <span data-testid="probe-conn">{connStatus}</span>
      <span data-testid="probe-turn">{turnState}</span>
      <button
        type="button"
        data-testid="probe-connect"
        onClick={() => sessionActor.send({ type: 'START_SESSION', requestedModalities: ['text'] })}
      >
        Connect
      </button>
      <button
        type="button"
        data-testid="probe-disconnect"
        onClick={() => sessionActor.send({ type: 'END_SESSION', reason: 'user_ended' })}
      >
        Disconnect
      </button>
      <TextComposerInput attachedFrameSeq={42} />
    </div>
  );
}

describe('TextComposerInput', () => {
  beforeEach(async () => {
    useTranscriptStore.getState().resetTranscript();
    useUiStore.getState().resetUiPrefs();
    await i18n.changeLanguage('de-AT');
  });

  it('submits on Enter, inserts newline on Shift+Enter, and preserves typed draft when disconnected', async () => {
    const user = userEvent.setup();
    const { adapter, apiClient } = createComposerHarness();

    render(
      <SessionMachineProvider input={{ adapter, apiClient, enableTokenAutoRefresh: false }}>
        <ComposerHarness />
      </SessionMachineProvider>,
    );

    const input = screen.getByTestId('text-composer-input') as HTMLTextAreaElement;
    const sendBtn = screen.getByTestId('text-composer-send');

    expect(screen.getByTestId('probe-conn')).toHaveTextContent('disconnected');
    expect(input).toBeDisabled();
    expect(sendBtn).toBeDisabled();

    await user.click(screen.getByTestId('probe-connect'));
    await waitFor(() => {
      expect(screen.getByTestId('probe-conn')).toHaveTextContent('connected');
    });

    expect(input).toBeEnabled();
    await user.type(input, 'Zeile 1{Shift>}{Enter}{/Shift}Zeile 2');
    expect(input.value).toBe('Zeile 1\nZeile 2');
    expect(useUiStore.getState().composerDraft).toBe('Zeile 1\nZeile 2');
    expect(useTranscriptStore.getState().orderedIds).toHaveLength(0);

    await user.click(screen.getByTestId('probe-disconnect'));
    await waitFor(() => {
      expect(screen.getByTestId('probe-conn')).toHaveTextContent('disconnected');
    });

    expect(input).toBeDisabled();
    expect(sendBtn).toBeDisabled();
    expect(input.value).toBe('Zeile 1\nZeile 2');
    expect(useUiStore.getState().composerDraft).toBe('Zeile 1\nZeile 2');

    await user.click(screen.getByTestId('probe-connect'));
    await waitFor(() => {
      expect(screen.getByTestId('probe-conn')).toHaveTextContent('connected');
    });

    expect(input.value).toBe('Zeile 1\nZeile 2');
    input.focus();
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });

    expect(useUiStore.getState().composerDraft).toBe('');
    expect(useTranscriptStore.getState().orderedIds).toHaveLength(1);
    const optimisticId = useTranscriptStore.getState().orderedIds[0];
    expect(useTranscriptStore.getState().itemsById[optimisticId]).toEqual(
      expect.objectContaining({
        role: 'user',
        status: 'optimistic',
        text: 'Zeile 1\nZeile 2',
      }),
    );
    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'text.send',
        payload: expect.objectContaining({
          text: 'Zeile 1\nZeile 2',
          attachedFrameSeq: 42,
          interruptActiveTurn: false,
        }),
      }),
    );
  });

  it('triggers barge-in when submitting typed text while AI is speaking', async () => {
    const user = userEvent.setup();
    const { adapter, apiClient } = createComposerHarness();
    const duckAiAudio = vi.fn();
    const markItemInterruptedOptimistic = vi.fn();

    render(
      <SessionMachineProvider
        input={{
          adapter,
          apiClient,
          enableTokenAutoRefresh: false,
          sinks: {
            duckAiAudio,
            markItemInterruptedOptimistic,
            onTranscriptEvent: (event: TranscriptWireEvent) => {
              useTranscriptStore.getState().applyWireEvent(event);
            },
          },
        }}
      >
        <ComposerHarness />
      </SessionMachineProvider>,
    );

    await user.click(screen.getByTestId('probe-connect'));
    await waitFor(() => {
      expect(screen.getByTestId('probe-conn')).toHaveTextContent('connected');
    });

    act(() => {
      adapter.emit('controlEvent', {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-composer-1',
        eventId: 'ev-ai-speak',
        seq: 1,
        sentAtMs: 1_700_000_001_000,
        type: 'agent.turn_state',
        payload: {
          turnId: 'turn-ai-speak-1',
          state: 'speaking',
          activeItemId: 'item-ai-speak-1',
        },
      } satisfies ServerControlEvent);
    });

    expect(screen.getByTestId('probe-turn')).toHaveTextContent('speaking');
    const sendBtn = screen.getByTestId('text-composer-send');
    expect(sendBtn).toHaveAttribute('aria-label', 'Senden und unterbrechen');

    const input = screen.getByTestId('text-composer-input');
    await user.type(input, 'Bitte abbrechen, ich habe Regelbesteuerung.');
    await user.click(sendBtn);

    expect(screen.getByTestId('probe-turn')).toHaveTextContent('thinking');
    expect(duckAiAudio).toHaveBeenCalledTimes(1);
    expect(markItemInterruptedOptimistic).toHaveBeenCalledWith(
      expect.objectContaining({
        turnId: 'turn-ai-speak-1',
        itemId: 'item-ai-speak-1',
        reason: 'text_override',
      }),
    );

    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'turn.interrupt',
        payload: expect.objectContaining({
          targetTurnId: 'turn-ai-speak-1',
          targetItemId: 'item-ai-speak-1',
          trigger: 'text_submit',
        }),
      }),
    );
    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'text.send',
        payload: expect.objectContaining({
          text: 'Bitte abbrechen, ich habe Regelbesteuerung.',
          interruptActiveTurn: true,
        }),
      }),
    );
  });
});
