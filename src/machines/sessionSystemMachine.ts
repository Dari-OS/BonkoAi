import { enqueueActions, sendTo, setup, spawnChild } from 'xstate';
import {
  PROTOCOL_VERSION,
  type AppLocale,
  type ClientControlEvent,
} from '@/contracts';
import type {
  RealtimeSessionAdapter,
  SessionApiClient,
} from '@/adapters/interfaces';
import type { PermissionRequester } from './actors/mediaActors';
import {
  connectionMachine,
  type ConnectionMachineEvent,
  type ConnectionMachineSinks,
} from './connectionMachine';
import {
  turnTakingMachine,
  type TurnTakingEvent,
  type TurnTakingSinks,
} from './turnTakingMachine';

export interface SessionStoreSinks extends ConnectionMachineSinks, TurnTakingSinks {}

export interface SessionSystemInput {
  readonly apiClient?: SessionApiClient;
  readonly adapter?: RealtimeSessionAdapter;
  readonly sinks?: SessionStoreSinks;
  readonly locale?: AppLocale;
  readonly clientVersion?: string;
  readonly rulesVersion?: string;
  readonly requestMediaPermissions?: PermissionRequester;
  readonly resumeAudioContext?: () => Promise<void> | void;
  readonly maxReconnectAttempts?: number;
  readonly defaultExtendBySec?: number;
  readonly tokenRefreshLeadMs?: number;
  readonly enableTokenAutoRefresh?: boolean;
  readonly minPttDurationMs?: number;
  readonly jitterFn?: (attempt: number) => number;
  readonly now?: () => number;
  readonly micDeviceId?: string;
  readonly cameraDeviceId?: string;
}

export interface SessionSystemContext {
  readonly inputConfig: SessionSystemInput;
  readonly clientSeqCounter: number;
}

export type ClientControlEnvelopeInput = {
  [E in ClientControlEvent as E['type']]: {
    readonly type: E['type'];
    readonly payload: E['payload'];
  };
}[ClientControlEvent['type']];

export type SessionSystemEvent =
  | Extract<
      ConnectionMachineEvent,
      | { type: 'START_SESSION' }
      | { type: 'CONTINUE_TEXT_ONLY' }
      | { type: 'END_SESSION' }
      | { type: 'RESET' }
      | { type: 'RETRY' }
      | { type: 'RETRY_NOW' }
      | { type: 'UNLOCK_AUDIO' }
      | { type: 'EXTEND_SESSION' }
      | { type: 'LOCAL_USER_ACTIVITY' }
      | { type: 'TOKEN_EXPIRING_SOON' }
      | { type: 'RETRY_TOKEN_REFRESH' }
    >
  | Extract<
      TurnTakingEvent,
      | { type: 'TEXT_SUBMITTED' }
      | { type: 'PTT_START' }
      | { type: 'PTT_END' }
      | { type: 'VAD_BARGE_IN' }
      | { type: 'MANUAL_INTERRUPT' }
      | { type: 'VAD_SPEECH_STARTED' }
      | { type: 'VAD_SPEECH_CANCELLED' }
      | { type: 'USER_UTTERANCE_COMMITTED' }
      | { type: 'UPDATE_PLAYBACK_OFFSET' }
      | { type: 'RESET_TURN_TAKING' }
    >
  | {
      readonly type: 'SEND_CONTROL';
      readonly control: ClientControlEnvelopeInput;
    }
  | {
      readonly type: 'SEND_RAW_CONTROL';
      readonly event: ClientControlEvent;
    };

