import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '@/i18n';
import {
  PROTOCOL_VERSION,
  WORKFLOW_STEP_ID_VALUES,
  type CreateSessionResponse,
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
import { SessionMachineProvider, useSessionActorRef } from '@/machines/SessionMachineContext';

function useTranscriptFeedTestConnect() {
  return useSessionActorRef();
}
import { useTranscriptStore } from '@/stores/transcriptStore';
import { useUiStore } from '@/stores/uiStore';
import { useWorkflowStore } from '@/stores/workflowStore';
import { TranscriptTurnRow } from '../TranscriptTurnRow';
import { UnifiedTranscriptFeed } from '../UnifiedTranscriptFeed';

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
      businessStartDate: '2026-05-01',
      citizenshipGroup: 'at',
      idAustriaStatus: 'full',
      isFirstTimeFounder: true,
      useUspEgruendungBundle: true,
      activityDescription: 'IT-Beratung',
      tradeCategory: 'freies_gewerbe',
      qualificationProof: 'not_applicable',
      expectedAnnualGrossRevenueEur: 42000,
      expectedAnnualProfitEur: 28000,
      isAlsoEmployedAsvg: false,
      vatRegime: 'kleinunternehmer',
      hasEuCrossBorderServices: false,
      finanzamtRequestedClarification: false,
      plansEmployees: false,
      wantsFantasyName: false,
    },
    userLockedFacts: [],
    steps,
    legalStatus: {
      canWork: 'not_yet',
      canIssueInvoices: 'not_yet',
      canWorkReasonKey: 'capabilities.work.notYetGisaPending',
      canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
      activeDeadlines: [],
      warningKeys: [],
    },
    activeStepId: 'activity_classification',
  };
}

function createTestHarness() {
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
    sessionId: 'sess-transcript-1',
    createdAt: '2026-04-10T09:00:00.000Z',
    locale: 'de-AT',
    transport: {
      provider: 'mock',
      wsUrl: 'wss://rtc.example.at',
      roomName: 'room-transcript-1',
      participantIdentity: 'user-1',
      token: 'jwt-transcript-1',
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
      sessionId: 'sess-transcript-1',
      token: 'jwt-transcript-2',
      tokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      wsUrl: 'wss://rtc.example.at',
      requiresFullResync: false,
    })),
    extendSession: vi.fn(async () => ({
      sessionId: 'sess-transcript-1',
      newIdleTimeoutAt: new Date(Date.now() + 600_000).toISOString(),
    })),
    endSession: vi.fn(async () => {}),
    endSessionBeacon: vi.fn(() => true),
  };

  return { adapter, apiClient };
}

function pushTranscriptEvent(event: TranscriptWireEvent) {
  act(() => {
    useTranscriptStore.getState().applyWireEvent(event);
  });
}

