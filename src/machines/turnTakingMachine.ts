import { assign, enqueueActions, setup } from 'xstate';
import {
  PROTOCOL_VERSION,
  type AppLocale,
  type ClientControlEvent,
  type InterruptionReason,
} from '@/contracts';
import type { RealtimeSessionAdapter } from '@/adapters/interfaces';

export type ResumeMode = 'idle' | 'listening' | 'thinking';
export type VoiceInputActivityMode = 'vad' | 'ptt' | 'text';
export type InterruptTrigger =
  | 'manual_button'
  | 'keyboard_shortcut'
  | 'text_submit'
  | 'ptt_start'
  | 'client_vad';

export const MAX_INTERRUPTED_TURN_IDS = 50;
export const DEFAULT_MIN_PTT_DURATION_MS = 180;

export interface OptimisticInterruptParams {
  readonly itemId: string | null;
  readonly turnId: string | null;
  readonly interruptedAtChar: number;
  readonly clientAudioPlaybackMs?: number;
  readonly reason: InterruptionReason;
}

export interface PublishTurnInterruptParams {
  readonly targetTurnId: string;
  readonly targetItemId?: string;
  readonly clientAudioPlaybackMs?: number;
  readonly trigger: InterruptTrigger;
}

export interface PublishTextSendParams {
  readonly clientTempId: string;
  readonly text: string;
  readonly locale: AppLocale;
  readonly interruptActiveTurn: boolean;
  readonly attachedFrameSeq?: number;
}

export interface ConnectionLostCleanupParams {
  readonly reason: string;
  readonly activeTurnId: string | null;
  readonly activeItemId: string | null;
}

export interface TurnTakingSinks {
  readonly duckAiAudio?: () => void;
  readonly unduckAiAudio?: () => void;
  readonly markItemInterruptedOptimistic?: (params: OptimisticInterruptParams) => void;
  readonly onOptimisticInterruptItem?: (params: OptimisticInterruptParams) => void;
  readonly publishTurnInterrupt?: (params: PublishTurnInterruptParams) => void;
  readonly publishTextSend?: (params: PublishTextSendParams) => void;
  readonly publishPttStart?: (params: { readonly clientTurnId: string }) => void;
  readonly publishPttEnd?: (params: {
    readonly clientTurnId: string;
    readonly holdDurationMs: number;
  }) => void;
  readonly onConnectionLostCleanup?: (params: ConnectionLostCleanupParams) => void;
  readonly onClientControlPublished?: (event: ClientControlEvent) => void;
}

export interface TurnTakingMachineInput {
  readonly adapter?: RealtimeSessionAdapter;
  readonly sinks?: TurnTakingSinks;
  readonly sessionId?: string | null;
  readonly minPttDurationMs?: number;
  readonly now?: () => number;
}

export interface TextSubmittedPayload {
  readonly clientTempId: string;
  readonly text: string;
  readonly locale: AppLocale;
  readonly turnId?: string;
  readonly attachedFrameSeq?: number;
}

export interface TurnTakingContext {
  readonly adapter?: RealtimeSessionAdapter;
  readonly sinks?: TurnTakingSinks;
  readonly sessionId: string | null;
  readonly activeTurnId: string | null;
  readonly activeItemId: string | null;
  readonly activeToolCallIds: readonly string[];
  readonly interruptedTurnIds: readonly string[];
  readonly activeInputMode: VoiceInputActivityMode | null;
  readonly hasSpeech: boolean;
  readonly resumeMode: ResumeMode;
  readonly nextTurnId: string | null;
  readonly interruptedTargetTurnId: string | null;
  readonly interruptedTargetItemId: string | null;
  readonly interruptTrigger: InterruptTrigger;
  readonly pendingTextSubmit: TextSubmittedPayload | null;
  readonly estimatedPlaybackCharOffset: number;
  readonly clientAudioPlaybackMs?: number;
  readonly minPttDurationMs: number;
  readonly clientSeqCounter: number;
  readonly lastConnectionLostReason: string | null;
  readonly now: () => number;
}

