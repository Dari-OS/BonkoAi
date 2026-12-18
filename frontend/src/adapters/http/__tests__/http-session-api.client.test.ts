import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionApiError } from '@/adapters/interfaces';
import {
  PROTOCOL_VERSION,
  WORKFLOW_STEP_ID_VALUES,
  type CreateSessionResponse,
  type WorkflowSnapshotPayload,
  type WorkflowStepRuntimeState,
} from '@/contracts';
import type { WorkflowStepId } from '@/domain/einzelunternehmen/types';
import { HttpSessionApiClient } from '../http-session-api.client';

function makeWorkflowSnapshot(): WorkflowSnapshotPayload {
  const steps = Object.fromEntries(
    WORKFLOW_STEP_ID_VALUES.map((stepId) => [
      stepId,
      {
        stepId,
        status: stepId === 'activity_classification' ? 'active' : 'action_required',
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
      activeDeadlines: [],
      warningKeys: [],
    },
    activeStepId: 'activity_classification',
  };
}

function makeCreateSessionResponse(): CreateSessionResponse {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 'sess-http-1',
    createdAt: '2026-04-01T10:00:00.000Z',
    locale: 'de-AT',
    transport: {
      provider: 'livekit',
      wsUrl: 'wss://rtc.example.at',
      roomName: 'bonko-sess-http-1',
      participantIdentity: 'founder-1',
      token: 'jwt-123',
      tokenExpiresAt: '2026-04-01T10:15:00.000Z',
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
}

describe('HttpSessionApiClient', () => {
  const originalSendBeacon = navigator.sendBeacon;

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(navigator, 'sendBeacon', {
      value: originalSendBeacon,
      configurable: true,
      writable: true,
    });
  });

  it('creates, refreshes, extends, and ends sessions with Zod validation and auth headers', async () => {
    const createPayload = makeCreateSessionResponse();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(createPayload), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            protocolVersion: PROTOCOL_VERSION,
            sessionId: 'sess-http-1',
            token: 'jwt-456',
            tokenExpiresAt: '2026-04-01T10:30:00.000Z',
            wsUrl: 'wss://rtc.example.at',
            requiresFullResync: false,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            sessionId: 'sess-http-1',
            newIdleTimeoutAt: '2026-04-01T10:20:00.000Z',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const client = new HttpSessionApiClient({
      baseUrl: 'https://api.bonko.at/',
      getAuthToken: () => 'bearer-secret',
      fetchImpl: fetchMock,
    });

    const created = await client.createSession({
      locale: 'de-AT',
      clientVersion: '0.1.0',
      requestedModalities: ['text', 'voice'],
    });
    expect(created).toEqual(createPayload);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://api.bonko.at/api/v1/sessions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer bearer-secret',
          'Content-Type': 'application/json',
        }),
      }),
    );

    const refreshed = await client.refreshToken('sess-http-1', {
      reason: 'expiring_soon',
      resumeFromSeq: 14,
    });
    expect(refreshed.token).toBe('jwt-456');
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://api.bonko.at/api/v1/sessions/sess-http-1/token',
      expect.any(Object),
    );

    const extended = await client.extendSession('sess-http-1', { extendBySec: 300 });
    expect(extended.newIdleTimeoutAt).toBe('2026-04-01T10:20:00.000Z');
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      'https://api.bonko.at/api/v1/sessions/sess-http-1/extend',
      expect.any(Object),
    );

    await expect(client.endSession('sess-http-1', 'user_ended')).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      'https://api.bonko.at/api/v1/sessions/sess-http-1/end',
      expect.objectContaining({
        body: JSON.stringify({ reason: 'user_ended' }),
      }),
    );
  });

  it('throws non-retryable SessionApiError when a 200 payload fails Zod schema validation', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          protocolVersion: '9.9',
          sessionId: '',
        }),
        { status: 200 },
      ),
    );

    const client = new HttpSessionApiClient({
      baseUrl: '/api/v1',
      fetchImpl: fetchMock,
    });

    await expect(
      client.refreshToken('sess-1', { reason: 'reconnect', resumeFromSeq: 0 }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof SessionApiError &&
        err.code === 'INTERNAL_ERROR' &&
        err.retryable === false &&
        err.status === 200
      );
    });
  });

  it('maps structured ApiErrorEnvelope and raw HTTP error statuses to SessionApiError', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'RATE_LIMITED',
              retryable: true,
              retryAfterMs: 2500,
              requestId: 'req-rate-1',
              diagnosticMessage: 'Slow down',
            },
          }),
          { status: 429 },
        ),
      )
      .mockResolvedValueOnce(
        new Response('Gateway Timeout', {
          status: 504,
          statusText: 'Gateway Timeout',
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'missing' }), {
          status: 404,
        }),
      );

    const client = new HttpSessionApiClient({
      baseUrl: 'https://api.bonko.at',
      fetchImpl: fetchMock,
    });

    await expect(
      client.extendSession('sess-1', { extendBySec: 120 }),
    ).rejects.toMatchObject({
      name: 'SessionApiError',
      code: 'RATE_LIMITED',
      retryable: true,
      retryAfterMs: 2500,
      requestId: 'req-rate-1',
      status: 429,
      message: 'Slow down',
    });

    await expect(client.endSession('sess-1')).rejects.toMatchObject({
      name: 'SessionApiError',
      code: 'INTERNAL_ERROR',
      retryable: true,
      status: 504,
    });

    await expect(
      client.refreshToken('sess-missing', { reason: 'reconnect', resumeFromSeq: 1 }),
    ).rejects.toMatchObject({
      name: 'SessionApiError',
      code: 'SESSION_NOT_FOUND',
      retryable: false,
      status: 404,
    });
  });

  it('handles caller AbortSignal and request timeout cleanly', async () => {
    vi.useFakeTimers();

    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    const client = new HttpSessionApiClient({
      baseUrl: 'https://api.bonko.at',
      timeoutMs: 2000,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // Timeout case
    const timeoutPromise = client.extendSession('sess-1', { extendBySec: 60 });
    const assertion = expect(timeoutPromise).rejects.toMatchObject({
      name: 'SessionApiError',
      code: 'INTERNAL_ERROR',
      retryable: true,
    });
    await vi.advanceTimersByTimeAsync(2000);
    await assertion;

    // Caller AbortSignal case
    const abortController = new AbortController();
    const abortedPromise = client.extendSession(
      'sess-1',
      { extendBySec: 60 },
      abortController.signal,
    );
    abortController.abort(new DOMException('Cancelled by caller', 'AbortError'));
    await expect(abortedPromise).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('sends endSessionBeacon via navigator.sendBeacon and handles missing API gracefully', async () => {
    const sendBeaconMock = vi.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', {
      value: sendBeaconMock,
      configurable: true,
      writable: true,
    });

    const client = new HttpSessionApiClient({ baseUrl: 'https://api.bonko.at' });
    const sent = client.endSessionBeacon('sess/1', 'idle_timeout');

    expect(sent).toBe(true);
    expect(sendBeaconMock).toHaveBeenCalledTimes(1);
    const [url, blob] = sendBeaconMock.mock.calls[0] as unknown as [string, Blob];
    expect(url).toBe('https://api.bonko.at/api/v1/sessions/sess%2F1/end');
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe('application/json');
    const blobText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
      reader.readAsText(blob);
    });
    expect(blobText).toBe(JSON.stringify({ reason: 'idle_timeout' }));

    Object.defineProperty(navigator, 'sendBeacon', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(client.endSessionBeacon('sess-1')).toBe(false);
  });
});
