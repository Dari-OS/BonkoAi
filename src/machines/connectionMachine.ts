import { assign, enqueueActions, raise, setup, type ActorRefFrom } from 'xstate';
import type { turnTakingMachine } from './turnTakingMachine';
import {
  PROTOCOL_VERSION,
  type AppLocale,
  type CreateSessionResponse,
  type MediaModality,
  type SessionCapabilities,
  type SessionTimingConfig,
  type SessionTransportConfig,
} from '@/contracts';
import type {
  ConnectionErrorCode,
  ConnectTransportParams,
  RealtimeSessionAdapter,
  SessionApiClient,
} from '@/adapters/interfaces';
import {
  connectTransportActor,
  extendSessionActor,
  fetchSessionTokenActor,
  MachineActorError,
  normalizeConnectionError,
  refreshTokenActor,
  requestPermissionsActor,
  unlockAudioActor,
  type PermissionGrantResult,
  type PermissionRequester,
} from './actors/mediaActors';
import {
  transportBridgeActor,
  type TransportBridgeSinks,
} from './actors/transportBridgeActor';

export type ConnectionErrorCategory =
  | 'permission'
  | 'device'
  | 'auth'
  | 'network'
  | 'session'
  | 'media';

export interface CategorizedConnectionError {
  readonly code: ConnectionErrorCode;
  readonly category: ConnectionErrorCategory;
  readonly recoverable: boolean;
  readonly retryable: boolean;
  readonly message: string;
  readonly apiErrorCode?: string;
  readonly cause?: unknown;
}

export interface ConnectionMachineSinks extends TransportBridgeSinks {
  readonly onSessionCreated?: (session: CreateSessionResponse) => void;
  readonly onRequestFullResync?: (sessionId: string) => void;
}

export interface ConnectionMachineInput {
  readonly apiClient?: SessionApiClient;
  readonly adapter?: RealtimeSessionAdapter;
  readonly sinks?: ConnectionMachineSinks;
  readonly locale?: AppLocale;
  readonly clientVersion?: string;
  readonly rulesVersion?: string;
  readonly requestMediaPermissions?: PermissionRequester;
  readonly resumeAudioContext?: () => Promise<void> | void;
  readonly maxReconnectAttempts?: number;
  readonly defaultExtendBySec?: number;
  readonly tokenRefreshLeadMs?: number;
  readonly enableTokenAutoRefresh?: boolean;
  readonly jitterFn?: (attempt: number) => number;
  readonly now?: () => number;
  readonly micDeviceId?: string;
  readonly cameraDeviceId?: string;
}

export interface ConnectionMachineContext {
  readonly apiClient?: SessionApiClient;
  readonly adapter?: RealtimeSessionAdapter;
  readonly sinks?: ConnectionMachineSinks;
  readonly locale: AppLocale;
  readonly clientVersion: string;
  readonly rulesVersion?: string;
  readonly requestMediaPermissions?: PermissionRequester;
  readonly resumeAudioContext?: () => Promise<void> | void;
  readonly requestedModalities: readonly MediaModality[];
  readonly resumeSessionId?: string;
  readonly textOnlyMode: boolean;
  readonly permissions: PermissionGrantResult | null;
  readonly micDeviceId?: string;
  readonly cameraDeviceId?: string;

  readonly sessionId: string | null;
  readonly transport: SessionTransportConfig | null;
  readonly timing: SessionTimingConfig | null;
  readonly capabilities: SessionCapabilities | null;
  readonly lastReceivedSeq: number;
  readonly requiresFullResync: boolean;

  readonly canPlaybackAudio: boolean;
  readonly idleSecondsRemaining: number | null;
  readonly idleExpiresAt: string | null;
  readonly idleExtendError: string | null;
  readonly tokenRefreshError: CategorizedConnectionError | null;

  readonly reconnectAttempt: number;
  readonly maxReconnectAttempts: number;
  readonly defaultExtendBySec: number;
  readonly tokenRefreshLeadMs: number;
  readonly enableTokenAutoRefresh: boolean;
  readonly forceTokenRefresh: boolean;
  readonly sdkReconnecting: boolean;
  readonly jitterFn: (attempt: number) => number;
  readonly now: () => number;

  readonly lastError: CategorizedConnectionError | null;
  readonly lastMediaWarning: CategorizedConnectionError | null;
  readonly disconnectReason: string | null;
  readonly connectedAtMs: number | null;
  readonly lastActivityAtMs: number | null;
  readonly clientSeqCounter: number;
}

