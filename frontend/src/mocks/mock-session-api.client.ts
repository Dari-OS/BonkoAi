import type {
  SessionApiClient,
} from '@/adapters/interfaces/session-api.client';
import { SessionApiError } from '@/adapters/interfaces/session-api.client';
import rules2026 from '@/config/rules/at-einzelunternehmen-2026.json';
import {
  PROTOCOL_VERSION,
  WORKFLOW_STEP_ID_VALUES,
  type ApiErrorCode,
  type CreateSessionRequest,
  type CreateSessionResponse,
  type ExtendSessionRequest,
  type ExtendSessionResponse,
  type RefreshTokenRequest,
  type RefreshTokenResponse,
  type SessionCapabilities,
  type SessionTimingConfig,
  type WorkflowSnapshotPayload,
  type WorkflowStepRuntimeState,
} from '@/contracts';
import type {
  EinzelunternehmenFacts,
  WorkflowStepId,
  WorkflowStepStatus,
} from '@/domain/einzelunternehmen/types';

export interface MockSessionApiClientOptions {
  readonly latencyMs?: number;
  readonly tokenTtlSec?: number;
  readonly failNextCreateWith?: ApiErrorCode;
  readonly failNextRefreshWith?: ApiErrorCode;
  readonly failNextExtendWith?: ApiErrorCode;
  readonly capabilities?: Partial<SessionCapabilities>;
  readonly timing?: Partial<SessionTimingConfig>;
}

export interface RecordedSessionEnd {
  readonly sessionId: string;
  readonly reason: 'user_ended' | 'idle_timeout' | 'fatal_error';
  readonly viaBeacon: boolean;
  readonly timestampMs: number;
}

const DEFAULT_MOCK_CAPABILITIES: SessionCapabilities = {
  voiceEnabled: true,
  cameraEnabled: true,
  screenShareEnabled: true,
  serverVadEnabled: true,
  bargeInEnabled: true,
  videoIngestionMode: 'webrtc_track',
  maxVideoFps: 2,
  maxFrameDimensionPx: 1280,
};

const DEFAULT_MOCK_TIMING: SessionTimingConfig = {
  idleWarningAfterSec: 240,
  idleTimeoutAfterSec: 300,
  maxDurationSec: 3600,
  heartbeatIntervalSec: 15,
};

const INITIAL_STEP_STATUS: Record<WorkflowStepId, WorkflowStepStatus> = {
  id_austria_setup: 'active',
  neufog_neufoe2: 'action_required',
  activity_classification: 'action_required',
  qualification_proof: 'action_required',
  gewerbeanmeldung_gisa: 'action_required',
  svs_registration: 'action_required',
  finanzonline_databox_setup: 'action_required',
  finanzamt_verf24: 'action_required',
  uid_and_ezustellung: 'action_required',
  finanzamt_clarification: 'optional_inactive',
  oegk_elda_employees: 'optional_inactive',
  firmenbuch_eu: 'optional_inactive',
};

export function createSeededFacts(rulesYear = rules2026.effectiveYear): EinzelunternehmenFacts {
  return {
    rulesYear,
    businessStartDate: null,
    citizenshipGroup: 'unknown',
    idAustriaStatus: 'unknown',
    isFirstTimeFounder: null,
    useUspEgruendungBundle: null,
    activityDescription: null,
    tradeCategory: 'unknown',
    qualificationProof: 'unknown',
    expectedAnnualGrossRevenueEur: null,
    expectedAnnualProfitEur: null,
    isAlsoEmployedAsvg: null,
    vatRegime: 'unknown',
    hasEuCrossBorderServices: null,
    finanzamtRequestedClarification: null,
    plansEmployees: null,
    wantsFantasyName: null,
  };
}

export function createSeededInitialWorkflowSnapshot(
  rulesYear = rules2026.effectiveYear,
  nowIso = new Date().toISOString(),
): WorkflowSnapshotPayload {
  const steps = Object.fromEntries(
    WORKFLOW_STEP_ID_VALUES.map((stepId) => [
      stepId,
      {
        stepId,
        status: INITIAL_STEP_STATUS[stepId],
        updatedAt: nowIso,
        updatedBy: 'system',
      } satisfies WorkflowStepRuntimeState,
    ]),
  ) as Record<WorkflowStepId, WorkflowStepRuntimeState>;

  return {
    version: 1,
    updatedAt: nowIso,
    facts: createSeededFacts(rulesYear),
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
    activeStepId: 'id_austria_setup',
  };
}