export type TurnTakingEvent =
  | { readonly type: 'CONNECTION_READY'; readonly sessionId?: string }
  | { readonly type: 'CONNECTION_LOST'; readonly reason?: string }
  | { readonly type: 'RESET_TURN_TAKING' }
  | { readonly type: 'VAD_SPEECH_STARTED'; readonly turnId?: string }
  | { readonly type: 'VAD_SPEECH_CANCELLED'; readonly turnId?: string }
  | { readonly type: 'USER_UTTERANCE_COMMITTED'; readonly turnId?: string }
  | {
      readonly type: 'VAD_BARGE_IN';
      readonly turnId?: string;
      readonly clientAudioPlaybackMs?: number;
      readonly estimatedPlaybackCharOffset?: number;
    }
  | { readonly type: 'PTT_START'; readonly clientTurnId?: string }
  | {
      readonly type: 'PTT_END';
      readonly clientTurnId?: string;
      readonly holdDurationMs?: number;
      readonly hasSpeech?: boolean;
    }
  | ({ readonly type: 'TEXT_SUBMITTED' } & TextSubmittedPayload)
  | {
      readonly type: 'MANUAL_INTERRUPT';
      readonly trigger?: 'manual_button' | 'keyboard_shortcut';
      readonly clientAudioPlaybackMs?: number;
      readonly estimatedPlaybackCharOffset?: number;
    }
  | {
      readonly type: 'TOOL_CALL_STARTED';
      readonly turnId?: string;
      readonly toolCallId: string;
      readonly toolName?: string;
    }
  | {
      readonly type: 'TOOL_CALL_FINISHED';
      readonly turnId?: string;
      readonly toolCallId: string;
    }
  | { readonly type: 'ALL_TOOL_CALLS_FINISHED'; readonly turnId?: string }
  | {
      readonly type: 'AI_THINKING_STARTED';
      readonly turnId: string;
      readonly activeItemId?: string;
    }
  | {
      readonly type: 'AI_SPEAKING_STARTED';
      readonly turnId: string;
      readonly activeItemId?: string;
    }
  | { readonly type: 'AI_SPEAKING_FINISHED'; readonly turnId?: string }
  | { readonly type: 'AI_TURN_COMPLETED'; readonly turnId?: string }
  | {
      readonly type: 'AGENT_TURN_IDLE';
      readonly turnId?: string;
      readonly activeItemId?: string;
    }
  | {
      readonly type: 'ASSISTANT_ITEM_ACTIVE';
      readonly turnId: string;
      readonly itemId: string;
    }
  | {
      readonly type: 'UPDATE_PLAYBACK_OFFSET';
      readonly estimatedCharOffset: number;
      readonly audioPlaybackMs?: number;
    };

