import type { AppLocale, ProtocolVersion } from './protocol';
import type { WorkflowSnapshotPayload } from './workflow';

export type MediaModality = 'text' | 'voice' | 'camera' | 'screen';

/** POST /api/v1/sessions */
export interface CreateSessionRequest {
  readonly locale: AppLocale;
  readonly clientVersion: string;
  readonly requestedModalities: readonly MediaModality[];
  readonly resumeSessionId?: string;
  readonly rulesVersion?: string;
}

export interface IceServerConfig {
  readonly urls: string | readonly string[];
  readonly username?: string;
  readonly credential?: string;
}

export interface SessionTransportConfig {
  readonly provider: 'livekit' | 'pipecat' | 'mock';
  readonly wsUrl: string;
  readonly roomName: string;
  readonly participantIdentity: string;
  readonly token: string;
  readonly tokenExpiresAt: string;
  readonly iceServers?: readonly IceServerConfig[];
}

export interface SessionTimingConfig {
  readonly idleWarningAfterSec: number;
  readonly idleTimeoutAfterSec: number;
  readonly maxDurationSec: number;
  readonly heartbeatIntervalSec: number;
}

export interface SessionCapabilities {
  readonly voiceEnabled: boolean;
  readonly cameraEnabled: boolean;
  readonly screenShareEnabled: boolean;
  readonly serverVadEnabled: boolean;
  readonly bargeInEnabled: boolean;
  readonly videoIngestionMode: 'webrtc_track' | 'byte_stream_snapshots';
  readonly maxVideoFps: 1 | 2;
  readonly maxFrameDimensionPx: number;
}

export interface CreateSessionResponse {
  readonly protocolVersion: ProtocolVersion;
  readonly sessionId: string;
  readonly createdAt: string;
  readonly locale: AppLocale;
  readonly transport: SessionTransportConfig;
  readonly timing: SessionTimingConfig;
  readonly capabilities: SessionCapabilities;
  readonly initialWorkflow: WorkflowSnapshotPayload;
  readonly latestSeq: number;
}

/** POST /api/v1/sessions/:sessionId/token */
export interface RefreshTokenRequest {
  readonly reason: 'expiring_soon' | 'reconnect';
  readonly resumeFromSeq: number;
}

export interface RefreshTokenResponse {
  readonly protocolVersion: ProtocolVersion;
  readonly sessionId: string;
  readonly token: string;
  readonly tokenExpiresAt: string;
  readonly wsUrl: string;
  readonly requiresFullResync: boolean;
}

/** POST /api/v1/sessions/:sessionId/extend */
export interface ExtendSessionRequest {
  readonly extendBySec: number;
}

export interface ExtendSessionResponse {
  readonly sessionId: string;
  readonly newIdleTimeoutAt: string;
}

export type ApiErrorCode =
  | 'UNAUTHORIZED'
  | 'TOKEN_EXPIRED'
  | 'SESSION_NOT_FOUND'
  | 'SESSION_EXPIRED'
  | 'RATE_LIMITED'
  | 'CAPABILITY_UNAVAILABLE'
  | 'INVALID_REQUEST'
  | 'INTERNAL_ERROR';

export interface ApiErrorEnvelope {
  readonly error: {
    readonly code: ApiErrorCode;
    readonly retryable: boolean;
    readonly retryAfterMs?: number;
    readonly requestId: string;
    readonly diagnosticMessage: string;
  };
}