function createAbortError(): Error {
  if (typeof DOMException === 'function') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function mapApiError(code: ApiErrorCode, requestId: string): SessionApiError {
  switch (code) {
    case 'UNAUTHORIZED':
      return new SessionApiError({
        code,
        retryable: false,
        status: 401,
        requestId,
        message: 'Mock API error: unauthorized request',
      });
    case 'TOKEN_EXPIRED':
      return new SessionApiError({
        code,
        retryable: true,
        status: 401,
        requestId,
        message: 'Mock API error: token expired',
      });
    case 'SESSION_NOT_FOUND':
      return new SessionApiError({
        code,
        retryable: false,
        status: 404,
        requestId,
        message: 'Mock API error: session not found',
      });
    case 'SESSION_EXPIRED':
      return new SessionApiError({
        code,
        retryable: false,
        status: 410,
        requestId,
        message: 'Mock API error: session expired',
      });
    case 'RATE_LIMITED':
      return new SessionApiError({
        code,
        retryable: true,
        retryAfterMs: 1500,
        status: 429,
        requestId,
        message: 'Mock API error: rate limited',
      });
    case 'CAPABILITY_UNAVAILABLE':
      return new SessionApiError({
        code,
        retryable: true,
        status: 422,
        requestId,
        message: 'Mock API error: requested capability unavailable',
      });
    case 'INVALID_REQUEST':
      return new SessionApiError({
        code,
        retryable: false,
        status: 400,
        requestId,
        message: 'Mock API error: invalid request',
      });
    case 'INTERNAL_ERROR':
      return new SessionApiError({
        code,
        retryable: true,
        status: 500,
        requestId,
        message: 'Mock API error: internal error',
      });
  }
}

async function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (ms <= 0) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      globalThis.clearTimeout(timer);
      reject(createAbortError());
    };

    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class MockSessionApiClient implements SessionApiClient {
  latencyMs: number;
  failNextCreateWith?: ApiErrorCode;
  failNextRefreshWith?: ApiErrorCode;
  failNextExtendWith?: ApiErrorCode;
  requiresFullResyncNextRefresh = false;

  private readonly tokenTtlSec: number;
  private readonly capabilities: SessionCapabilities;
  private readonly timing: SessionTimingConfig;
  private sessionSeq = 0;
  private tokenSeq = 0;
  private requestSeq = 0;
  private readonly endedRecords: RecordedSessionEnd[] = [];

  constructor(options: MockSessionApiClientOptions = {}) {
    this.latencyMs = Math.max(0, options.latencyMs ?? 150);
    this.tokenTtlSec = options.tokenTtlSec ?? 900;
    this.failNextCreateWith = options.failNextCreateWith;
    this.failNextRefreshWith = options.failNextRefreshWith;
    this.failNextExtendWith = options.failNextExtendWith;
    this.capabilities = {
      ...DEFAULT_MOCK_CAPABILITIES,
      ...options.capabilities,
    };
    this.timing = {
      ...DEFAULT_MOCK_TIMING,
      ...options.timing,
    };
  }

  setLatencyMs(ms: number): void {
    this.latencyMs = Math.max(0, ms);
  }

  getEndedSessions(): readonly RecordedSessionEnd[] {
    return this.endedRecords;
  }

  async createSession(
    request: CreateSessionRequest,
    signal?: AbortSignal,
  ): Promise<CreateSessionResponse> {
    await waitWithAbort(this.latencyMs, signal);

    if (this.failNextCreateWith) {
      const code = this.failNextCreateWith;
      this.failNextCreateWith = undefined;
      throw mapApiError(code, this.nextRequestId());
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const sessionId = request.resumeSessionId ?? `mock-sess-${++this.sessionSeq}`;
    const tokenExpiresAt = new Date(nowMs + this.tokenTtlSec * 1000).toISOString();

    return {
      protocolVersion: PROTOCOL_VERSION,
      sessionId,
      createdAt: nowIso,
      locale: request.locale,
      transport: {
        provider: 'mock',
        wsUrl: 'wss://mock.bonko.local/rtc',
        roomName: `bonko-room-${sessionId}`,
        participantIdentity: 'founder-mock-01',
        token: this.nextToken(sessionId),
        tokenExpiresAt,
      },
      timing: this.timing,
      capabilities: this.capabilities,
      initialWorkflow: createSeededInitialWorkflowSnapshot(rules2026.effectiveYear, nowIso),
      latestSeq: 0,
    };
  }

  async refreshToken(
    sessionId: string,
    _request: RefreshTokenRequest,
    signal?: AbortSignal,
  ): Promise<RefreshTokenResponse> {
    await waitWithAbort(this.latencyMs, signal);

    if (this.failNextRefreshWith) {
      const code = this.failNextRefreshWith;
      this.failNextRefreshWith = undefined;
      throw mapApiError(code, this.nextRequestId());
    }

    const requiresFullResync = this.requiresFullResyncNextRefresh;
    this.requiresFullResyncNextRefresh = false;

    const tokenExpiresAt = new Date(Date.now() + this.tokenTtlSec * 1000).toISOString();

    return {
      protocolVersion: PROTOCOL_VERSION,
      sessionId,
      token: this.nextToken(sessionId),
      tokenExpiresAt,
      wsUrl: 'wss://mock.bonko.local/rtc',
      requiresFullResync,
    };
  }

  async extendSession(
    sessionId: string,
    request: ExtendSessionRequest,
    signal?: AbortSignal,
  ): Promise<ExtendSessionResponse> {
    await waitWithAbort(this.latencyMs, signal);

    if (this.failNextExtendWith) {
      const code = this.failNextExtendWith;
      this.failNextExtendWith = undefined;
      throw mapApiError(code, this.nextRequestId());
    }

    const newIdleTimeoutAt = new Date(
      Date.now() + Math.max(1, request.extendBySec) * 1000,
    ).toISOString();

    return {
      sessionId,
      newIdleTimeoutAt,
    };
  }

  async endSession(
    sessionId: string,
    reason: 'user_ended' | 'idle_timeout' | 'fatal_error' = 'user_ended',
  ): Promise<void> {
    await waitWithAbort(this.latencyMs);
    this.endedRecords.push({
      sessionId,
      reason,
      viaBeacon: false,
      timestampMs: Date.now(),
    });
  }

  endSessionBeacon(
    sessionId: string,
    reason: 'user_ended' | 'idle_timeout' | 'fatal_error' = 'user_ended',
  ): boolean {
    if (!sessionId) {
      return false;
    }
    this.endedRecords.push({
      sessionId,
      reason,
      viaBeacon: true,
      timestampMs: Date.now(),
    });
    return true;
  }

  private nextToken(sessionId: string): string {
    return `mock-jwt-${sessionId}-${++this.tokenSeq}`;
  }

  private nextRequestId(): string {
    return `mock-req-${++this.requestSeq}`;
  }
}