export type ConnectionMachineEvent =
  | {
      readonly type: 'START_SESSION';
      readonly requestedModalities?: readonly MediaModality[];
      readonly locale?: AppLocale;
      readonly resumeSessionId?: string;
      readonly micDeviceId?: string;
      readonly cameraDeviceId?: string;
    }
  | { readonly type: 'CONTINUE_TEXT_ONLY' }
  | { readonly type: 'END_SESSION'; readonly reason?: 'user_ended' | 'idle_timeout' | 'fatal_error' }
  | { readonly type: 'RESET' }
  | { readonly type: 'RETRY' }
  | { readonly type: 'RETRY_NOW' }
  | { readonly type: 'AUDIO_BLOCKED' }
  | { readonly type: 'UNLOCK_AUDIO' }
  | { readonly type: 'AUDIO_PLAYBACK_CHANGED'; readonly canPlaybackAudio: boolean }
  | {
      readonly type: 'IDLE_WARNING_RECEIVED';
      readonly secondsRemaining: number;
      readonly expiresAt: string;
    }
  | { readonly type: 'COUNTDOWN_ZERO' }
  | { readonly type: 'EXTEND_SESSION'; readonly extendBySec?: number }
  | { readonly type: 'LOCAL_USER_ACTIVITY' }
  | { readonly type: 'TOKEN_EXPIRING_SOON' }
  | { readonly type: 'RETRY_TOKEN_REFRESH' }
  | { readonly type: 'WIRE_SEQ_OBSERVED'; readonly seq: number }
  | { readonly type: 'ADAPTER_CONNECTED'; readonly roomName: string }
  | { readonly type: 'ADAPTER_RECONNECTING'; readonly attempt: number }
  | { readonly type: 'ADAPTER_RECONNECTED'; readonly roomName: string }
  | { readonly type: 'TRANSPORT_DROPPED'; readonly reason: string; readonly willReconnect?: boolean }
  | {
      readonly type: 'TRANSPORT_ERROR';
      readonly code: ConnectionErrorCode;
      readonly retryable: boolean;
      readonly cause?: unknown;
    }
  | {
      readonly type: 'SERVER_SESSION_ENDED';
      readonly reason: 'idle_timeout' | 'max_duration' | 'server_shutdown' | 'user_ended';
    }
  | { readonly type: 'SESSION_TIMED_OUT'; readonly reason?: string }
  | { readonly type: 'MAX_RETRIES_EXCEEDED' };

export const DEFAULT_MAX_RECONNECT_ATTEMPTS = 5;
export const MAX_RECONNECT_BACKOFF_MS = 15_000;
export const BASE_RECONNECT_BACKOFF_MS = 1_000;
export const DEFAULT_EXTEND_BY_SEC = 300;
export const DEFAULT_TOKEN_REFRESH_LEAD_MS = 60_000;

export function computeReconnectDelayMs(attempt: number, jitterMs = 0): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const safeJitter = Number.isFinite(jitterMs) && jitterMs > 0 ? jitterMs : 0;
  return Math.min(BASE_RECONNECT_BACKOFF_MS * Math.pow(2, safeAttempt) + safeJitter, MAX_RECONNECT_BACKOFF_MS);
}

export function isTokenExpired(tokenExpiresAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (!tokenExpiresAt) {
    return true;
  }
  const expiresAtMs = Date.parse(tokenExpiresAt);
  if (Number.isNaN(expiresAtMs)) {
    return true;
  }
  return expiresAtMs <= nowMs;
}

export function isPermissionOrDeviceError(code: ConnectionErrorCode | undefined): boolean {
  return (
    code === 'PERMISSION_DENIED' ||
    code === 'PERMISSION_DISMISSED' ||
    code === 'PERMISSION_BLOCKED_BY_SYSTEM' ||
    code === 'DEVICE_NOT_FOUND' ||
    code === 'DEVICE_IN_USE'
  );
}

export function isRecoverableConnectionError(
  code: ConnectionErrorCode,
  retryableHint?: boolean,
): boolean {
  switch (code) {
    case 'SESSION_EXPIRED':
    case 'SERVER_SHUTDOWN':
    case 'PERMISSION_BLOCKED_BY_SYSTEM':
    case 'SCREEN_SHARE_NOT_SUPPORTED':
      return false;
    case 'PERMISSION_DENIED':
    case 'PERMISSION_DISMISSED':
    case 'DEVICE_NOT_FOUND':
    case 'DEVICE_IN_USE':
    case 'AUDIO_PLAYBACK_BLOCKED':
    case 'SCREEN_SHARE_CANCELLED':
      return true;
    case 'TOKEN_EXPIRED':
    case 'TOKEN_FETCH_FAILED':
    case 'NETWORK_OFFLINE':
    case 'WEBSOCKET_CLOSED':
    case 'ICE_CONNECTION_FAILED':
    case 'ROOM_CONNECTION_TIMEOUT':
    case 'UNKNOWN_TRANSPORT_ERROR':
      return retryableHint ?? true;
  }
}

export function categorizeConnectionError(
  error: unknown,
  fallbackCode: ConnectionErrorCode = 'UNKNOWN_TRANSPORT_ERROR',
): CategorizedConnectionError {
  const normalized: MachineActorError = normalizeConnectionError(error, fallbackCode);
  const { code, retryable, apiErrorCode, message, cause } = normalized;

  let category: ConnectionErrorCategory = 'network';
  if (
    code === 'PERMISSION_DENIED' ||
    code === 'PERMISSION_DISMISSED' ||
    code === 'PERMISSION_BLOCKED_BY_SYSTEM'
  ) {
    category = 'permission';
  } else if (code === 'DEVICE_NOT_FOUND' || code === 'DEVICE_IN_USE') {
    category = 'device';
  } else if (code === 'TOKEN_EXPIRED' || code === 'TOKEN_FETCH_FAILED') {
    category = 'auth';
  } else if (code === 'SESSION_EXPIRED' || code === 'SERVER_SHUTDOWN') {
    category = 'session';
  } else if (
    code === 'AUDIO_PLAYBACK_BLOCKED' ||
    code === 'SCREEN_SHARE_NOT_SUPPORTED' ||
    code === 'SCREEN_SHARE_CANCELLED'
  ) {
    category = 'media';
  }

  const recoverable = isRecoverableConnectionError(code, retryable);

  return {
    code,
    category,
    recoverable,
    retryable: recoverable && retryable,
    message,
    apiErrorCode,
    cause,
  };
}

