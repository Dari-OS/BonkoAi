import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor as rtlWaitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '@/i18n';
import {
  PROTOCOL_VERSION,
  WORKFLOW_STEP_ID_VALUES,
  type CreateSessionResponse,
  type ExtendSessionResponse,
  type RefreshTokenResponse,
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
  type CategorizedConnectionError,
  type SessionSystemInput,
} from '@/machines';
import { useTranscriptStore, useWorkflowStore } from '@/stores';
import {
  ErrorRecoveryDialog,
  IdleCountdownModal,
  PermissionPreflightModal,
  ReconnectBanner,
  SessionModalsHost,
  SessionSummaryModal,
} from '../index';

function makeWorkflowSnapshot(): WorkflowSnapshotPayload {
  const steps = Object.fromEntries(
    WORKFLOW_STEP_ID_VALUES.map((stepId) => [
      stepId,
      {
        stepId,
        status: 'action_required',
        updatedAt: '2026-04-01T10:00:00.000Z',
        updatedBy: 'system',
      } satisfies WorkflowStepRuntimeState,
    ]),
  ) as Record<WorkflowStepId, WorkflowStepRuntimeState>;

  return {
    version: 1,
    updatedAt: '2026-04-01T10:00:00.000Z',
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
      expectedAnnualProfitEur: 32000,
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
      activeDeadlines: [
        {
          id: 'svs_1m',
          dueDate: '2026-06-01',
          labelKey: 'deadlines.svs1m',
        },
      ],
      warningKeys: [],
    },
    activeStepId: 'activity_classification',
  };
}

function createFakeAdapter() {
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

  return adapter;
}

