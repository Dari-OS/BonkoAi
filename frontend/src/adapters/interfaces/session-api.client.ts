import type {
  ApiErrorCode,
  CreateSessionRequest,
  CreateSessionResponse,
  ExtendSessionRequest,
  ExtendSessionResponse,
  RefreshTokenRequest,
  RefreshTokenResponse,
} from '@/contracts';

export class SessionApiError extends Error {
  readonly code: ApiErrorCode;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly requestId?: string;
  readonly status?: number;

  constructor(params: {
    code: ApiErrorCode;
    retryable: boolean;
    message: string;
    retryAfterMs?: number;
    requestId?: string;
    status?: number;
  }) {
    super(params.message);
    this.name = 'SessionApiError';
    this.code = params.code;
    this.retryable = params.retryable;
    this.retryAfterMs = params.retryAfterMs;
    this.requestId = params.requestId;
    this.status = params.status;
  }
}

export interface SessionApiClient {
  createSession(
    request: CreateSessionRequest,
    signal?: AbortSignal,
  ): Promise<CreateSessionResponse>;
  refreshToken(
    sessionId: string,
    request: RefreshTokenRequest,
    signal?: AbortSignal,
  ): Promise<RefreshTokenResponse>;
  extendSession(
    sessionId: string,
    request: ExtendSessionRequest,
    signal?: AbortSignal,
  ): Promise<ExtendSessionResponse>;
  endSession(
    sessionId: string,
    reason?: 'user_ended' | 'idle_timeout' | 'fatal_error',
  ): Promise<void>;
  endSessionBeacon(
    sessionId: string,
    reason?: 'user_ended' | 'idle_timeout' | 'fatal_error',
  ): boolean;
}