function modalitiesRequirePermissions(modalities: readonly MediaModality[]): boolean {
  return modalities.includes('voice') || modalities.includes('camera');
}

function createCommandId(seq: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `conn-cmd-${Date.now()}-${seq}`;
}

function buildConnectParams(context: ConnectionMachineContext): ConnectTransportParams {
  if (!context.sessionId || !context.transport) {
    throw new MachineActorError({
      code: 'TOKEN_FETCH_FAILED',
      retryable: false,
      message: 'Session transport configuration missing before connect',
    });
  }

  return {
    sessionId: context.sessionId,
    wsUrl: context.transport.wsUrl,
    token: context.transport.token,
    roomName: context.transport.roomName,
    participantIdentity: context.transport.participantIdentity,
    iceServers: context.transport.iceServers,
    enableMic:
      !context.textOnlyMode &&
      context.requestedModalities.includes('voice') &&
      (context.permissions?.audioGranted ?? true),
    micDeviceId: context.permissions?.micDeviceId ?? context.micDeviceId,
    cameraDeviceId: context.permissions?.cameraDeviceId ?? context.cameraDeviceId,
  };
}

function deriveConnectionLostReason(
  event: ConnectionMachineEvent,
  fallbackReason: string | null,
): string {
  switch (event.type) {
    case 'TRANSPORT_DROPPED':
      return event.reason || 'transport_dropped';
    case 'TRANSPORT_ERROR':
      return event.code;
    case 'END_SESSION':
      return event.reason ?? 'user_ended';
    case 'SERVER_SESSION_ENDED':
      return event.reason;
    case 'SESSION_TIMED_OUT':
      return event.reason ?? 'idle_timeout';
    case 'RESET':
      return 'reset';
    default:
      return fallbackReason ?? 'connection_lost';
  }
}

function isMediaOnlyNonFatalError(code: ConnectionErrorCode): boolean {
  return code === 'SCREEN_SHARE_NOT_SUPPORTED' || code === 'SCREEN_SHARE_CANCELLED';
}

