import { fromCallback } from 'xstate';
import {
  DATA_TOPICS,
  ServerControlEventSchema,
  TranscriptWireEventSchema,
  WorkflowWireEventSchema,
  type ClientControlEvent,
  type ServerControlEvent,
  type TranscriptWireEvent,
  type WorkflowWireEvent,
} from '@/contracts';
import type {
  ConnectionErrorCode,
  RealtimeSessionAdapter,
  TransportEvents,
} from '@/adapters/interfaces';

export interface MediaStateSyncPayload {
  readonly kind: 'local_audio' | 'remote_audio' | 'local_video';
  readonly stream: MediaStream | null;
  readonly muted?: boolean;
  readonly source?: 'off' | 'camera' | 'screen';
  readonly endedByBrowser?: boolean;
}

export interface VideoAttentionPayload {
  readonly observing: boolean;
  readonly source: 'camera' | 'screen' | 'none';
  readonly lastProcessedFrameSeq?: number;
}

export interface TransportBridgeSinks {
  readonly onTranscriptEvent?: (event: TranscriptWireEvent) => void;
  readonly onWorkflowEvent?: (event: WorkflowWireEvent) => void;
  readonly onControlEvent?: (event: ServerControlEvent) => void;
  readonly onVideoAttention?: (payload: VideoAttentionPayload) => void;
  readonly onAudioPlaybackChanged?: (payload: TransportEvents['audioPlaybackChanged']) => void;
  readonly onLocalAudioTrackChanged?: (payload: TransportEvents['localAudioTrackChanged']) => void;
  readonly onRemoteAudioTrackChanged?: (
    payload: TransportEvents['remoteAudioTrackChanged'],
  ) => void;
  readonly onLocalVideoTrackChanged?: (payload: TransportEvents['localVideoTrackChanged']) => void;
  readonly onMediaStateSync?: (payload: MediaStateSyncPayload) => void;
  readonly onConnectionError?: (payload: TransportEvents['connectionError']) => void;
  readonly onMalformedWirePayload?: (payload: TransportEvents['malformedWirePayload']) => void;
  readonly onTransportReconnecting?: (payload: TransportEvents['reconnecting']) => void;
  readonly onTransportReconnected?: (payload: TransportEvents['reconnected']) => void;
}

export interface TransportBridgeInput {
  readonly adapter?: RealtimeSessionAdapter;
  readonly sinks?: TransportBridgeSinks;
}

export type TransportBridgeCommand = {
  readonly type: 'PUBLISH_CONTROL';
  readonly event: ClientControlEvent;
};

export type TransportBridgeEmittedToParent =
  | { readonly type: 'ADAPTER_CONNECTED'; readonly roomName: string }
  | { readonly type: 'TRANSPORT_DROPPED'; readonly reason: string; readonly willReconnect: boolean }
  | { readonly type: 'ADAPTER_RECONNECTING'; readonly attempt: number }
  | { readonly type: 'ADAPTER_RECONNECTED'; readonly roomName: string }
  | {
      readonly type: 'TRANSPORT_ERROR';
      readonly code: ConnectionErrorCode;
      readonly retryable: boolean;
      readonly cause?: unknown;
    }
  | { readonly type: 'AUDIO_PLAYBACK_CHANGED'; readonly canPlaybackAudio: boolean }
  | { readonly type: 'WIRE_SEQ_OBSERVED'; readonly seq: number }
  | {
      readonly type: 'IDLE_WARNING_RECEIVED';
      readonly secondsRemaining: number;
      readonly expiresAt: string;
    }
  | {
      readonly type: 'SERVER_SESSION_ENDED';
      readonly reason: 'idle_timeout' | 'max_duration' | 'server_shutdown' | 'user_ended';
    };

export const transportBridgeActor = fromCallback<
  TransportBridgeCommand,
  TransportBridgeInput