function createCommandId(seq: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tt-cmd-${Date.now()}-${seq}`;
}

export function appendBoundedTurnId(
  existing: readonly string[],
  turnId: string | null | undefined,
  maxSize = MAX_INTERRUPTED_TURN_IDS,
): readonly string[] {
  if (!turnId) {
    return existing;
  }
  const filtered = existing.filter((id) => id !== turnId);
  const next = [...filtered, turnId];
  return next.length > maxSize ? next.slice(next.length - maxSize) : next;
}

function addUniqueToolCallId(
  existing: readonly string[],
  toolCallId: string,
): readonly string[] {
  return existing.includes(toolCallId) ? existing : [...existing, toolCallId];
}

function removeToolCallId(
  existing: readonly string[],
  toolCallId: string,
): readonly string[] {
  return existing.filter((id) => id !== toolCallId);
}

function mapTriggerToInterruptionReason(trigger: InterruptTrigger): InterruptionReason {
  switch (trigger) {
    case 'text_submit':
      return 'text_override';
    case 'manual_button':
    case 'keyboard_shortcut':
      return 'manual_stop';
    case 'ptt_start':
    case 'client_vad':
      return 'user_barge_in';
  }
}

function publishEnvelope(
  context: TurnTakingContext,
  seq: number,
  event: Omit<ClientControlEvent, 'protocolVersion' | 'sessionId' | 'commandId' | 'clientSeq' | 'sentAtMs'> & {
    readonly type: ClientControlEvent['type'];
    readonly payload: unknown;
  },
): void {
  const envelope = {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: context.sessionId ?? 'pending-session',
    commandId: createCommandId(seq),
    clientSeq: seq,
    sentAtMs: context.now(),
    type: event.type,
    payload: event.payload,
  } as ClientControlEvent;

  context.sinks?.onClientControlPublished?.(envelope);
  if (context.adapter) {
    void context.adapter.publishControl(envelope);
  }
}

export const turnTakingMachine = setup({
  types: {
    context: {} as TurnTakingContext,
    events: {} as TurnTakingEvent,
    input: {} as TurnTakingMachineInput | undefined,
  },
  guards: {
    isNotInterruptedTurn: ({ context, event }) => {
      if (!('turnId' in event) || !event.turnId) {
        return true;
      }
      return !context.interruptedTurnIds.includes(event.turnId);
    },
    hasPttSpeech: ({ context, event }) => {
      if (event.type !== 'PTT_END') {
        return false;
      }
      if (typeof event.hasSpeech === 'boolean') {
        return event.hasSpeech;
      }
      if (typeof event.holdDurationMs === 'number') {
        return event.holdDurationMs >= context.minPttDurationMs;
      }
      return context.hasSpeech;
    },
    willHaveNoActiveTools: ({ context, event }) => {
      if (event.type !== 'TOOL_CALL_FINISHED') {
        return false;
      }
      return removeToolCallId(context.activeToolCallIds, event.toolCallId).length === 0;
    },
    shouldResumeListening: ({ context }) => context.resumeMode === 'listening',
    shouldResumeThinking: ({ context }) => context.resumeMode === 'thinking',
  },
  actions: {
    duckAiAudio: ({ context }) => {
      context.sinks?.duckAiAudio?.();
    },
    unduckAiAudio: ({ context }) => {
      context.sinks?.unduckAiAudio?.();
    },
    markItemInterruptedOptimistic: ({ context }) => {
      const params: OptimisticInterruptParams = {
        itemId: context.interruptedTargetItemId,
        turnId: context.interruptedTargetTurnId,
        interruptedAtChar: context.estimatedPlaybackCharOffset,
        clientAudioPlaybackMs: context.clientAudioPlaybackMs,
        reason: mapTriggerToInterruptionReason(context.interruptTrigger),
      };
      const sink =
        context.sinks?.markItemInterruptedOptimistic ??
        context.sinks?.onOptimisticInterruptItem;
      sink?.(params);
    },
    publishTurnInterrupt: enqueueActions(({ context, enqueue }) => {
      const targetTurnId =
        context.interruptedTargetTurnId ??
        context.interruptedTargetItemId ??
        'active-turn';
      const params: PublishTurnInterruptParams = {
        targetTurnId,
        targetItemId: context.interruptedTargetItemId ?? undefined,
        clientAudioPlaybackMs: context.clientAudioPlaybackMs,
        trigger: context.interruptTrigger,
      };
      if (context.sinks?.publishTurnInterrupt) {
        enqueue(() => {
          context.sinks?.publishTurnInterrupt?.(params);
        });
        return;
      }
      enqueue.assign({
        clientSeqCounter: ({ context: ctx }) => ctx.clientSeqCounter + 1,
      });
      enqueue(({ context: ctx }) => {
        publishEnvelope(ctx, ctx.clientSeqCounter, {
          type: 'turn.interrupt',
          payload: params,
        });
      });
    }),
    publishPendingTextIfAny: enqueueActions(({ context, enqueue }) => {
      const pending = context.pendingTextSubmit;
      if (!pending) {
        return;
      }
      const params: PublishTextSendParams = {
        clientTempId: pending.clientTempId,
        text: pending.text,
        locale: pending.locale,
        interruptActiveTurn: true,
        attachedFrameSeq: pending.attachedFrameSeq,
      };
      if (context.sinks?.publishTextSend) {
        enqueue(() => {
          context.sinks?.publishTextSend?.(params);
        });
        return;
      }
      enqueue.assign({
        clientSeqCounter: ({ context: ctx }) => ctx.clientSeqCounter + 1,
      });
      enqueue(({ context: ctx }) => {
        publishEnvelope(ctx, ctx.clientSeqCounter, {
          type: 'text.send',
          payload: params,
        });
      });
    }),
    publishDirectTextSend: enqueueActions(({ context, event, enqueue }) => {
      if (event.type !== 'TEXT_SUBMITTED') {
        return;
      }
      const params: PublishTextSendParams = {
        clientTempId: event.clientTempId,
        text: event.text,
        locale: event.locale,
        interruptActiveTurn: false,
        attachedFrameSeq: event.attachedFrameSeq,
      };
      if (context.sinks?.publishTextSend) {
        enqueue(() => {
          context.sinks?.publishTextSend?.(params);
        });
        return;
      }
      enqueue.assign({
        clientSeqCounter: ({ context: ctx }) => ctx.clientSeqCounter + 1,
      });
      enqueue(({ context: ctx }) => {
        publishEnvelope(ctx, ctx.clientSeqCounter, {
          type: 'text.send',
          payload: params,
        });
      });
    }),
    publishPttStartControl: enqueueActions(({ context, event, enqueue }) => {
      if (event.type !== 'PTT_START') {
        return;
      }
      const clientTurnId =
        event.clientTurnId ?? `ptt-${context.now()}-${context.clientSeqCounter + 1}`;
      if (context.sinks?.publishPttStart) {
        enqueue(() => {
          context.sinks?.publishPttStart?.({ clientTurnId });
        });
        return;
      }
      enqueue.assign({
        clientSeqCounter: ({ context: ctx }) => ctx.clientSeqCounter + 1,
      });
      enqueue(({ context: ctx }) => {
        publishEnvelope(ctx, ctx.clientSeqCounter, {
          type: 'mic.ptt_start',
          payload: { clientTurnId },
        });
      });
    }),
    publishPttEndControl: enqueueActions(({ context, event, enqueue }) => {
      if (event.type !== 'PTT_END') {
        return;
      }
      const clientTurnId =
        event.clientTurnId ?? context.activeTurnId ?? `ptt-${context.now()}`;
      const holdDurationMs = event.holdDurationMs ?? 0;
      if (context.sinks?.publishPttEnd) {
        enqueue(() => {
          context.sinks?.publishPttEnd?.({ clientTurnId, holdDurationMs });
        });
        return;
      }
      enqueue.assign({
        clientSeqCounter: ({ context: ctx }) => ctx.clientSeqCounter + 1,
      });
      enqueue(({ context: ctx }) => {
        publishEnvelope(ctx, ctx.clientSeqCounter, {
          type: 'mic.ptt_end',
          payload: { clientTurnId, holdDurationMs },
        });
      });
    }),
    runConnectionLostCleanup: ({ context, event }) => {
      const reason =
        event.type === 'CONNECTION_LOST' && event.reason
          ? event.reason
          : 'connection_lost';
      context.sinks?.onConnectionLostCleanup?.({
        reason,
        activeTurnId: context.activeTurnId,
        activeItemId: context.activeItemId,
      });
    },
    clearActiveTurnFields: assign({
      activeTurnId: null,
      activeItemId: null,
      activeToolCallIds: [],
      activeInputMode: null,
      hasSpeech: false,
      pendingTextSubmit: null,
      nextTurnId: null,
      estimatedPlaybackCharOffset: 0,
      clientAudioPlaybackMs: undefined,
    }),
  },
}).createMachine({
  id: 'turnTaking',
  initial: 'disabled',
  context: ({ input }) => ({
    adapter: input?.adapter,
    sinks: input?.sinks,
    sessionId: input?.sessionId ?? null,
    activeTurnId: null,
    activeItemId: null,
    activeToolCallIds: [],
    interruptedTurnIds: [],
    activeInputMode: null,
    hasSpeech: false,
    resumeMode: 'idle',
    nextTurnId: null,
    interruptedTargetTurnId: null,
    interruptedTargetItemId: null,
    interruptTrigger: 'manual_button',
    pendingTextSubmit: null,
    estimatedPlaybackCharOffset: 0,
    clientAudioPlaybackMs: undefined,
    minPttDurationMs: input?.minPttDurationMs ?? DEFAULT_MIN_PTT_DURATION_MS,
    clientSeqCounter: 0,
    lastConnectionLostReason: null,
    now: input?.now ?? (() => Date.now()),
  }),
  on: {
    RESET_TURN_TAKING: {
      actions: [
        'clearActiveTurnFields',
        assign({
          interruptedTurnIds: [],
          interruptedTargetTurnId: null,
          interruptedTargetItemId: null,
          resumeMode: 'idle',
        }),
      ],
    },
  },
  states: {
    disabled: {
      on: {
        CONNECTION_READY: {
          target: 'idle',
          actions: [
            'clearActiveTurnFields',
            assign({
              sessionId: ({ context, event }) => event.sessionId ?? context.sessionId,
              lastConnectionLostReason: null,
            }),
          ],
        },
        CONNECTION_LOST: {
          actions: [
            'runConnectionLostCleanup',
            'clearActiveTurnFields',
            assign({
              lastConnectionLostReason: ({ event }) => event.reason ?? 'connection_lost',
            }),
          ],
        },
      },
    },

    idle: {
      on: {
        CONNECTION_LOST: {
          target: 'disabled',
          actions: [
            'runConnectionLostCleanup',
            'clearActiveTurnFields',
            assign({
              lastConnectionLostReason: ({ event }) => event.reason ?? 'connection_lost',
            }),
          ],
        },
        VAD_SPEECH_STARTED: {
          target: 'listening',
          actions: assign(({ context, event }) => ({
            activeTurnId: event.turnId ?? `vad-${context.now()}`,
            activeItemId: null,
            activeToolCallIds: [],
            activeInputMode: 'vad',
            hasSpeech: true,
          })),
        },
        PTT_START: {
          target: 'listening',
          actions: [
            'publishPttStartControl',
            assign(({ context, event }) => ({
              activeTurnId:
                event.clientTurnId ?? `ptt-${context.now()}-${context.clientSeqCounter + 1}`,
              activeItemId: null,
              activeToolCallIds: [],
              activeInputMode: 'ptt',
              hasSpeech: true,
            })),
          ],
        },
        TEXT_SUBMITTED: {
          target: 'thinking',
          actions: [
            'publishDirectTextSend',
            assign(({ event }) => ({
              activeTurnId: event.turnId ?? event.clientTempId,
              activeItemId: null,
              activeToolCallIds: [],
              activeInputMode: 'text',
              hasSpeech: false,
            })),
          ],
        },
        AI_THINKING_STARTED: {
          guard: 'isNotInterruptedTurn',
          target: 'thinking',
          actions: assign({
            activeTurnId: ({ event }) => event.turnId,
            activeItemId: ({ event }) => event.activeItemId ?? null,
            activeToolCallIds: [],
          }),
        },
        TOOL_CALL_STARTED: {
          guard: 'isNotInterruptedTurn',
          target: 'thinking.toolExecuting',
          actions: assign(({ context, event }) => ({
            activeTurnId: event.turnId ?? context.activeTurnId,
            activeToolCallIds: addUniqueToolCallId(context.activeToolCallIds, event.toolCallId),
          })),
        },
        AI_SPEAKING_STARTED: {
          guard: 'isNotInterruptedTurn',
          target: 'speaking',
          actions: [
            'unduckAiAudio',
            assign({
              activeTurnId: ({ event }) => event.turnId,
              activeItemId: ({ event }) => event.activeItemId ?? null,
              activeToolCallIds: [],
              estimatedPlaybackCharOffset: 0,
              clientAudioPlaybackMs: undefined,
            }),
          ],
        },
      },
    },

    listening: {
      on: {
        CONNECTION_LOST: {
          target: 'disabled',
          actions: [
            'runConnectionLostCleanup',
            'clearActiveTurnFields',
            assign({
              lastConnectionLostReason: ({ event }) => event.reason ?? 'connection_lost',
            }),
          ],
        },
        USER_UTTERANCE_COMMITTED: {
          target: 'thinking',
          actions: assign({
            activeTurnId: ({ context, event }) => event.turnId ?? context.activeTurnId,
            activeToolCallIds: [],
          }),
        },
        PTT_END: [
          {
            guard: 'hasPttSpeech',
            target: 'thinking',
            actions: [
              'publishPttEndControl',
              assign({
                activeTurnId: ({ context, event }) =>
                  event.clientTurnId ?? context.activeTurnId,
                activeToolCallIds: [],
              }),
            ],
          },
          {
            target: 'idle',
            actions: ['publishPttEndControl', 'clearActiveTurnFields'],
          },
        ],
        VAD_SPEECH_CANCELLED: {
          target: 'idle',
          actions: 'clearActiveTurnFields',
        },
        MANUAL_INTERRUPT: {
          target: 'idle',
          actions: 'clearActiveTurnFields',
        },
        TEXT_SUBMITTED: {
          target: 'thinking',
          actions: [
            'publishDirectTextSend',
            assign(({ event }) => ({
              activeTurnId: event.turnId ?? event.clientTempId,
              activeItemId: null,
              activeToolCallIds: [],
              activeInputMode: 'text',
            })),
          ],
        },
        AI_THINKING_STARTED: {
          guard: 'isNotInterruptedTurn',
          target: 'thinking',
          actions: assign({
            activeTurnId: ({ event }) => event.turnId,
            activeItemId: ({ event }) => event.activeItemId ?? null,
            activeToolCallIds: [],
          }),
        },
        AI_SPEAKING_STARTED: {
          guard: 'isNotInterruptedTurn',
          target: 'speaking',
          actions: [
            'unduckAiAudio',
            assign({
              activeTurnId: ({ event }) => event.turnId,
              activeItemId: ({ event }) => event.activeItemId ?? null,
              activeToolCallIds: [],
              estimatedPlaybackCharOffset: 0,
              clientAudioPlaybackMs: undefined,
            }),
          ],
        },
      },
    },

    thinking: {
      initial: 'generating',
      on: {
        CONNECTION_LOST: {
          target: 'disabled',
          actions: [
            'runConnectionLostCleanup',
            'clearActiveTurnFields',
            assign({
              lastConnectionLostReason: ({ event }) => event.reason ?? 'connection_lost',
            }),
          ],
        },
        ASSISTANT_ITEM_ACTIVE: {
          guard: 'isNotInterruptedTurn',
          actions: assign({
            activeItemId: ({ event }) => event.itemId,
          }),
        },
        AI_THINKING_STARTED: {
          guard: 'isNotInterruptedTurn',
          actions: assign({
            activeTurnId: ({ event }) => event.turnId,
            activeItemId: ({ context, event }) =>
              event.activeItemId ?? context.activeItemId,
          }),
        },
        AI_SPEAKING_STARTED: {
          guard: 'isNotInterruptedTurn',
          target: 'speaking',
          actions: [
            'unduckAiAudio',
            assign({
              activeTurnId: ({ event }) => event.turnId,
              activeItemId: ({ context, event }) =>
                event.activeItemId ?? context.activeItemId,
              activeToolCallIds: [],
              estimatedPlaybackCharOffset: 0,
              clientAudioPlaybackMs: undefined,
            }),
          ],
        },
        AI_TURN_COMPLETED: {
          guard: 'isNotInterruptedTurn',
          target: 'idle',
          actions: 'clearActiveTurnFields',
        },
        AGENT_TURN_IDLE: {
          guard: 'isNotInterruptedTurn',
          target: 'idle',
          actions: 'clearActiveTurnFields',
        },
        MANUAL_INTERRUPT: {
          target: 'interrupted',
          actions: assign(({ context, event }) => ({
            interruptedTurnIds: appendBoundedTurnId(
              context.interruptedTurnIds,
              context.activeTurnId,
            ),
            interruptedTargetTurnId: context.activeTurnId,
            interruptedTargetItemId: context.activeItemId,
            interruptTrigger: event.trigger ?? 'manual_button',
            clientAudioPlaybackMs:
              event.clientAudioPlaybackMs ?? context.clientAudioPlaybackMs,
            estimatedPlaybackCharOffset:
              event.estimatedPlaybackCharOffset ?? context.estimatedPlaybackCharOffset,
            resumeMode: 'idle',
            nextTurnId: null,
            pendingTextSubmit: null,
          })),
        },
        VAD_BARGE_IN: {
          target: 'interrupted',
          actions: assign(({ context, event }) => ({
            interruptedTurnIds: appendBoundedTurnId(
              context.interruptedTurnIds,
              context.activeTurnId,
            ),
            interruptedTargetTurnId: context.activeTurnId,
            interruptedTargetItemId: context.activeItemId,
            interruptTrigger: 'client_vad',
            clientAudioPlaybackMs:
              event.clientAudioPlaybackMs ?? context.clientAudioPlaybackMs,
            estimatedPlaybackCharOffset:
              event.estimatedPlaybackCharOffset ?? context.estimatedPlaybackCharOffset,
            resumeMode: 'listening',
            nextTurnId: event.turnId ?? `vad-${context.now()}`,
            activeInputMode: 'vad',
            pendingTextSubmit: null,
          })),
        },
        VAD_SPEECH_STARTED: {
          guard: 'isNotInterruptedTurn',
          target: 'interrupted',
          actions: assign(({ context, event }) => ({
            interruptedTurnIds: appendBoundedTurnId(
              context.interruptedTurnIds,
              context.activeTurnId,
            ),
            interruptedTargetTurnId: context.activeTurnId,
            interruptedTargetItemId: context.activeItemId,
            interruptTrigger: 'client_vad',
            resumeMode: 'listening',
            nextTurnId: event.turnId ?? `vad-${context.now()}`,
            activeInputMode: 'vad',
            pendingTextSubmit: null,
          })),
        },
        PTT_START: {
          target: 'interrupted',
          actions: [
            'publishPttStartControl',
            assign(({ context, event }) => ({
              interruptedTurnIds: appendBoundedTurnId(
                context.interruptedTurnIds,
                context.activeTurnId,
              ),
              interruptedTargetTurnId: context.activeTurnId,
              interruptedTargetItemId: context.activeItemId,
              interruptTrigger: 'ptt_start',
              resumeMode: 'listening',
              nextTurnId:
                event.clientTurnId ?? `ptt-${context.now()}-${context.clientSeqCounter + 1}`,
              activeInputMode: 'ptt',
              hasSpeech: true,
              pendingTextSubmit: null,
            })),
          ],
        },
        TEXT_SUBMITTED: {
          target: 'interrupted',
          actions: assign(({ context, event }) => ({
            interruptedTurnIds: appendBoundedTurnId(
              context.interruptedTurnIds,
              context.activeTurnId,
            ),
            interruptedTargetTurnId: context.activeTurnId,
            interruptedTargetItemId: context.activeItemId,
            interruptTrigger: 'text_submit',
            resumeMode: 'thinking',
            nextTurnId: event.turnId ?? event.clientTempId,
            pendingTextSubmit: {
              clientTempId: event.clientTempId,
              text: event.text,
              locale: event.locale,
              turnId: event.turnId,
              attachedFrameSeq: event.attachedFrameSeq,
            },
          })),
        },
      },
      states: {
        generating: {
          on: {
            TOOL_CALL_STARTED: {
              guard: 'isNotInterruptedTurn',
              target: 'toolExecuting',
              actions: assign({
                activeToolCallIds: ({ context, event }) =>
                  addUniqueToolCallId(context.activeToolCallIds, event.toolCallId),
              }),
            },
          },
        },
        toolExecuting: {
          on: {
            TOOL_CALL_STARTED: {
              guard: 'isNotInterruptedTurn',
              actions: assign({
                activeToolCallIds: ({ context, event }) =>
                  addUniqueToolCallId(context.activeToolCallIds, event.toolCallId),
              }),
            },
            TOOL_CALL_FINISHED: [
              {
                guard: ({ context, event }) =>
                  (!event.turnId || !context.interruptedTurnIds.includes(event.turnId)) &&
                  removeToolCallId(context.activeToolCallIds, event.toolCallId).length === 0,
                target: 'generating',
                actions: assign({
                  activeToolCallIds: ({ context, event }) =>
                    removeToolCallId(context.activeToolCallIds, event.toolCallId),
                }),
              },
              {
                guard: 'isNotInterruptedTurn',
                actions: assign({
                  activeToolCallIds: ({ context, event }) =>
                    removeToolCallId(context.activeToolCallIds, event.toolCallId),
                }),
              },
            ],
            ALL_TOOL_CALLS_FINISHED: {
              guard: 'isNotInterruptedTurn',
              target: 'generating',
              actions: assign({
                activeToolCallIds: [],
              }),
            },
          },
        },
      },
    },

    speaking: {
      entry: 'unduckAiAudio',
      on: {
        CONNECTION_LOST: {
          target: 'disabled',
          actions: [
            'runConnectionLostCleanup',
            'clearActiveTurnFields',
            assign({
              lastConnectionLostReason: ({ event }) => event.reason ?? 'connection_lost',
            }),
          ],
        },
        UPDATE_PLAYBACK_OFFSET: {
          actions: assign({
            estimatedPlaybackCharOffset: ({ event }) => event.estimatedCharOffset,
            clientAudioPlaybackMs: ({ context, event }) =>
              event.audioPlaybackMs ?? context.clientAudioPlaybackMs,
          }),
        },
        ASSISTANT_ITEM_ACTIVE: {
          guard: 'isNotInterruptedTurn',
          actions: assign({
            activeItemId: ({ event }) => event.itemId,
          }),
        },
        AI_SPEAKING_STARTED: {
          guard: 'isNotInterruptedTurn',
          actions: [
            'unduckAiAudio',
            assign({
              activeTurnId: ({ event }) => event.turnId,
              activeItemId: ({ context, event }) =>
                event.activeItemId ?? context.activeItemId,
            }),
          ],
        },
        TOOL_CALL_STARTED: {
          guard: 'isNotInterruptedTurn',
          target: 'thinking.toolExecuting',
          actions: assign({
            activeTurnId: ({ context, event }) => event.turnId ?? context.activeTurnId,
            activeToolCallIds: ({ context, event }) =>
              addUniqueToolCallId(context.activeToolCallIds, event.toolCallId),
          }),
        },
        AI_SPEAKING_FINISHED: {
          guard: 'isNotInterruptedTurn',
          target: 'idle',
          actions: 'clearActiveTurnFields',
        },
        AGENT_TURN_IDLE: {
          guard: 'isNotInterruptedTurn',
          target: 'idle',
          actions: 'clearActiveTurnFields',
        },
        VAD_BARGE_IN: {
          target: 'interrupted',
          actions: assign(({ context, event }) => ({
            interruptedTurnIds: appendBoundedTurnId(
              context.interruptedTurnIds,
              context.activeTurnId,
            ),
            interruptedTargetTurnId: context.activeTurnId,
            interruptedTargetItemId: context.activeItemId,
            interruptTrigger: 'client_vad',
            clientAudioPlaybackMs:
              event.clientAudioPlaybackMs ?? context.clientAudioPlaybackMs,
            estimatedPlaybackCharOffset:
              event.estimatedPlaybackCharOffset ?? context.estimatedPlaybackCharOffset,
            resumeMode: 'listening',
            nextTurnId: event.turnId ?? `vad-${context.now()}`,
            activeInputMode: 'vad',
            pendingTextSubmit: null,
          })),
        },
        VAD_SPEECH_STARTED: {
          guard: 'isNotInterruptedTurn',
          target: 'interrupted',
          actions: assign(({ context, event }) => ({
            interruptedTurnIds: appendBoundedTurnId(
              context.interruptedTurnIds,
              context.activeTurnId,
            ),
            interruptedTargetTurnId: context.activeTurnId,
            interruptedTargetItemId: context.activeItemId,
            interruptTrigger: 'client_vad',
            resumeMode: 'listening',
            nextTurnId: event.turnId ?? `vad-${context.now()}`,
            activeInputMode: 'vad',
            pendingTextSubmit: null,
          })),
        },
        PTT_START: {
          target: 'interrupted',
          actions: [
            'publishPttStartControl',
            assign(({ context, event }) => ({
              interruptedTurnIds: appendBoundedTurnId(
                context.interruptedTurnIds,
                context.activeTurnId,
              ),
              interruptedTargetTurnId: context.activeTurnId,
              interruptedTargetItemId: context.activeItemId,
              interruptTrigger: 'ptt_start',
              resumeMode: 'listening',
              nextTurnId:
                event.clientTurnId ?? `ptt-${context.now()}-${context.clientSeqCounter + 1}`,
              activeInputMode: 'ptt',
              hasSpeech: true,
              pendingTextSubmit: null,
            })),
          ],
        },
        MANUAL_INTERRUPT: {
          target: 'interrupted',
          actions: assign(({ context, event }) => ({
            interruptedTurnIds: appendBoundedTurnId(
              context.interruptedTurnIds,
              context.activeTurnId,
            ),
            interruptedTargetTurnId: context.activeTurnId,
            interruptedTargetItemId: context.activeItemId,
            interruptTrigger: event.trigger ?? 'manual_button',
            clientAudioPlaybackMs:
              event.clientAudioPlaybackMs ?? context.clientAudioPlaybackMs,
            estimatedPlaybackCharOffset:
              event.estimatedPlaybackCharOffset ?? context.estimatedPlaybackCharOffset,
            resumeMode: 'idle',
            nextTurnId: null,
            pendingTextSubmit: null,
          })),
        },
        TEXT_SUBMITTED: {
          target: 'interrupted',
          actions: assign(({ context, event }) => ({
            interruptedTurnIds: appendBoundedTurnId(
              context.interruptedTurnIds,
              context.activeTurnId,
            ),
            interruptedTargetTurnId: context.activeTurnId,
            interruptedTargetItemId: context.activeItemId,
            interruptTrigger: 'text_submit',
            resumeMode: 'thinking',
            nextTurnId: event.turnId ?? event.clientTempId,
            pendingTextSubmit: {
              clientTempId: event.clientTempId,
              text: event.text,
              locale: event.locale,
              turnId: event.turnId,
              attachedFrameSeq: event.attachedFrameSeq,
            },
          })),
        },
      },
    },

    interrupted: {
      entry: [
        'duckAiAudio',
        'markItemInterruptedOptimistic',
        'publishTurnInterrupt',
        'publishPendingTextIfAny',
      ],
      always: [
        {
          guard: 'shouldResumeListening',
          target: 'listening',
          actions: assign(({ context }) => ({
            activeTurnId: context.nextTurnId,
            activeItemId: null,
            activeToolCallIds: [],
            nextTurnId: null,
            pendingTextSubmit: null,
            hasSpeech: true,
            estimatedPlaybackCharOffset: 0,
            clientAudioPlaybackMs: undefined,
          })),
        },
        {
          guard: 'shouldResumeThinking',
          target: 'thinking',
          actions: assign(({ context }) => ({
            activeTurnId:
              context.pendingTextSubmit?.turnId ??
              context.pendingTextSubmit?.clientTempId ??
              context.nextTurnId,
            activeItemId: null,
            activeToolCallIds: [],
            activeInputMode: 'text',
            nextTurnId: null,
            pendingTextSubmit: null,
            hasSpeech: false,
            estimatedPlaybackCharOffset: 0,
            clientAudioPlaybackMs: undefined,
          })),
        },
        {
          target: 'idle',
          actions: 'clearActiveTurnFields',
        },
      ],
      on: {
        CONNECTION_LOST: {
          target: 'disabled',
          actions: [
            'runConnectionLostCleanup',
            'clearActiveTurnFields',
            assign({
              lastConnectionLostReason: ({ event }) => event.reason ?? 'connection_lost',
            }),
          ],
        },
      },
    },
  },
});