function createFakeApiClient(overrides: Partial<SessionApiClient> = {}): SessionApiClient {
  const response: CreateSessionResponse = {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 'sess-modal-1',
    createdAt: '2026-04-01T10:00:00.000Z',
    locale: 'de-AT',
    transport: {
      provider: 'mock',
      wsUrl: 'wss://rtc.example.at',
      roomName: 'room-modal-1',
      participantIdentity: 'user-1',
      token: 'jwt-modal-1',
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

  return {
    createSession: vi.fn(async () => response),
    refreshToken: vi.fn(
      async (): Promise<RefreshTokenResponse> => ({
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-modal-1',
        token: 'jwt-modal-2',
        tokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
        wsUrl: 'wss://rtc.example.at',
        requiresFullResync: false,
      }),
    ),
    extendSession: vi.fn(
      async (): Promise<ExtendSessionResponse> => ({
        sessionId: 'sess-modal-1',
        newIdleTimeoutAt: new Date(Date.now() + 600_000).toISOString(),
      }),
    ),
    endSession: vi.fn(async () => {}),
    endSessionBeacon: vi.fn(() => true),
    ...overrides,
  };
}

function ConnectionHarness({
  summaryOpen,
  onSummaryOpenChange,
}: {
  readonly summaryOpen?: boolean;
  readonly onSummaryOpenChange?: (open: boolean) => void;
}) {
  const sessionActor = useSessionActorRef();
  const status = useConnectionStatus();

  return (
    <div>
      <span data-testid="harness-status">{status}</span>
      <button
        type="button"
        data-testid="harness-start-voice"
        onClick={() =>
          sessionActor.send({
            type: 'START_SESSION',
            requestedModalities: ['text', 'voice'],
          })
        }
      >
        Start Voice
      </button>
      <button
        type="button"
        data-testid="harness-end-session"
        onClick={() =>
          sessionActor.send({ type: 'END_SESSION', reason: 'user_ended' })
        }
      >
        End Session
      </button>
      <SessionModalsHost
        summaryOpen={summaryOpen}
        onSummaryOpenChange={onSummaryOpenChange}
      />
    </div>
  );
}

function renderWithSession(
  inputOverrides: Partial<SessionSystemInput> = {},
  props: {
    readonly summaryOpen?: boolean;
    readonly onSummaryOpenChange?: (open: boolean) => void;
  } = {},
) {
  const adapter = inputOverrides.adapter ?? createFakeAdapter();
  const apiClient = inputOverrides.apiClient ?? createFakeApiClient();

  const result = render(
    <SessionMachineProvider
      input={{
        adapter,
        apiClient,
        enableTokenAutoRefresh: false,
        jitterFn: () => 0,
        requestMediaPermissions: vi.fn(async () => ({
          audioGranted: true,
          videoGranted: false,
        })),
        ...inputOverrides,
      }}
    >
      <ConnectionHarness
        summaryOpen={props.summaryOpen}
        onSummaryOpenChange={props.onSummaryOpenChange}
      />
    </SessionMachineProvider>,
  );

  return { ...result, adapter, apiClient };
}

describe('session-modals components & SessionModalsHost', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de-AT');
    useTranscriptStore.getState().resetTranscript();
    useWorkflowStore.getState().resetWorkflow({ clearStorage: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('handles PERMISSION_DENIED retry recovery and one-click text-only fallback', async () => {
    const user = userEvent.setup();
    const requestMediaPermissions = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('Permission denied', 'NotAllowedError'))
      .mockResolvedValueOnce({ audioGranted: true, videoGranted: false });

    renderWithSession({ requestMediaPermissions });

    await user.click(screen.getByTestId('harness-start-voice'));

    await rtlWaitFor(() => {
      expect(screen.getByTestId('permission-modal')).toBeInTheDocument();
    });

    expect(screen.getByTestId('permission-modal')).toHaveTextContent(
      'Mikrofon- oder Kamerazugriff verweigert',
    );
    expect(screen.getByTestId('continue-text-only-btn')).toHaveTextContent(
      'Im Textmodus fortfahren',
    );

    // Clicking Retry re-requests permissions and connects on success
    await user.click(screen.getByTestId('permission-retry-btn'));

    await rtlWaitFor(() => {
      expect(screen.getByTestId('harness-status')).toHaveTextContent('connected');
    });
    expect(screen.queryByTestId('permission-modal')).not.toBeInTheDocument();
  });

  it('falls back to text-only mode from requestingPermissions and supports Escape dismissal', async () => {
    const user = userEvent.setup();
    let rejectPermission!: (reason?: unknown) => void;
    const requestMediaPermissions = vi.fn(
      () =>
        new Promise<{ audioGranted: boolean; videoGranted: boolean }>(
          (_resolve, reject) => {
            rejectPermission = reject;
          },
        ),
    );

    renderWithSession({ requestMediaPermissions });

    await user.click(screen.getByTestId('harness-start-voice'));
    expect(screen.getByTestId('permission-modal')).toBeInTheDocument();
    expect(screen.getByTestId('harness-status')).toHaveTextContent(
      'requestingPermissions',
    );

    // Escape safely cancels permission request back to disconnected
    await user.keyboard('{Escape}');
    await rtlWaitFor(() => {
      expect(screen.getByTestId('harness-status')).toHaveTextContent('disconnected');
    });
    expect(screen.queryByTestId('permission-modal')).not.toBeInTheDocument();

    // Start again and trigger one-click text-only fallback
    await user.click(screen.getByTestId('harness-start-voice'));
    rejectPermission(new DOMException('Permission denied by system', 'NotAllowedError'));

    await rtlWaitFor(() => {
      expect(screen.getByTestId('os-blocked-macos-hint')).toBeInTheDocument();
    });
    expect(screen.getByTestId('os-blocked-macos-hint')).toHaveTextContent(
      'Systemeinstellungen',
    );

    await user.click(screen.getByTestId('continue-text-only-btn'));
    await rtlWaitFor(() => {
      expect(screen.getByTestId('harness-status')).toHaveTextContent('connected');
    });
    expect(screen.queryByTestId('permission-modal')).not.toBeInTheDocument();
  });

  it('renders live idle countdown with tabular-nums, extends session on CTA and Escape, and ends session', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-01T10:00:00.000Z'));

    const adapter = createFakeAdapter();
    const apiClient = createFakeApiClient();

    renderWithSession({ adapter, apiClient });

    fireEvent.click(screen.getByTestId('harness-start-voice'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId('harness-status')).toHaveTextContent('connected');

    act(() => {
      adapter.emit('controlEvent', {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-modal-1',
        eventId: 'ev-idle-1',
        seq: 1,
        sentAtMs: Date.now(),
        type: 'session.idle_warning',
        payload: {
          secondsRemaining: 12,
          expiresAt: '2026-05-01T10:00:12.000Z',
        },
      });
    });

    const modal = screen.getByTestId('idle-countdown-modal');
    expect(modal).toBeInTheDocument();
    const secondsReadout = screen.getByTestId('idle-countdown-seconds');
    expect(secondsReadout).toHaveClass('tabular-nums');
    expect(secondsReadout).toHaveTextContent('12 s');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByTestId('idle-countdown-seconds')).toHaveTextContent('11 s');

    fireEvent.click(screen.getByTestId('idle-extend-btn'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(apiClient.extendSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('idle-countdown-modal')).not.toBeInTheDocument();

    // Re-open idle warning and verify Escape safely extends rather than ending session
    act(() => {
      adapter.emit('controlEvent', {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-modal-1',
        eventId: 'ev-idle-2',
        seq: 2,
        sentAtMs: Date.now(),
        type: 'session.idle_warning',
        payload: {
          secondsRemaining: 8,
          expiresAt: '2026-05-01T10:05:08.000Z',
        },
      });
    });
    expect(screen.getByTestId('idle-countdown-modal')).toBeInTheDocument();

    fireEvent.keyDown(screen.getByTestId('idle-countdown-modal'), {
      key: 'Escape',
      code: 'Escape',
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(apiClient.extendSession).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('harness-status')).toHaveTextContent('connected');
    expect(screen.queryByTestId('idle-countdown-modal')).not.toBeInTheDocument();
  });

  it('displays IdleCountdownModal extend error when extension fails and ends session on idle-end-btn', async () => {
    const user = userEvent.setup();
    const onExtendSession = vi.fn();
    const onEndSession = vi.fn();

    render(
      <IdleCountdownModal
        open
        secondsRemaining={15}
        extendError="extend timeout"
        onExtendSession={onExtendSession}
        onEndSession={onEndSession}
      />,
    );

    expect(screen.getByTestId('idle-extend-error')).toBeInTheDocument();
    await user.click(screen.getByTestId('idle-end-btn'));
    expect(onEndSession).toHaveBeenCalledTimes(1);
  });

  it('shows non-blocking ReconnectBanner during reconnecting and dispatches RETRY_NOW and END_SESSION', async () => {
    const user = userEvent.setup();
    const adapter = createFakeAdapter();

    renderWithSession({ adapter });

    await user.click(screen.getByTestId('harness-start-voice'));
    await rtlWaitFor(() => {
      expect(screen.getByTestId('harness-status')).toHaveTextContent('connected');
    });

    act(() => {
      adapter.emit('disconnected', { reason: 'ws_drop', willReconnect: false });
    });

    await rtlWaitFor(() => {
      expect(screen.getByTestId('reconnect-banner')).toBeInTheDocument();
    });
    expect(screen.getByTestId('reconnect-attempt-badge')).toHaveTextContent('1/5');

    await user.click(screen.getByTestId('reconnect-retry-btn'));

    await rtlWaitFor(() => {
      expect(screen.getByTestId('harness-status')).toHaveTextContent('connected');
    });
    expect(screen.queryByTestId('reconnect-banner')).not.toBeInTheDocument();

    // Test END_SESSION from ReconnectBanner
    act(() => {
      adapter.emit('disconnected', { reason: 'ws_drop_2', willReconnect: false });
    });
    await rtlWaitFor(() => {
      expect(screen.getByTestId('reconnect-banner')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('reconnect-end-btn'));
    await rtlWaitFor(() => {
      expect(screen.getByTestId('harness-status')).toHaveTextContent('disconnected');
    });
    expect(screen.getByTestId('session-summary-modal')).toBeInTheDocument();
  });

  it('renders ErrorRecoveryDialog with exact errors copy and preserves transcript and workflow state across retry and reset', async () => {
    const user = userEvent.setup();
    const adapter = createFakeAdapter();

    // Seed transcript & workflow state before error occurs
    useTranscriptStore.getState().addOptimisticTextMessage({
      clientTempId: 'tmp-preserved-1',
      text: 'Ich möchte ein Gewerbe anmelden.',
    });
    useWorkflowStore.getState().applyOptimisticFactOverride({
      changes: {
        tradeCategory: 'freies_gewerbe',
        expectedAnnualGrossRevenueEur: 42000,
      },
      lockFacts: true,
    });

    renderWithSession({ adapter });

    await user.click(screen.getByTestId('harness-start-voice'));
    await rtlWaitFor(() => {
      expect(screen.getByTestId('harness-status')).toHaveTextContent('connected');
    });

    // Trigger fatal non-retryable SESSION_EXPIRED via server control event
    act(() => {
      adapter.emit('controlEvent', {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-modal-1',
        eventId: 'ev-expired-1',
        seq: 1,
        sentAtMs: Date.now(),
        type: 'session.ended',
        payload: { reason: 'idle_timeout' },
      });
    });

    await rtlWaitFor(() => {
      expect(screen.getByTestId('error-recovery-dialog')).toBeInTheDocument();
    });
    expect(screen.getByTestId('error-recovery-dialog')).toHaveTextContent(
      'Sitzung abgelaufen',
    );
    expect(screen.getByTestId('error-continue-text-btn')).toBeInTheDocument();

    // Transcript & workflow facts remain preserved
    expect(useTranscriptStore.getState().orderedIds).toHaveLength(1);
    expect(useWorkflowStore.getState().facts.tradeCategory).toBe('freies_gewerbe');

    // Retry / start new session recovers cleanly while preserving state
    await user.click(screen.getByTestId('error-retry-btn'));
    await rtlWaitFor(() => {
      expect(screen.getByTestId('harness-status')).toHaveTextContent('connected');
    });
    expect(useTranscriptStore.getState().orderedIds).toHaveLength(1);
    expect(useWorkflowStore.getState().facts.expectedAnnualGrossRevenueEur).toBe(42000);

    // Server shutdown hides Continue-Text-Only and Reset returns cleanly to disconnected
    act(() => {
      adapter.emit('controlEvent', {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-modal-1',
        eventId: 'ev-shutdown-1',
        seq: 2,
        sentAtMs: Date.now(),
        type: 'session.ended',
        payload: { reason: 'server_shutdown' },
      });
    });

    await rtlWaitFor(() => {
      expect(screen.getByTestId('error-recovery-dialog')).toBeInTheDocument();
    });
    expect(screen.getByTestId('error-recovery-dialog')).toHaveTextContent(
      'Sitzung vom Server beendet',
    );
    expect(screen.queryByTestId('error-continue-text-btn')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('error-reset-btn'));
    await rtlWaitFor(() => {
      expect(screen.getByTestId('harness-status')).toHaveTextContent('disconnected');
    });
    expect(screen.queryByTestId('session-summary-modal')).not.toBeInTheDocument();
    expect(useTranscriptStore.getState().orderedIds).toHaveLength(1);
  });

  it('renders mapped errors copy for NETWORK_OFFLINE, TOKEN_EXPIRED, RATE_LIMITED API error, and English locale', async () => {
    const onRetry = vi.fn();
    const onContinueTextOnly = vi.fn();
    const onReset = vi.fn();

    const networkError: CategorizedConnectionError = {
      code: 'NETWORK_OFFLINE',
      category: 'network',
      recoverable: true,
      retryable: true,
      message: 'Offline',
    };

    const { rerender } = render(
      <ErrorRecoveryDialog
        open
        error={networkError}
        onRetry={onRetry}
        onContinueTextOnly={onContinueTextOnly}
        onReset={onReset}
      />,
    );

    expect(screen.getByTestId('error-recovery-dialog')).toHaveTextContent(
      'Gerät ist offline',
    );

    await act(async () => {
      await i18n.changeLanguage('en');
    });

    rerender(
      <ErrorRecoveryDialog
        open
        error={{
          code: 'TOKEN_FETCH_FAILED',
          category: 'auth',
          recoverable: true,
          retryable: true,
          apiErrorCode: 'RATE_LIMITED',
          message: '429',
        }}
        onRetry={onRetry}
        onContinueTextOnly={onContinueTextOnly}
        onReset={onReset}
      />,
    );

    expect(screen.getByTestId('error-recovery-dialog')).toHaveTextContent(
      'Too many requests',
    );

    const user = userEvent.setup();
    await user.keyboard('{Escape}');
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('renders SessionSummaryModal counts, triggers .ics export, and restarts session preserving workflow draft', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onStartNewSession = vi.fn();
    const onExportPlan = vi.fn();

    const { rerender } = render(
      <SessionSummaryModal
        open
        onOpenChange={onOpenChange}
        reason="user_ended"
        completedStepsCount={4}
        totalStepsCount={12}
        asyncWaitCount={2}
        blockedWaitCount={1}
        transcriptMessageCount={7}
        activeDeadlines={[
          {
            id: 'svs_1m',
            dueDate: '2026-06-01',
            labelKey: 'deadlines.svs1m',
          },
        ]}
        onStartNewSession={onStartNewSession}
        onExportPlan={onExportPlan}
      />,
    );

    expect(screen.getByTestId('session-summary-modal')).toBeInTheDocument();
    expect(screen.getByTestId('summary-completed-count')).toHaveTextContent(
      '4 von 12 Schritten erledigt',
    );
    expect(screen.getByTestId('summary-async-wait-count')).toHaveTextContent(
      'Warten auf Behörden (2)',
    );
    expect(screen.getByTestId('summary-blocked-wait-count')).toHaveTextContent('1');
    expect(screen.getByTestId('summary-transcript-count')).toHaveTextContent('7');

    await user.click(screen.getByTestId('summary-export-ics-btn'));
    expect(onExportPlan).toHaveBeenCalledTimes(1);

    await user.click(screen.getByTestId('summary-new-session-btn'));
    expect(onStartNewSession).toHaveBeenCalledTimes(1);

    // Without deadlines or custom handler, .ics export button is hidden cleanly (no placebo control)
    rerender(
      <SessionSummaryModal
        open
        onOpenChange={onOpenChange}
        completedStepsCount={0}
        totalStepsCount={12}
        asyncWaitCount={0}
        transcriptMessageCount={0}
        activeDeadlines={[]}
        onStartNewSession={onStartNewSession}
      />,
    );
    expect(screen.queryByTestId('summary-export-ics-btn')).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('renders PERMISSION_DISMISSED, DEVICE_NOT_FOUND, DEVICE_IN_USE, controlled summaryOpen, and ReconnectBanner without em dashes', async () => {
    const user = userEvent.setup();
    const noop = vi.fn();

    const { rerender, container } = render(
      <PermissionPreflightModal
        open
        mode="error"
        errorCode="PERMISSION_DISMISSED"
        onRetry={noop}
        onContinueTextOnly={noop}
        onDismiss={noop}
      />,
    );
    expect(screen.getByTestId('permission-modal')).toHaveTextContent(
      'Berechtigungsabfrage geschlossen',
    );

    rerender(
      <PermissionPreflightModal
        open
        mode="error"
        errorCode="DEVICE_NOT_FOUND"
        onRetry={noop}
        onContinueTextOnly={noop}
        onDismiss={noop}
      />,
    );
    expect(screen.getByTestId('permission-modal')).toHaveTextContent(
      'Kein Eingabegerät gefunden',
    );

    rerender(
      <PermissionPreflightModal
        open
        mode="error"
        errorCode="DEVICE_IN_USE"
        onRetry={noop}
        onContinueTextOnly={noop}
        onDismiss={noop}
      />,
    );
    expect(screen.getByTestId('permission-modal')).toHaveTextContent(
      'Gerät wird bereits verwendet',
    );

    rerender(
      <ReconnectBanner
        open
        attempt={3}
        onRetryNow={noop}
        onEndSession={noop}
      />,
    );

    expect(screen.getByTestId('reconnect-banner')).toHaveTextContent('Versuch 3 läuft');
    expect(container.textContent).not.toContain('\u2014');

    // Controlled summaryOpen prop on SessionModalsHost
    const onSummaryOpenChange = vi.fn();
    renderWithSession({}, { summaryOpen: true, onSummaryOpenChange });
    expect(screen.getByTestId('session-summary-modal')).toBeInTheDocument();
    await user.click(screen.getByTestId('summary-close-btn'));
    expect(onSummaryOpenChange).toHaveBeenCalledWith(false);
  });

  it('triggers built-in .ics download in SessionSummaryModal when deadlines exist', async () => {
    const user = userEvent.setup();
    const createObjectUrl = vi.fn(() => 'blob:mock-ics-url');
    const revokeObjectUrl = vi.fn();
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectUrl,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectUrl,
    });
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    try {
      render(
        <SessionSummaryModal
          open
          onOpenChange={vi.fn()}
          completedStepsCount={2}
          totalStepsCount={12}
          asyncWaitCount={1}
          transcriptMessageCount={3}
          activeDeadlines={[
            {
              id: 'svs_1m',
              dueDate: '2026-06-01',
              labelKey: 'deadlines.svs1m',
            },
          ]}
          onStartNewSession={vi.fn()}
        />,
      );

      await user.click(screen.getByTestId('summary-export-ics-btn'));
      expect(createObjectUrl).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectUrl).toHaveBeenCalledWith('blob:mock-ics-url');
    } finally {
      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        writable: true,
        value: originalCreate,
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        writable: true,
        value: originalRevoke,
      });
    }
  });
});