export const connectionMachine = setup({
  types: {
    context: {} as ConnectionMachineContext,
    events: {} as ConnectionMachineEvent,
    input: {} as ConnectionMachineInput | undefined,
  },
  actors: {
    requestPermissions: requestPermissionsActor,
    fetchSessionToken: fetchSessionTokenActor,
    connectTransport: connectTransportActor,
    unlockAudio: unlockAudioActor,
    extendSession: extendSessionActor,
    refreshToken: refreshTokenActor,
    transportBridge: transportBridgeActor,
  },
  guards: {
    needsMediaPermissions: ({ context, event }) => {
      const modalities =
        event.type === 'START_SESSION' && event.requestedModalities
          ? event.requestedModalities
          : context.requestedModalities;
      return modalitiesRequirePermissions(modalities);
    },
    canRetryConnect: ({ context, event }) => {
      const err = 'error' in event ? categorizeConnectionError(event.error) : null;
      return Boolean(err?.retryable) && context.reconnectAttempt < context.maxReconnectAttempts;
    },
    canRetryFetchOnReconnect: ({ context, event }) => {
      if (context.reconnectAttempt <= 0) {
        return false;
      }
      const err = 'error' in event ? categorizeConnectionError(event.error, 'TOKEN_FETCH_FAILED') : null;
      return Boolean(err?.retryable) && context.reconnectAttempt < context.maxReconnectAttempts;
    },
    isMaxRetriesExceeded: ({ context }) =>
      context.reconnectAttempt >= context.maxReconnectAttempts,
    needsTokenRefreshBeforeReconnect: ({ context }) =>
      context.forceTokenRefresh ||
      !context.sessionId ||
      isTokenExpired(context.transport?.tokenExpiresAt, context.now()),
    isAudioPlaybackBlocked: ({ context }) => !context.canPlaybackAudio,
    isAudioBlockedEvent: ({ event }) =>
      event.type === 'AUDIO_PLAYBACK_CHANGED' && !event.canPlaybackAudio,
    isAudioUnlockedEvent: ({ event }) =>
      event.type === 'AUDIO_PLAYBACK_CHANGED' && event.canPlaybackAudio,
    isIdleCountdownZero: ({ context }) => (context.idleSecondsRemaining ?? 0) <= 0,
    willIdleCountdownReachZero: ({ context }) => (context.idleSecondsRemaining ?? 0) <= 1,
    isMediaOnlyTransportError: ({ event }) =>
      event.type === 'TRANSPORT_ERROR' && isMediaOnlyNonFatalError(event.code),
    isAudioBlockedTransportError: ({ event }) =>
      event.type === 'TRANSPORT_ERROR' && event.code === 'AUDIO_PLAYBACK_BLOCKED',
    isTransportErrorFatalOrMaxed: ({ context, event }) => {
      if (event.type !== 'TRANSPORT_ERROR') {
        return false;
      }
      if (
        event.code === 'SESSION_EXPIRED' ||
        event.code === 'SERVER_SHUTDOWN' ||
        isPermissionOrDeviceError(event.code)
      ) {
        return true;
      }
      if (event.code === 'TOKEN_EXPIRED') {
        return context.reconnectAttempt >= context.maxReconnectAttempts;
      }
      return !event.retryable || context.reconnectAttempt >= context.maxReconnectAttempts;
    },
    shouldAutoRefreshToken: ({ context }) => {
      if (!context.enableTokenAutoRefresh || !context.transport?.tokenExpiresAt) {
        return false;
      }
      const expiresAtMs = Date.parse(context.transport.tokenExpiresAt);
      if (Number.isNaN(expiresAtMs)) {
        return false;
      }
      return context.connectedAtMs !== null ? expiresAtMs > context.connectedAtMs : true;
    },
    isServerUserEnded: ({ event }) =>
      event.type === 'SERVER_SESSION_ENDED' && event.reason === 'user_ended',
    isPermissionDeviceError: ({ context }) =>
      isPermissionOrDeviceError(context.lastError?.code) &&
      Boolean(context.lastError?.recoverable),
    isRecoverableError: ({ context }) =>
      Boolean(context.lastError?.recoverable) &&
      !isPermissionOrDeviceError(context.lastError?.code),
    canContinueTextOnlyFromError: ({ context }) =>
      context.lastError?.code !== 'SERVER_SHUTDOWN',
  },
  delays: {
    reconnectBackoff: ({ context }) =>
      computeReconnectDelayMs(context.reconnectAttempt, context.jitterFn(context.reconnectAttempt)),
    idleTick: 1000,
    tokenAutoRefresh: ({ context }) => {
      const safeMaxDelayMs = 2_000_000_000;
      if (!context.enableTokenAutoRefresh || !context.transport?.tokenExpiresAt) {
        return safeMaxDelayMs;
      }
      const expiresAtMs = Date.parse(context.transport.tokenExpiresAt);
      const nowMs = context.now();
      if (Number.isNaN(expiresAtMs) || expiresAtMs <= nowMs) {
        return safeMaxDelayMs;
      }
      return Math.min(Math.max(250, expiresAtMs - nowMs - context.tokenRefreshLeadMs), safeMaxDelayMs);
    },
  },
  actions: {
    decrementIdleCountdown: assign({
      idleSecondsRemaining: ({ context }) =>
        Math.max(0, (context.idleSecondsRemaining ?? 1) - 1),
    }),
    terminateBackendAndTransport: ({ context, event }) => {
      const reason = deriveConnectionLostReason(event, context.disconnectReason);
      const apiReason: 'user_ended' | 'idle_timeout' | 'fatal_error' =
        reason === 'idle_timeout' || reason === 'max_duration'
          ? 'idle_timeout'
          : reason === 'user_ended' || reason === 'reset'
            ? 'user_ended'
            : 'fatal_error';

      void context.adapter?.disconnect(reason);
      if (context.sessionId) {
        void context.apiClient?.endSession(context.sessionId, apiReason);
      }
    },
    disconnectTransportOnly: ({ context, event }) => {
      const reason = deriveConnectionLostReason(event, context.disconnectReason);
      void context.adapter?.disconnect(reason);
    },
    resetSessionFields: assign({
      sessionId: null,
      transport: null,
      timing: null,
      capabilities: null,
      lastReceivedSeq: 0,
      requiresFullResync: false,
      permissions: null,
      canPlaybackAudio: true,
      idleSecondsRemaining: null,
      idleExpiresAt: null,
      idleExtendError: null,
      tokenRefreshError: null,
      reconnectAttempt: 0,
      forceTokenRefresh: false,
      sdkReconnecting: false,
      lastError: null,
      lastMediaWarning: null,
      disconnectReason: null,
      connectedAtMs: null,
      lastActivityAtMs: null,
    }),
  },
}).createMachine({
  id: 'connection',
  initial: 'disconnected',
  context: ({ input }) => ({
    apiClient: input?.apiClient,
    adapter: input?.adapter,
    sinks: input?.sinks,
    locale: input?.locale ?? 'de-AT',
    clientVersion: input?.clientVersion ?? '0.1.0',
    rulesVersion: input?.rulesVersion ?? 'AT-EU-2026',
    requestMediaPermissions: input?.requestMediaPermissions,
    resumeAudioContext: input?.resumeAudioContext,
    requestedModalities: ['text', 'voice'],
    resumeSessionId: undefined,
    textOnlyMode: false,
    permissions: null,
    micDeviceId: input?.micDeviceId,
    cameraDeviceId: input?.cameraDeviceId,
    sessionId: null,
    transport: null,
    timing: null,
    capabilities: null,
    lastReceivedSeq: 0,
    requiresFullResync: false,
    canPlaybackAudio: true,
    idleSecondsRemaining: null,
    idleExpiresAt: null,
    idleExtendError: null,
    tokenRefreshError: null,
    reconnectAttempt: 0,
    maxReconnectAttempts: input?.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS,
    defaultExtendBySec: input?.defaultExtendBySec ?? DEFAULT_EXTEND_BY_SEC,
    tokenRefreshLeadMs: input?.tokenRefreshLeadMs ?? DEFAULT_TOKEN_REFRESH_LEAD_MS,
    enableTokenAutoRefresh: input?.enableTokenAutoRefresh ?? true,
    forceTokenRefresh: false,
    sdkReconnecting: false,
    jitterFn: input?.jitterFn ?? (() => Math.floor(Math.random() * 500)),
    now: input?.now ?? (() => Date.now()),
    lastError: null,
    lastMediaWarning: null,
    disconnectReason: null,
    connectedAtMs: null,
    lastActivityAtMs: null,
    clientSeqCounter: 0,
  }),
  states: {
    disconnected: {
      on: {
        START_SESSION: [
          {
            guard: 'needsMediaPermissions',
            target: 'requestingPermissions',
            actions: assign(({ context, event }) => ({
              requestedModalities: event.requestedModalities ?? context.requestedModalities,
              locale: event.locale ?? context.locale,
              resumeSessionId: event.resumeSessionId ?? context.resumeSessionId,
              micDeviceId: event.micDeviceId ?? context.micDeviceId,
              cameraDeviceId: event.cameraDeviceId ?? context.cameraDeviceId,
              textOnlyMode: false,
              lastError: null,
              reconnectAttempt: 0,
              forceTokenRefresh: false,
              sessionId: null,
              transport: null,
            })),
          },
          {
            target: 'fetchingToken',
            actions: assign(({ context, event }) => ({
              requestedModalities: event.requestedModalities ?? ['text'],
              locale: event.locale ?? context.locale,
              resumeSessionId: event.resumeSessionId ?? context.resumeSessionId,
              micDeviceId: event.micDeviceId ?? context.micDeviceId,
              cameraDeviceId: event.cameraDeviceId ?? context.cameraDeviceId,
              textOnlyMode: true,
              permissions: { audioGranted: false, videoGranted: false },
              lastError: null,
              reconnectAttempt: 0,
              forceTokenRefresh: false,
              sessionId: null,
              transport: null,
            })),
          },
        ],
        RESET: {
          actions: 'resetSessionFields',
        },
      },
    },

    requestingPermissions: {
      invoke: {
        id: 'requestPermissions',
        src: 'requestPermissions',
        input: ({ context }) => ({
          requestedModalities: context.requestedModalities,
          requestMediaPermissions: context.requestMediaPermissions,
          micDeviceId: context.micDeviceId,
          cameraDeviceId: context.cameraDeviceId,
        }),
        onDone: {
          target: 'fetchingToken',
          actions: assign({
            permissions: ({ event }) => event.output,
            lastError: null,
          }),
        },
        onError: {
          target: 'error',
          actions: assign({
            lastError: ({ event }) => categorizeConnectionError(event.error, 'PERMISSION_DENIED'),
          }),
        },
      },
      on: {
        CONTINUE_TEXT_ONLY: {
          target: 'fetchingToken',
          actions: assign({
            requestedModalities: ['text'],
            textOnlyMode: true,
            permissions: { audioGranted: false, videoGranted: false },
            lastError: null,
          }),
        },
        END_SESSION: {
          target: 'disconnected',
          actions: 'resetSessionFields',
        },
        RESET: {
          target: 'disconnected',
          actions: 'resetSessionFields',
        },
      },
    },

    fetchingToken: {
      invoke: {
        id: 'fetchSessionToken',
        src: 'fetchSessionToken',
        input: ({ context }) =>
          context.sessionId
            ? {
                mode: 'refresh' as const,
                apiClient: context.apiClient,
                sessionId: context.sessionId,
                reason: 'reconnect' as const,
                resumeFromSeq: context.lastReceivedSeq,
              }
            : {
                mode: 'create' as const,
                apiClient: context.apiClient,
                request: {
                  locale: context.locale,
                  clientVersion: context.clientVersion,
                  requestedModalities: context.requestedModalities,
                  resumeSessionId: context.resumeSessionId,
                  rulesVersion: context.rulesVersion,
                },
              },
        onDone: {
          target: 'connecting',
          actions: enqueueActions(({ event, enqueue, context }) => {
            const output = event.output;
            if (output.kind === 'created') {
              const session = output.session;
              enqueue.assign({
                sessionId: session.sessionId,
                transport: session.transport,
                timing: session.timing,
                capabilities: session.capabilities,
                lastReceivedSeq: session.latestSeq,
                requiresFullResync: false,
                forceTokenRefresh: false,
                lastError: null,
              });
              context.sinks?.onSessionCreated?.(session);
            } else {
              const refresh = output.refresh;
              enqueue.assign({
                transport: context.transport
                  ? {
                      ...context.transport,
                      token: refresh.token,
                      tokenExpiresAt: refresh.tokenExpiresAt,
                      wsUrl: refresh.wsUrl,
                    }
                  : null,
                requiresFullResync: refresh.requiresFullResync,
                forceTokenRefresh: false,
                lastError: null,
              });
            }
          }),
        },
        onError: [
          {
            guard: 'canRetryFetchOnReconnect',
            target: 'reconnecting',
            actions: assign({
              lastError: ({ event }) =>
                categorizeConnectionError(event.error, 'TOKEN_FETCH_FAILED'),
            }),
          },
          {
            target: 'error',
            actions: assign({
              lastError: ({ event }) =>
                categorizeConnectionError(event.error, 'TOKEN_FETCH_FAILED'),
            }),
          },
        ],
      },
      on: {
        END_SESSION: {
          target: 'disconnected',
          actions: ['terminateBackendAndTransport', 'resetSessionFields'],
        },
        RESET: {
          target: 'disconnected',
          actions: ['terminateBackendAndTransport', 'resetSessionFields'],
        },
      },
    },

    connecting: {
      invoke: {
        id: 'connectTransport',
        src: 'connectTransport',
        input: ({ context }) => ({
          adapter: context.adapter,
          params: buildConnectParams(context),
        }),
        onDone: {
          target: 'connected',
          actions: assign({
            canPlaybackAudio: ({ event }) => event.output.canPlaybackAudio,
            reconnectAttempt: 0,
            sdkReconnecting: false,
            lastError: null,
          }),
        },
        onError: [
          {
            guard: 'canRetryConnect',
            target: 'reconnecting',
            actions: assign({
              lastError: ({ event }) =>
                categorizeConnectionError(event.error, 'UNKNOWN_TRANSPORT_ERROR'),
              forceTokenRefresh: ({ event }) =>
                categorizeConnectionError(event.error).code === 'TOKEN_EXPIRED',
            }),
          },
          {
            target: 'error',
            actions: assign({
              lastError: ({ event }) =>
                categorizeConnectionError(event.error, 'UNKNOWN_TRANSPORT_ERROR'),
            }),
          },
        ],
      },
      on: {
        END_SESSION: {
          target: 'disconnected',
          actions: ['terminateBackendAndTransport', 'resetSessionFields'],
        },
        RESET: {
          target: 'disconnected',
          actions: ['terminateBackendAndTransport', 'resetSessionFields'],
        },
      },
    },

    connected: {
      type: 'parallel',
      entry: enqueueActions(({ context, enqueue, system }) => {
        enqueue.assign({
          reconnectAttempt: 0,
          sdkReconnecting: false,
          disconnectReason: null,
          lastError: null,
          connectedAtMs: context.now(),
          lastActivityAtMs: context.now(),
          requiresFullResync: false,
        });

        const turnTaking = system.get('turnTaking') as
          | ActorRefFrom<typeof turnTakingMachine>
          | undefined;
        if (turnTaking) {
          enqueue.sendTo(turnTaking, {
            type: 'CONNECTION_READY',
            sessionId: context.sessionId ?? undefined,
          });
        }

        if (context.requiresFullResync && context.sessionId) {
          context.sinks?.onRequestFullResync?.(context.sessionId);
          if (context.adapter) {
            const nextSeq = context.clientSeqCounter + 1;
            enqueue.assign({ clientSeqCounter: nextSeq });
            void context.adapter.publishControl({
              protocolVersion: PROTOCOL_VERSION,
              sessionId: context.sessionId,
              commandId: createCommandId(nextSeq),
              clientSeq: nextSeq,
              sentAtMs: context.now(),
              type: 'workflow.resync_request',
              payload: { lastKnownVersion: 0 },
            });
          }
        }
      }),
      exit: enqueueActions(({ context, event, enqueue, system }) => {
        const reason = deriveConnectionLostReason(event, context.disconnectReason);
        const turnTaking = system.get('turnTaking') as
          | ActorRefFrom<typeof turnTakingMachine>
          | undefined;
        if (turnTaking) {
          enqueue.sendTo(turnTaking, {
            type: 'CONNECTION_LOST',
            reason,
          });
        }
      }),
      invoke: {
        id: 'transportBridge',
        src: 'transportBridge',
        input: ({ context }) => ({
          adapter: context.adapter,
          sinks: context.sinks,
        }),
      },
      on: {
        WIRE_SEQ_OBSERVED: {
          actions: assign({
            lastReceivedSeq: ({ context, event }) =>
              Math.max(context.lastReceivedSeq, event.seq),
          }),
        },
        ADAPTER_RECONNECTING: {
          actions: assign({ sdkReconnecting: true }),
        },
        ADAPTER_RECONNECTED: {
          actions: assign({
            sdkReconnecting: false,
            reconnectAttempt: 0,
          }),
        },
        TRANSPORT_DROPPED: [
          {
            guard: 'isMaxRetriesExceeded',
            target: 'error',
            actions: assign({
              disconnectReason: ({ event }) => event.reason,
              lastError: ({ event }) =>
                categorizeConnectionError(
                  { code: 'WEBSOCKET_CLOSED', retryable: false, message: event.reason },
                  'WEBSOCKET_CLOSED',
                ),
            }),
          },
          {
            target: 'reconnecting',
            actions: assign({
              disconnectReason: ({ event }) => event.reason,
              lastError: ({ event }) =>
                categorizeConnectionError(
                  { code: 'WEBSOCKET_CLOSED', retryable: true, message: event.reason },
                  'WEBSOCKET_CLOSED',
                ),
            }),
          },
        ],
        TRANSPORT_ERROR: [
          {
            guard: 'isAudioBlockedTransportError',
            actions: [
              assign({ canPlaybackAudio: false }),
              raise({ type: 'AUDIO_BLOCKED' }),
            ],
          },
          {
            guard: 'isMediaOnlyTransportError',
            actions: assign({
              lastMediaWarning: ({ event }) =>
                categorizeConnectionError({
                  code: event.code,
                  retryable: event.retryable,
                  cause: event.cause,
                  message: event.code,
                }),
            }),
          },
          {
            guard: 'isTransportErrorFatalOrMaxed',
            target: 'error',
            actions: [
              'disconnectTransportOnly',
              assign({
                disconnectReason: ({ event }) => event.code,
                lastError: ({ event }) =>
                  categorizeConnectionError({
                    code: event.code,
                    retryable: event.retryable,
                    cause: event.cause,
                    message: event.code,
                  }),
              }),
            ],
          },
          {
            target: 'reconnecting',
            actions: [
              'disconnectTransportOnly',
              assign({
                disconnectReason: ({ event }) => event.code,
                forceTokenRefresh: ({ event }) => event.code === 'TOKEN_EXPIRED',
                lastError: ({ event }) =>
                  categorizeConnectionError({
                    code: event.code,
                    retryable: event.retryable,
                    cause: event.cause,
                    message: event.code,
                  }),
              }),
            ],
          },
        ],
        SERVER_SESSION_ENDED: [
          {
            guard: 'isServerUserEnded',
            target: 'disconnected',
            actions: ['disconnectTransportOnly', 'resetSessionFields'],
          },
          {
            target: 'error',
            actions: [
              'disconnectTransportOnly',
              assign({
                disconnectReason: ({ event }) => event.reason,
                lastError: ({ event }) =>
                  categorizeConnectionError({
                    code:
                      event.reason === 'server_shutdown'
                        ? 'SERVER_SHUTDOWN'
                        : 'SESSION_EXPIRED',
                    retryable: false,
                    message: `Session ended by server: ${event.reason}`,
                  }),
              }),
            ],
          },
        ],
        SESSION_TIMED_OUT: {
          target: 'error',
          actions: [
            'terminateBackendAndTransport',
            assign({
              disconnectReason: ({ event }) => event.reason ?? 'idle_timeout',
              lastError: () =>
                categorizeConnectionError({
                  code: 'SESSION_EXPIRED',
                  retryable: false,
                  message: 'Session expired after idle countdown',
                }),
            }),
          ],
        },
        END_SESSION: {
          target: 'disconnected',
          actions: ['terminateBackendAndTransport', 'resetSessionFields'],
        },
        RESET: {
          target: 'disconnected',
          actions: ['terminateBackendAndTransport', 'resetSessionFields'],
        },
      },
      states: {
        audioPlayback: {
          initial: 'audioUnlocked',
          states: {
            audioUnlocked: {
              always: {
                guard: 'isAudioPlaybackBlocked',
                target: 'audioLocked',
              },
              on: {
                AUDIO_BLOCKED: {
                  target: 'audioLocked',
                  actions: assign({ canPlaybackAudio: false }),
                },
                AUDIO_PLAYBACK_CHANGED: [
                  {
                    guard: 'isAudioBlockedEvent',
                    target: 'audioLocked',
                    actions: assign({ canPlaybackAudio: false }),
                  },
                  {
                    actions: assign({ canPlaybackAudio: true }),
                  },
                ],
              },
            },
            audioLocked: {
              on: {
                UNLOCK_AUDIO: {
                  target: 'unlocking',
                },
                AUDIO_PLAYBACK_CHANGED: {
                  guard: 'isAudioUnlockedEvent',
                  target: 'audioUnlocked',
                  actions: assign({ canPlaybackAudio: true }),
                },
              },
            },
            unlocking: {
              invoke: {
                id: 'unlockAudio',
                src: 'unlockAudio',
                input: ({ context }) => ({
                  adapter: context.adapter,
                  resumeAudioContext: context.resumeAudioContext,
                }),
                onDone: [
                  {
                    guard: ({ event }) => event.output === true,
                    target: 'audioUnlocked',
                    actions: assign({ canPlaybackAudio: true }),
                  },
                  {
                    target: 'audioLocked',
                    actions: assign({ canPlaybackAudio: false }),
                  },
                ],
                onError: {
                  target: 'audioLocked',
                  actions: assign({ canPlaybackAudio: false }),
                },
              },
            },
          },
        },

        activity: {
          initial: 'active',
          states: {
            active: {
              on: {
                IDLE_WARNING_RECEIVED: {
                  target: 'idleWarning',
                  actions: assign({
                    idleSecondsRemaining: ({ event }) =>
                      Math.max(0, Math.ceil(event.secondsRemaining)),
                    idleExpiresAt: ({ event }) => event.expiresAt,
                    idleExtendError: null,
                  }),
                },
                LOCAL_USER_ACTIVITY: {
                  actions: assign({
                    lastActivityAtMs: ({ context }) => context.now(),
                  }),
                },
              },
            },
            idleWarning: {
              always: {
                guard: 'isIdleCountdownZero',
                target: 'sessionExpired',
              },
              after: {
                idleTick: [
                  {
                    guard: 'willIdleCountdownReachZero',
                    target: 'sessionExpired',
                    actions: 'decrementIdleCountdown',
                  },
                  {
                    target: 'idleWarning',
                    reenter: true,
                    actions: 'decrementIdleCountdown',
                  },
                ],
              },
              on: {
                IDLE_WARNING_RECEIVED: {
                  target: 'idleWarning',
                  reenter: true,
                  actions: assign({
                    idleSecondsRemaining: ({ event }) =>
                      Math.max(0, Math.ceil(event.secondsRemaining)),
                    idleExpiresAt: ({ event }) => event.expiresAt,
                  }),
                },
                EXTEND_SESSION: {
                  target: 'extending',
                  actions: assign({
                    idleExtendError: null,
                    clientSeqCounter: ({ context }) => context.clientSeqCounter + 1,
                  }),
                },
                COUNTDOWN_ZERO: {
                  target: 'sessionExpired',
                  actions: assign({ idleSecondsRemaining: 0 }),
                },
              },
            },
            extending: {
              invoke: {
                id: 'extendSession',
                src: 'extendSession',
                input: ({ context, event }) => ({
                  apiClient: context.apiClient,
                  adapter: context.adapter,
                  sessionId: context.sessionId ?? '',
                  extendBySec:
                    event.type === 'EXTEND_SESSION' && event.extendBySec
                      ? event.extendBySec
                      : context.defaultExtendBySec,
                  commandId: createCommandId(context.clientSeqCounter),
                  clientSeq: context.clientSeqCounter,
                }),
                onDone: {
                  target: 'active',
                  actions: assign({
                    idleSecondsRemaining: null,
                    idleExpiresAt: ({ event }) => event.output.newIdleTimeoutAt,
                    idleExtendError: null,
                    lastActivityAtMs: ({ context }) => context.now(),
                  }),
                },
                onError: {
                  target: 'idleWarning',
                  actions: assign({
                    idleExtendError: ({ event }) =>
                      categorizeConnectionError(event.error).message,
                  }),
                },
              },
            },
            sessionExpired: {
              entry: raise({ type: 'SESSION_TIMED_OUT', reason: 'idle_timeout' }),
            },
          },
        },

        tokenHealth: {
          initial: 'valid',
          states: {
            valid: {
              after: {
                tokenAutoRefresh: {
                  guard: 'shouldAutoRefreshToken',
                  target: 'refreshing',
                },
              },
              on: {
                TOKEN_EXPIRING_SOON: {
                  target: 'refreshing',
                },
              },
            },
            refreshing: {
              invoke: {
                id: 'refreshToken',
                src: 'refreshToken',
                input: ({ context }) => ({
                  apiClient: context.apiClient,
                  sessionId: context.sessionId ?? '',
                  resumeFromSeq: context.lastReceivedSeq,
                }),
                onDone: {
                  target: 'valid',
                  actions: assign(({ context, event }) => ({
                    tokenRefreshError: null,
                    requiresFullResync: event.output.requiresFullResync,
                    transport: context.transport
                      ? {
                          ...context.transport,
                          token: event.output.token,
                          tokenExpiresAt: event.output.tokenExpiresAt,
                          wsUrl: event.output.wsUrl,
                        }
                      : null,
                  })),
                },
                onError: {
                  target: 'tokenRefreshFailed',
                  actions: assign({
                    tokenRefreshError: ({ event }) =>
                      categorizeConnectionError(event.error, 'TOKEN_FETCH_FAILED'),
                  }),
                },
              },
            },
            tokenRefreshFailed: {
              on: {
                TOKEN_EXPIRING_SOON: {
                  target: 'refreshing',
                },
                RETRY_TOKEN_REFRESH: {
                  target: 'refreshing',
                },
              },
            },
          },
        },
      },
    },

    reconnecting: {
      always: {
        guard: 'isMaxRetriesExceeded',
        target: 'error',
        actions: assign({
          lastError: ({ context }) =>
            context.lastError ??
            categorizeConnectionError({
              code: 'ROOM_CONNECTION_TIMEOUT',
              retryable: true,
              message: 'Maximum reconnection attempts exceeded',
            }),
        }),
      },
      after: {
        reconnectBackoff: [
          {
            guard: 'needsTokenRefreshBeforeReconnect',
            target: 'fetchingToken',
            actions: assign({
              reconnectAttempt: ({ context }) => context.reconnectAttempt + 1,
            }),
          },
          {
            target: 'connecting',
            actions: assign({
              reconnectAttempt: ({ context }) => context.reconnectAttempt + 1,
            }),
          },
        ],
      },
      on: {
        RETRY_NOW: [
          {
            guard: 'needsTokenRefreshBeforeReconnect',
            target: 'fetchingToken',
            actions: assign({
              reconnectAttempt: ({ context }) => context.reconnectAttempt + 1,
            }),
          },
          {
            target: 'connecting',
            actions: assign({
              reconnectAttempt: ({ context }) => context.reconnectAttempt + 1,
            }),
          },
        ],
        MAX_RETRIES_EXCEEDED: {
          target: 'error',
        },
        END_SESSION: {
          target: 'disconnected',
          actions: ['terminateBackendAndTransport', 'resetSessionFields'],
        },
        RESET: {
          target: 'disconnected',
          actions: ['terminateBackendAndTransport', 'resetSessionFields'],
        },
      },
    },

    error: {
      on: {
        RETRY: [
          {
            guard: 'isPermissionDeviceError',
            target: 'requestingPermissions',
            actions: assign({
              reconnectAttempt: 0,
              lastError: null,
            }),
          },
          {
            guard: 'isRecoverableError',
            target: 'fetchingToken',
            actions: assign({
              reconnectAttempt: 0,
              lastError: null,
            }),
          },
        ],
        RETRY_NOW: [
          {
            guard: 'isPermissionDeviceError',
            target: 'requestingPermissions',
            actions: assign({
              reconnectAttempt: 0,
              lastError: null,
            }),
          },
          {
            guard: 'isRecoverableError',
            target: 'fetchingToken',
            actions: assign({
              reconnectAttempt: 0,
              lastError: null,
            }),
          },
        ],
        CONTINUE_TEXT_ONLY: {
          guard: 'canContinueTextOnlyFromError',
          target: 'fetchingToken',
          actions: assign(({ context }) => ({
            requestedModalities: ['text'],
            textOnlyMode: true,
            permissions: { audioGranted: false, videoGranted: false },
            reconnectAttempt: 0,
            sessionId:
              context.lastError?.code === 'SESSION_EXPIRED' ? null : context.sessionId,
            lastError: null,
          })),
        },
        RESET: {
          target: 'disconnected',
          actions: ['terminateBackendAndTransport', 'resetSessionFields'],
        },
        END_SESSION: {
          target: 'disconnected',
          actions: ['terminateBackendAndTransport', 'resetSessionFields'],
        },
      },
    },
  },
});
