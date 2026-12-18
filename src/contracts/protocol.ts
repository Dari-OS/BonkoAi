export const PROTOCOL_VERSION = '1.0' as const;
export type ProtocolVersion = typeof PROTOCOL_VERSION;

export const SUPPORTED_LOCALES = ['de-AT', 'en'] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];

export const DATA_TOPICS = {
  CONTROL_C2S: 'bonko.control.v1',
  CONTROL_S2C: 'bonko.agent.v1',
  TRANSCRIPT: 'bonko.transcript.v1',
  WORKFLOW: 'bonko.workflow.v1',
  MEDIA_FALLBACK: 'bonko.frame.v1',
} as const;

export type DataTopic = (typeof DATA_TOPICS)[keyof typeof DATA_TOPICS];

export interface ServerWireEnvelope<TType extends string, TPayload> {
  readonly protocolVersion: ProtocolVersion;
  readonly sessionId: string;
  readonly eventId: string;
  readonly seq: number;
  readonly sentAtMs: number;
  readonly type: TType;
  readonly payload: TPayload;
}

export interface ClientWireEnvelope<TType extends string, TPayload> {
  readonly protocolVersion: ProtocolVersion;
  readonly sessionId: string;
  readonly commandId: string;
  readonly clientSeq: number;
  readonly sentAtMs: number;
  readonly type: TType;
  readonly payload: TPayload;
}