>(({ input, sendBack, receive, system }) => {
  const { adapter, sinks } = input;
  if (!adapter) {
    return () => {};
  }

  receive((command) => {
    if (command.type === 'PUBLISH_CONTROL') {
      void adapter.publishControl(command.event);
    }
  });

  const emitSeq = (seq: number) => {
    sendBack({ type: 'WIRE_SEQ_OBSERVED', seq } satisfies TransportBridgeEmittedToParent);
  };

  const getTurnTaking = () => system.get('turnTaking');

  const unsubscribers: Array<() => void> = [
    adapter.on('connected', (payload) => {
      sendBack({
        type: 'ADAPTER_CONNECTED',
        roomName: payload.roomName,
      } satisfies TransportBridgeEmittedToParent);
    }),

    adapter.on('disconnected', (payload) => {
      sendBack({
        type: 'TRANSPORT_DROPPED',
        reason: payload.reason,
        willReconnect: payload.willReconnect,
      } satisfies TransportBridgeEmittedToParent);
    }),

    adapter.on('reconnecting', (payload) => {
      sinks?.onTransportReconnecting?.(payload);
      sendBack({
        type: 'ADAPTER_RECONNECTING',
        attempt: payload.attempt,
      } satisfies TransportBridgeEmittedToParent);
    }),

    adapter.on('reconnected', (payload) => {
      sinks?.onTransportReconnected?.(payload);
      sendBack({
        type: 'ADAPTER_RECONNECTED',
        roomName: payload.roomName,
      } satisfies TransportBridgeEmittedToParent);
    }),

    adapter.on('connectionError', (payload) => {
      sinks?.onConnectionError?.(payload);
      sendBack({
        type: 'TRANSPORT_ERROR',
        code: payload.code,
        retryable: payload.retryable,
        cause: payload.cause,
      } satisfies TransportBridgeEmittedToParent);
    }),

    adapter.on('audioPlaybackChanged', (payload) => {
      sinks?.onAudioPlaybackChanged?.(payload);
      sendBack({
        type: 'AUDIO_PLAYBACK_CHANGED',
        canPlaybackAudio: payload.canPlaybackAudio,
      } satisfies TransportBridgeEmittedToParent);
    }),

    adapter.on('localAudioTrackChanged', (payload) => {
      sinks?.onLocalAudioTrackChanged?.(payload);
      sinks?.onMediaStateSync?.({
        kind: 'local_audio',
        stream: payload.stream,
        muted: payload.muted,
      });
    }),

    adapter.on('remoteAudioTrackChanged', (payload) => {
      sinks?.onRemoteAudioTrackChanged?.(payload);
      sinks?.onMediaStateSync?.({
        kind: 'remote_audio',
        stream: payload.stream,
      });
    }),

    adapter.on('localVideoTrackChanged', (payload) => {
      sinks?.onLocalVideoTrackChanged?.(payload);
      sinks?.onMediaStateSync?.({
        kind: 'local_video',
        stream: payload.stream,
        source: payload.source,
        endedByBrowser: payload.endedByBrowser,
      });
    }),

    adapter.on('malformedWirePayload', (payload) => {
      sinks?.onMalformedWirePayload?.(payload);
    }),

    adapter.on('transcriptEvent', (rawPayload) => {
      const parsed = TranscriptWireEventSchema.safeParse(rawPayload);
      if (!parsed.success) {
        sinks?.onMalformedWirePayload?.({
          topic: DATA_TOPICS.TRANSCRIPT,
          raw: rawPayload,
          error: parsed.error,
        });
        return;
      }

      const event = parsed.data;
      emitSeq(event.seq);
      sinks?.onTranscriptEvent?.(event);

      const turnTaking = getTurnTaking();
      if (!turnTaking) {
        return;
      }

      if (event.type === 'transcript.tool_call.upsert') {
        if (event.payload.toolCall.status === 'running') {
          turnTaking.send({
            type: 'TOOL_CALL_STARTED',
            turnId: event.payload.turnId,
            toolCallId: event.payload.toolCall.toolCallId,
            toolName: event.payload.toolCall.toolName,
          });
        } else {
          turnTaking.send({
            type: 'TOOL_CALL_FINISHED',
            turnId: event.payload.turnId,
            toolCallId: event.payload.toolCall.toolCallId,
          });
        }
      } else if (
        event.type === 'transcript.item.upsert' &&
        event.payload.role === 'assistant' &&
        event.payload.status === 'streaming'
      ) {
        turnTaking.send({
          type: 'ASSISTANT_ITEM_ACTIVE',
          turnId: event.payload.turnId,
          itemId: event.payload.itemId,
        });
      }
    }),

    adapter.on('workflowEvent', (rawPayload) => {
      const parsed = WorkflowWireEventSchema.safeParse(rawPayload);
      if (!parsed.success) {
        sinks?.onMalformedWirePayload?.({
          topic: DATA_TOPICS.WORKFLOW,
          raw: rawPayload,
          error: parsed.error,
        });
        return;
      }

      emitSeq(parsed.data.seq);
      sinks?.onWorkflowEvent?.(parsed.data);
    }),

    adapter.on('controlEvent', (rawPayload) => {
      const parsed = ServerControlEventSchema.safeParse(rawPayload);
      if (!parsed.success) {
        sinks?.onMalformedWirePayload?.({
          topic: DATA_TOPICS.CONTROL_S2C,
          raw: rawPayload,
          error: parsed.error,
        });
        return;
      }

      const event = parsed.data;
      emitSeq(event.seq);
      sinks?.onControlEvent?.(event);

      const turnTaking = getTurnTaking();

      switch (event.type) {
        case 'vad.speech_started':
          turnTaking?.send({
            type: 'VAD_SPEECH_STARTED',
            turnId: event.payload.turnId,
          });
          break;
        case 'vad.speech_ended':
          turnTaking?.send(
            event.payload.hasTranscript
              ? { type: 'USER_UTTERANCE_COMMITTED', turnId: event.payload.turnId }
              : { type: 'VAD_SPEECH_CANCELLED', turnId: event.payload.turnId },
          );
          break;
        case 'agent.turn_state':
          if (!turnTaking) {
            break;
          }
          if (event.payload.state === 'thinking') {
            turnTaking.send({
              type: 'AI_THINKING_STARTED',
              turnId: event.payload.turnId,
              activeItemId: event.payload.activeItemId,
            });
          } else if (event.payload.state === 'speaking') {
            turnTaking.send({
              type: 'AI_SPEAKING_STARTED',
              turnId: event.payload.turnId,
              activeItemId: event.payload.activeItemId,
            });
          } else {
            turnTaking.send({
              type: 'AGENT_TURN_IDLE',
              turnId: event.payload.turnId,
              activeItemId: event.payload.activeItemId,
            });
          }
          break;
        case 'agent.video_attention':
          sinks?.onVideoAttention?.(event.payload);
          break;
        case 'session.idle_warning':
          sendBack({
            type: 'IDLE_WARNING_RECEIVED',
            secondsRemaining: event.payload.secondsRemaining,
            expiresAt: event.payload.expiresAt,
          } satisfies TransportBridgeEmittedToParent);
          break;
        case 'session.ended':
          sendBack({
            type: 'SERVER_SESSION_ENDED',
            reason: event.payload.reason,
          } satisfies TransportBridgeEmittedToParent);
          break;
      }
    }),
  ];

  return () => {
    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }
  };
});