function createCommandId(seq: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sys-cmd-${Date.now()}-${seq}`;
}

export const sessionSystemMachine = setup({
  types: {
    context: {} as SessionSystemContext,
    events: {} as SessionSystemEvent,
    input: {} as SessionSystemInput | undefined,
    children: {} as {
      connection: 'connection';
      turnTaking: 'turnTaking';
    },
  },
  actors: {
    connection: connectionMachine,
    turnTaking: turnTakingMachine,
  },
}).createMachine({
  id: 'sessionSystem',
  initial: 'running',
  context: ({ input }) => ({
    inputConfig: input ?? {},
    clientSeqCounter: 0,
  }),
  states: {
    running: {
      entry: [
        spawnChild('turnTaking', {
          id: 'turnTaking',
          systemId: 'turnTaking',
          input: ({ context }) => ({
            adapter: context.inputConfig.adapter,
            sinks: context.inputConfig.sinks,
            minPttDurationMs: context.inputConfig.minPttDurationMs,
            now: context.inputConfig.now,
          }),
        }),
        spawnChild('connection', {
          id: 'connection',
          systemId: 'connection',
          input: ({ context }) => ({
            apiClient: context.inputConfig.apiClient,
            adapter: context.inputConfig.adapter,
            sinks: context.inputConfig.sinks,
            locale: context.inputConfig.locale,
            clientVersion: context.inputConfig.clientVersion,
            rulesVersion: context.inputConfig.rulesVersion,
            requestMediaPermissions: context.inputConfig.requestMediaPermissions,
            resumeAudioContext: context.inputConfig.resumeAudioContext,
            maxReconnectAttempts: context.inputConfig.maxReconnectAttempts,
            defaultExtendBySec: context.inputConfig.defaultExtendBySec,
            tokenRefreshLeadMs: context.inputConfig.tokenRefreshLeadMs,
            enableTokenAutoRefresh: context.inputConfig.enableTokenAutoRefresh,
            jitterFn: context.inputConfig.jitterFn,
            now: context.inputConfig.now,
            micDeviceId: context.inputConfig.micDeviceId,
            cameraDeviceId: context.inputConfig.cameraDeviceId,
          }),
        }),
      ],
      on: {
        START_SESSION: {
          actions: sendTo('connection', ({ event }) => event),
        },
        CONTINUE_TEXT_ONLY: {
          actions: sendTo('connection', ({ event }) => event),
        },
        END_SESSION: {
          actions: sendTo('connection', ({ event }) => event),
        },
        RESET: {
          actions: [
            sendTo('connection', ({ event }) => event),
            sendTo('turnTaking', { type: 'RESET_TURN_TAKING' }),
          ],
        },
        RETRY: {
          actions: sendTo('connection', ({ event }) => event),
        },
        RETRY_NOW: {
          actions: sendTo('connection', ({ event }) => event),
        },
        UNLOCK_AUDIO: {
          actions: sendTo('connection', ({ event }) => event),
        },
        EXTEND_SESSION: {
          actions: sendTo('connection', ({ event }) => event),
        },
        LOCAL_USER_ACTIVITY: {
          actions: sendTo('connection', ({ event }) => event),
        },
        TOKEN_EXPIRING_SOON: {
          actions: sendTo('connection', ({ event }) => event),
        },
        RETRY_TOKEN_REFRESH: {
          actions: sendTo('connection', ({ event }) => event),
        },
        TEXT_SUBMITTED: {
          actions: sendTo('turnTaking', ({ event }) => event),
        },
        PTT_START: {
          actions: sendTo('turnTaking', ({ event }) => event),
        },
        PTT_END: {
          actions: sendTo('turnTaking', ({ event }) => event),
        },
        VAD_BARGE_IN: {
          actions: sendTo('turnTaking', ({ event }) => event),
        },
        MANUAL_INTERRUPT: {
          actions: sendTo('turnTaking', ({ event }) => event),
        },
        VAD_SPEECH_STARTED: {
          actions: sendTo('turnTaking', ({ event }) => event),
        },
        VAD_SPEECH_CANCELLED: {
          actions: sendTo('turnTaking', ({ event }) => event),
        },
        USER_UTTERANCE_COMMITTED: {
          actions: sendTo('turnTaking', ({ event }) => event),
        },
        UPDATE_PLAYBACK_OFFSET: {
          actions: sendTo('turnTaking', ({ event }) => event),
        },
        RESET_TURN_TAKING: {
          actions: sendTo('turnTaking', ({ event }) => event),
        },
        SEND_CONTROL: {
          actions: enqueueActions(({ event, enqueue, system }) => {
            if (event.type !== 'SEND_CONTROL') {
              return;
            }
            enqueue.assign({
              clientSeqCounter: ({ context: ctx }) => ctx.clientSeqCounter + 1,
            });
            enqueue(({ context: ctx }) => {
              const connectionActor = system.get('connection') as
                | { getSnapshot?: () => { context?: { sessionId?: string | null } } }
                | undefined;
              const sessionId =
                connectionActor?.getSnapshot?.().context?.sessionId ?? 'pending-session';
              const envelope = {
                protocolVersion: PROTOCOL_VERSION,
                sessionId,
                commandId: createCommandId(ctx.clientSeqCounter),
                clientSeq: ctx.clientSeqCounter,
                sentAtMs: ctx.inputConfig.now?.() ?? Date.now(),
                type: event.control.type,
                payload: event.control.payload,
              } as ClientControlEvent;

              ctx.inputConfig.sinks?.onClientControlPublished?.(envelope);
              if (ctx.inputConfig.adapter) {
                void ctx.inputConfig.adapter.publishControl(envelope);
              }
            });
          }),
        },
        SEND_RAW_CONTROL: {
          actions: ({ context, event }) => {
            if (event.type !== 'SEND_RAW_CONTROL') {
              return;
            }
            context.inputConfig.sinks?.onClientControlPublished?.(event.event);
            if (context.inputConfig.adapter) {
              void context.inputConfig.adapter.publishControl(event.event);
            }
          },
        },
      },
    },
  },
});