describe('UnifiedTranscriptFeed, FirstRunEmptyState, TranscriptTurnRow, InterimVoiceGhostRow, and VisualAttachmentLightbox', () => {
  beforeEach(async () => {
    useTranscriptStore.getState().resetTranscript();
    useWorkflowStore.getState().resetWorkflow({ clearStorage: true });
    useUiStore.getState().resetUiPrefs();
    await i18n.changeLanguage('de-AT');
  });

  it('renders FirstRunEmptyState when transcript is empty and wires quick-start actions', async () => {
    const user = userEvent.setup();
    const { adapter, apiClient } = createTestHarness();
    const onStartVoiceSession = vi.fn();

    render(
      <SessionMachineProvider
        input={{
          adapter,
          apiClient,
          enableTokenAutoRefresh: false,
          requestMediaPermissions: async () => ({ audioGranted: true, videoGranted: false }),
        }}
      >
        <UnifiedTranscriptFeed onStartVoiceSession={onStartVoiceSession} />
      </SessionMachineProvider>,
    );

    const feed = screen.getByTestId('transcript-feed');
    expect(feed).toHaveAttribute('aria-live', 'polite');

    const emptyState = screen.getByTestId('first-run-empty');
    expect(emptyState).toHaveTextContent('Gründung Ihres Einzelunternehmens starten');
    expect(emptyState).not.toHaveTextContent('Noch keine Nachrichten');

    await user.click(screen.getByTestId('empty-start-voice-btn'));
    expect(onStartVoiceSession).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('empty-open-profile-btn'));
    expect(useUiStore.getState().caseProfileOpen).toBe(true);

    await user.click(screen.getByTestId('starter-prompt-classification'));
    expect(useUiStore.getState().composerDraft).toContain('Tätigkeit rechtlich einordnen');
  });

  it('isolates item-level subscriptions so streaming deltas never re-render older turns or the feed', () => {
    pushTranscriptEvent({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-1',
      eventId: 'ev-1',
      seq: 1,
      sentAtMs: 1_700_000_001_000,
      type: 'transcript.item.upsert',
      payload: {
        itemId: 'item-old',
        turnId: 'turn-1',
        revision: 1,
        timestampMs: 1_700_000_001_000,
        role: 'user',
        modality: 'text',
        status: 'final',
        text: 'Ich möchte eine IT-Beratung gründen.',
      },
    });

    pushTranscriptEvent({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-1',
      eventId: 'ev-2',
      seq: 2,
      sentAtMs: 1_700_000_002_000,
      type: 'transcript.item.upsert',
      payload: {
        itemId: 'item-stream',
        turnId: 'turn-2',
        revision: 1,
        timestampMs: 1_700_000_002_000,
        role: 'assistant',
        modality: 'voice',
        status: 'streaming',
        text: '',
      },
    });

    const onRenderOld = vi.fn();
    const onRenderStream = vi.fn();
    const { adapter, apiClient } = createTestHarness();

    render(
      <SessionMachineProvider input={{ adapter, apiClient, enableTokenAutoRefresh: false }}>
        <UnifiedTranscriptFeed />
        <React.Profiler id="row-old" onRender={onRenderOld}>
          <TranscriptTurnRow itemId="item-old" />
        </React.Profiler>
        <React.Profiler id="row-stream" onRender={onRenderStream}>
          <TranscriptTurnRow itemId="item-stream" />
        </React.Profiler>
      </SessionMachineProvider>,
    );

    expect(onRenderOld).toHaveBeenCalledTimes(1);
    expect(onRenderStream).toHaveBeenCalledTimes(1);

    const deltaChunks = [
      '**Freies Gewerbe**: ',
      'Sofortige Ausübung nach § 340 Abs. 1 GewO.\n\n',
      '| Schritt | Frist |\n| --- | --- |\n| SVS | 1 Monat |',
    ];

    let offset = 0;
    deltaChunks.forEach((chunk, idx) => {
      pushTranscriptEvent({
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-1',
        eventId: `ev-delta-${idx}`,
        seq: 3 + idx,
        sentAtMs: 1_700_000_002_100 + idx * 50,
        type: 'transcript.item.delta',
        payload: {
          itemId: 'item-stream',
          turnId: 'turn-2',
          revision: 2 + idx,
          offsetChar: offset,
          deltaText: chunk,
        },
      });
      offset += chunk.length;
    });

    // Older turn must never re-render when streaming deltas update another turn
    expect(onRenderOld).toHaveBeenCalledTimes(1);
    expect(onRenderStream.mock.calls.length).toBeGreaterThanOrEqual(1 + deltaChunks.length);

    const countBeforeNewTurn = onRenderStream.mock.calls.length;

    // Appending a brand-new item updates orderedIds without re-rendering earlier memoized rows
    pushTranscriptEvent({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-1',
      eventId: 'ev-new-turn',
      seq: 10,
      sentAtMs: 1_700_000_003_000,
      type: 'transcript.item.upsert',
      payload: {
        itemId: 'item-new',
        turnId: 'turn-3',
        revision: 1,
        timestampMs: 1_700_000_003_000,
        role: 'user',
        modality: 'text',
        status: 'final',
        text: 'Danke!',
      },
    });

    expect(onRenderOld).toHaveBeenCalledTimes(1);
    expect(onRenderStream).toHaveBeenCalledTimes(countBeforeNewTurn);

    const streamedNodes = screen.getAllByTestId('transcript-item-item-stream');
    expect(streamedNodes[0]).toHaveTextContent('Freies Gewerbe');
    expect(streamedNodes[0].querySelector('strong')).toHaveTextContent('Freies Gewerbe');
    expect(streamedNodes[0].querySelector('table')).toBeInTheDocument();
  });

  it('renders InterimVoiceGhostRow with subdued WCAG-compliant tokens and transitions cleanly to final', () => {
    const { adapter, apiClient } = createTestHarness();

    render(
      <SessionMachineProvider input={{ adapter, apiClient, enableTokenAutoRefresh: false }}>
        <UnifiedTranscriptFeed />
      </SessionMachineProvider>,
    );

    pushTranscriptEvent({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-1',
      eventId: 'ev-interim-1',
      seq: 1,
      sentAtMs: 1_700_000_001_000,
      type: 'transcript.item.upsert',
      payload: {
        itemId: 'item-voice-1',
        turnId: 'turn-voice-1',
        revision: 1,
        timestampMs: 1_700_000_001_000,
        role: 'user',
        modality: 'voice',
        status: 'interim',
        text: 'Ich rechne mit rund 42.000 Euro',
        sttConfidence: 0.88,
      },
    });

    const ghost = screen.getByTestId('interim-voice-ghost');
    expect(ghost).toHaveTextContent('Ich rechne mit rund 42.000 Euro');
    expect(ghost).toHaveTextContent('88%');
    expect(ghost.className).toContain('text-text-secondary');
    expect(ghost.className).toContain('bg-surface-rail');

    pushTranscriptEvent({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-1',
      eventId: 'ev-final-1',
      seq: 2,
      sentAtMs: 1_700_000_001_500,
      type: 'transcript.item.upsert',
      payload: {
        itemId: 'item-voice-1',
        turnId: 'turn-voice-1',
        revision: 2,
        timestampMs: 1_700_000_001_000,
        role: 'user',
        modality: 'voice',
        status: 'final',
        text: 'Ich rechne mit rund 42.000 Euro Bruttoumsatz.',
        sttConfidence: 0.96,
      },
    });

    expect(screen.queryByTestId('interim-voice-ghost')).not.toBeInTheDocument();
    const finalRow = screen.getByTestId('transcript-item-item-voice-1');
    expect(finalRow).toHaveTextContent('Ich rechne mit rund 42.000 Euro Bruttoumsatz.');
    expect(screen.getByTestId('transcript-modality-item-voice-1')).toHaveTextContent('Sprache');
  });

  it('shows interrupted marker when truncated, opens attachment lightbox via click and closes on Escape, and retries failed items', async () => {
    const user = userEvent.setup();
    const { adapter, apiClient } = createTestHarness();
    const onRetryFailedItem = vi.fn();

    render(
      <SessionMachineProvider input={{ adapter, apiClient, enableTokenAutoRefresh: false }}>
        <UnifiedTranscriptFeed onRetryFailedItem={onRetryFailedItem} />
      </SessionMachineProvider>,
    );

    pushTranscriptEvent({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-1',
      eventId: 'ev-ai-stream',
      seq: 1,
      sentAtMs: 1_700_000_001_000,
      type: 'transcript.item.upsert',
      payload: {
        itemId: 'item-ai-1',
        turnId: 'turn-ai-1',
        revision: 1,
        timestampMs: 1_700_000_001_000,
        role: 'assistant',
        modality: 'multimodal',
        status: 'streaming',
        text: 'Sie können sofort starten und Rechnungen stellen.',
      },
    });

    pushTranscriptEvent({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-1',
      eventId: 'ev-ai-int',
      seq: 2,
      sentAtMs: 1_700_000_001_300,
      type: 'transcript.item.interrupted',
      payload: {
        itemId: 'item-ai-1',
        turnId: 'turn-ai-1',
        revision: 2,
        interruptedAtChar: 24,
        reason: 'user_barge_in',
        truncatedText: 'Sie können sofort starten',
      },
    });

    pushTranscriptEvent({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-1',
      eventId: 'ev-att-1',
      seq: 3,
      sentAtMs: 1_700_000_001_400,
      type: 'transcript.attachment.added',
      payload: {
        itemId: 'item-ai-1',
        turnId: 'turn-ai-1',
        attachment: {
          attachmentId: 'att-gisa-1',
          source: 'screen',
          capturedAtMs: 1_700_000_001_400,
          frameSeq: 7,
          width: 1280,
          height: 720,
          caption: 'USP eGründung GISA-Formular',
        },
      },
    });

    const interruptedRow = screen.getByTestId('transcript-item-item-ai-1');
    expect(interruptedRow).toHaveTextContent('Sie können sofort starten');
    expect(screen.getByTestId('transcript-interrupted-item-ai-1')).toHaveTextContent(
      '(unterbrochen)',
    );

    await user.click(screen.getByTestId('attachment-thumb-att-gisa-1'));
    const lightbox = await screen.findByTestId('attachment-lightbox-att-gisa-1');
    expect(lightbox).toHaveTextContent('USP eGründung GISA-Formular');
    expect(lightbox).toHaveTextContent('1280x720');

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByTestId('attachment-lightbox-att-gisa-1')).not.toBeInTheDocument();
    });

    act(() => {
      useTranscriptStore.getState().addOptimisticTextMessage({
        clientTempId: 'temp-fail-1',
        text: 'Fehlgeschlagene Nachricht',
        timestampMs: 1_700_000_002_000,
      });
      useTranscriptStore.getState().markOptimisticFailed('temp-fail-1');
    });

    const retryBtn = screen.getByTestId('transcript-retry-temp-fail-1');
    await user.click(retryBtn);
    expect(onRetryFailedItem).toHaveBeenCalledWith(
      expect.objectContaining({
        itemId: 'temp-fail-1',
        text: 'Fehlgeschlagene Nachricht',
        status: 'failed',
      }),
    );
  });

  it('pauses smart auto-scroll when user scrolls up and jumps to latest on click', async () => {
    const user = userEvent.setup();
    const { adapter, apiClient } = createTestHarness();

    pushTranscriptEvent({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-1',
      eventId: 'ev-scroll-1',
      seq: 1,
      sentAtMs: 1_700_000_001_000,
      type: 'transcript.item.upsert',
      payload: {
        itemId: 'item-scroll-1',
        turnId: 'turn-s1',
        revision: 1,
        timestampMs: 1_700_000_001_000,
        role: 'assistant',
        modality: 'text',
        status: 'final',
        text: 'Erste Nachricht',
      },
    });

    render(
      <SessionMachineProvider input={{ adapter, apiClient, enableTokenAutoRefresh: false }}>
        <UnifiedTranscriptFeed />
      </SessionMachineProvider>,
    );

    const feed = screen.getByTestId('transcript-feed');
    Object.defineProperty(feed, 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty(feed, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(feed, 'scrollTop', { value: 100, writable: true, configurable: true });

    fireEvent.scroll(feed);
    expect(screen.getByTestId('transcript-jump-to-latest')).toBeInTheDocument();

    pushTranscriptEvent({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-1',
      eventId: 'ev-scroll-2',
      seq: 2,
      sentAtMs: 1_700_000_002_000,
      type: 'transcript.item.upsert',
      payload: {
        itemId: 'item-scroll-2',
        turnId: 'turn-s2',
        revision: 1,
        timestampMs: 1_700_000_002_000,
        role: 'assistant',
        modality: 'text',
        status: 'final',
        text: 'Zweite Nachricht während hochgescrollt',
      },
    });

    const jumpBtn = screen.getByTestId('transcript-jump-to-latest');
    expect(jumpBtn).toHaveTextContent('1 neue Nachrichten');
    expect(feed.scrollTop).toBe(100);

    await user.click(jumpBtn);
    expect(feed.scrollTop).toBe(1200);
    expect(screen.queryByTestId('transcript-jump-to-latest')).not.toBeInTheDocument();
  });

  it('wires connected tool undo, fact proposal resolution, failed retry, and English locale inside UnifiedTranscriptFeed', async () => {
    const user = userEvent.setup();
    const { adapter, apiClient } = createTestHarness();

    await i18n.changeLanguage('en');

    const ConnectTrigger = () => {
      const sessionActor = useTranscriptFeedTestConnect();
      return (
        <button
          type="button"
          data-testid="feed-connect-btn"
          onClick={() => sessionActor.send({ type: 'START_SESSION', requestedModalities: ['text'] })}
        >
          Connect
        </button>
      );
    };

    render(
      <SessionMachineProvider input={{ adapter, apiClient, enableTokenAutoRefresh: false }}>
        <ConnectTrigger />
        <UnifiedTranscriptFeed />
      </SessionMachineProvider>,
    );

    await user.click(screen.getByTestId('feed-connect-btn'));
    await waitFor(() => {
      expect(adapter.connect).toHaveBeenCalledTimes(1);
    });

    act(() => {
      useWorkflowStore.getState().applyPatch({
        baseVersion: 0,
        newVersion: 1,
        updatedAt: '2026-04-10T09:05:00.000Z',
        lastMutationId: 'mut-feed-1',
        triggeredByToolCallId: 'tc-feed-1',
        factChanges: { tradeCategory: 'freies_gewerbe' },
      });
      useWorkflowStore.getState().applyOptimisticFactOverride({
        changes: { expectedAnnualGrossRevenueEur: 40000 },
        lockFacts: true,
      });
      useWorkflowStore.getState().applyFactProposal({
        proposalId: 'prop-feed-1',
        factKey: 'expectedAnnualGrossRevenueEur',
        proposedValue: 50000,
        rationale: 'Updated revenue mentioned in call.',
      });
    });

    pushTranscriptEvent({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-transcript-1',
      eventId: 'ev-tool-1',
      seq: 1,
      sentAtMs: 1_700_000_001_000,
      type: 'transcript.item.upsert',
      payload: {
        itemId: 'item-ai-tool',
        turnId: 'turn-ai-tool',
        revision: 1,
        timestampMs: 1_700_000_001_000,
        role: 'assistant',
        modality: 'text',
        status: 'final',
        text: 'Updated your trade category.',
      },
    });
    pushTranscriptEvent({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-transcript-1',
      eventId: 'ev-tool-badge-1',
      seq: 2,
      sentAtMs: 1_700_000_001_100,
      type: 'transcript.tool_call.upsert',
      payload: {
        itemId: 'item-ai-tool',
        turnId: 'turn-ai-tool',
        toolCall: {
          toolCallId: 'tc-feed-1',
          toolName: 'update_workflow_facts',
          status: 'succeeded',
          startedAtMs: 1_700_000_001_000,
          finishedAtMs: 1_700_000_001_050,
          undoMutationId: 'mut-feed-1',
        },
      },
    });

    expect(screen.getByTestId('tool-call-tc-feed-1')).toHaveTextContent('Updated case facts');
    expect(screen.getByTestId('fact-proposal-prop-feed-1')).toHaveTextContent(
      'Conflicting value from conversation',
    );

    await user.click(screen.getByTestId('tool-undo-tc-feed-1'));
    expect(useWorkflowStore.getState().facts.tradeCategory).toBe('unknown');

    await user.click(screen.getByTestId('fact-proposal-accept-prop-feed-1'));
    expect(useWorkflowStore.getState().facts.expectedAnnualGrossRevenueEur).toBe(50000);

    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workflow.fact_override',
      }),
    );

    act(() => {
      useTranscriptStore.getState().addOptimisticTextMessage({
        clientTempId: 'fail-retry-connected',
        text: 'Retry while connected',
        timestampMs: 1_700_000_005_000,
      });
      useTranscriptStore.getState().markOptimisticFailed('fail-retry-connected');
    });

    await user.click(screen.getByTestId('transcript-retry-fail-retry-connected'));
    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'text.send',
        payload: expect.objectContaining({
          clientTempId: 'fail-retry-connected',
          text: 'Retry while connected',
        }),
      }),
    );
  });
});
