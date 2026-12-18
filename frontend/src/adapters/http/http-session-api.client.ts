import type { z } from 'zod';
import { SessionApiError, type SessionApiClient } from '@/adapters/interfaces';
import {
  ApiErrorEnvelopeSchema,
  CreateSessionResponseSchema,
  ExtendSessionResponseSchema,
  RefreshTokenResponseSchema,
  type ApiErrorCode,
  type CreateSessionRequest,
  type CreateSessionResponse,
  type ExtendSessionRequest,
  type ExtendSessionResponse,
  type RefreshTokenRequest,
  type RefreshTokenResponse,
} from '@/contracts';

export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;

export interface HttpSessionApiClientOptions {
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly getAuthToken?: () => string | undefined | Promise<string | undefined>;
  readonly fetchImpl?: typeof fetch;
}

function normalizeApiBase(baseUrl = ''): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/api/v1')) {
    return trimmed;
  }
  return `${trimmed}/api/v1`;
}

function parseRetryAfterHeader(headers: Headers): number | undefined {
  const raw = headers.get('retry-after');
  if (!raw) {
    return undefined;
  }
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  return undefined;
}

function mapStatusToFallbackError(
  status: number,
  headers: Headers,
): { readonly code: ApiErrorCode; readonly retryable: boolean; readonly retryAfterMs?: number } {
  if (status === 401 || status === 403) {
    return { code: 'UNAUTHORIZED', retryable: false };
  }
  if (status === 404) {
    return { code: 'SESSION_NOT_FOUND', retryable: false };
  }
  if (status === 400 || status === 422) {
    return { code: 'INVALID_REQUEST', retryable: false };
  }
  if (status === 429) {
    return {
      code: 'RATE_LIMITED',
      retryable: true,
      retryAfterMs: parseRetryAfterHeader(headers),
    };
  }
  if (status >= 500) {
    return { code: 'INTERNAL_ERROR', retryable: true };
  }
  return { code: 'INTERNAL_ERROR', retryable: false };
}

async function readResponseJsonSafe(response: Response): Promise<unknown> {
  try {
    const text = await response.text();
    if (!text) {
      return undefined;
    }
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

async function buildErrorFromResponse(response: Response): Promise<SessionApiError> {
  const body = await readResponseJsonSafe(response);
  const parsedEnvelope = ApiErrorEnvelopeSchema.safeParse(body);

  if (parsedEnvelope.success) {
    const { error } = parsedEnvelope.data;
    return new SessionApiError({
      code: error.code,
      retryable: error.retryable,
      retryAfterMs: error.retryAfterMs,
      requestId: error.requestId,
      status: response.status,
      message: error.diagnosticMessage || `API error (${error.code})`,
    });
  }

  const fallback = mapStatusToFallbackError(response.status, response.headers);
  return new SessionApiError({
    code: fallback.code,
    retryable: fallback.retryable,
    retryAfterMs: fallback.retryAfterMs,
    status: response.status,
    message: `HTTP ${response.status} ${response.statusText || 'Request failed'}`.trim(),
  });
}

/**
 * REST SessionApiClient implementation with Zod runtime validation, AbortSignal chaining,
 * configurable request timeouts, and navigator.sendBeacon teardown support.
 */
export class HttpSessionApiClient implements SessionApiClient {
  private readonly apiBase: string;
  private readonly timeoutMs: number;
  private readonly baseHeaders: Readonly<Record<string, string>>;
  private readonly getAuthToken?: () => string | undefined | Promise<string | undefined>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpSessionApiClientOptions = {}) {
    this.apiBase = normalizeApiBase(options.baseUrl);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
    this.baseHeaders = options.headers ?? {};
    this.getAuthToken = options.getAuthToken;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  async createSession(
    request: CreateSessionRequest,
    signal?: AbortSignal,
  ): Promise<CreateSessionResponse> {
    return await this.postAndValidate(
      `${this.apiBase}/sessions`,
      request,
      CreateSessionResponseSchema,
      signal,
    );
  }

  async refreshToken(
    sessionId: string,
    request: RefreshTokenRequest,
    signal?: AbortSignal,
  ): Promise<RefreshTokenResponse> {
    return await this.postAndValidate(
      `${this.apiBase}/sessions/${encodeURIComponent(sessionId)}/token`,
      request,
      RefreshTokenResponseSchema,
      signal,
    );
  }

  async extendSession(
    sessionId: string,
    request: ExtendSessionRequest,
    signal?: AbortSignal,
  ): Promise<ExtendSessionResponse> {
    return await this.postAndValidate(
      `${this.apiBase}/sessions/${encodeURIComponent(sessionId)}/extend`,
      request,
      ExtendSessionResponseSchema,
      signal,
    );
  }

  async endSession(
    sessionId: string,
    reason: 'user_ended' | 'idle_timeout' | 'fatal_error' = 'user_ended',
  ): Promise<void> {
    const response = await this.executePost(
      `${this.apiBase}/sessions/${encodeURIComponent(sessionId)}/end`,
      { reason },
    );

    if (!response.ok) {
      throw await buildErrorFromResponse(response);
    }
  }

  endSessionBeacon(
    sessionId: string,
    reason: 'user_ended' | 'idle_timeout' | 'fatal_error' = 'user_ended',
  ): boolean {
    if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') {
      return false;
    }

    const url = `${this.apiBase}/sessions/${encodeURIComponent(sessionId)}/end`;
    const body = JSON.stringify({ reason });
    const payload =
      typeof Blob !== 'undefined' ? new Blob([body], { type: 'application/json' }) : body;

    try {
      return navigator.sendBeacon(url, payload);
    } catch {
      return false;
    }
  }

  private async postAndValidate<T>(
    url: string,
    body: unknown,
    schema: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const response = await this.executePost(url, body, signal);

    if (!response.ok) {
      throw await buildErrorFromResponse(response);
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch (error) {
      throw new SessionApiError({
        code: 'INTERNAL_ERROR',
        retryable: false,
        status: response.status,
        message: `Invalid JSON response from ${url}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }

    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new SessionApiError({
        code: 'INTERNAL_ERROR',
        retryable: false,
        status: response.status,
        message: `Response schema validation failed for ${url}: ${parsed.error.message}`,
      });
    }

    return parsed.data;
  }

  private async executePost(url: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    if (signal?.aborted) {
      throw signal.reason instanceof Error
        ? signal.reason
        : new DOMException('The operation was aborted.', 'AbortError');
    }

    const controller = new AbortController();
    let timedOut = false;

    const onCallerAbort = (): void => {
      controller.abort(signal?.reason);
    };
    signal?.addEventListener('abort', onCallerAbort, { once: true });

    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...this.baseHeaders,
      };

      const token = this.getAuthToken ? await this.getAuthToken() : undefined;
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      return await this.fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof SessionApiError) {
        throw error;
      }

      if (signal?.aborted) {
        throw signal.reason instanceof Error
          ? signal.reason
          : new DOMException('The operation was aborted.', 'AbortError');
      }

      if (timedOut) {
        throw new SessionApiError({
          code: 'INTERNAL_ERROR',
          retryable: true,
          message: `Request timed out after ${this.timeoutMs}ms`,
        });
      }

      throw new SessionApiError({
        code: 'INTERNAL_ERROR',
        retryable: true,
        message: error instanceof Error ? error.message : 'Network request failed',
      });
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onCallerAbort);
    }
  }
}
