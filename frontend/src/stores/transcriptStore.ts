import { create } from 'zustand';
import { devtools, subscribeWithSelector } from 'zustand/middleware';
import type {
  InterruptionReason,
  ToolCallBadge,
  TranscriptItem,
  TranscriptItemDeltaPayload,
  TranscriptItemInterruptedPayload,
  TranscriptItemUpsertPayload,
  TranscriptSnapshotPayload,
  TranscriptWireEvent,
  VisualAttachmentRef,
} from '@/contracts/transcript';

export const TRANSCRIPT_SEEN_EVENT_BUFFER_SIZE = 2000;
const MAX_INTERRUPTED_TURN_IDS = 500;
const MAX_FUTURE_SEQS = 2000;

export interface AddOptimisticTextMessageInput {
  readonly clientTempId: string;
  readonly text: string;
  readonly turnId?: string;
  readonly attachment?: VisualAttachmentRef;
  readonly timestampMs?: number;
}

export interface TranscriptState {
  itemsById: Record<string, TranscriptItem>;
  orderedIds: string[];
  seenEventIds: string[];
  lastContiguousSeq: number;
  clientTempIdMap: Record<string, string>;
  interruptedTurnIds: string[];
}

export interface TranscriptActions {
  addOptimisticTextMessage: (input: AddOptimisticTextMessageInput) => TranscriptItem;
  markOptimisticFailed: (clientTempId: string) => void;
  applyWireEvent: (event: TranscriptWireEvent) => void;
  markItemInterruptedOptimistic: (
    itemId: string,
    interruptedAtChar: number,
    reason: InterruptionReason,
  ) => void;
  finalizeActiveInterimOnConnectionLost: () => void;
  resetTranscript: () => void;
}

export type TranscriptStore = TranscriptState & TranscriptActions;

const INITIAL_TRANSCRIPT_STATE: TranscriptState = {
  itemsById: {},
  orderedIds: [],
  seenEventIds: [],
  lastContiguousSeq: 0,
  clientTempIdMap: {},
  interruptedTurnIds: [],
};

function sortSeqKey(item: TranscriptItem): number {
  return item.status === 'optimistic' || item.status === 'failed'
    ? Number.MAX_SAFE_INTEGER
    : item.seq;
}

function sortItemIds(itemsById: Record<string, TranscriptItem>): string[] {
  return Object.values(itemsById)
    .sort((a, b) => {
      const tsDiff = a.timestampMs - b.timestampMs;
      if (tsDiff !== 0) return tsDiff;
      const seqDiff = sortSeqKey(a) - sortSeqKey(b);
      if (seqDiff !== 0) return seqDiff;
      return a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0;
    })
    .map((item) => item.itemId);
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function appendUniqueBounded(
  list: string[],
  value: string,
  maxSize: number,
): string[] {
  if (list.includes(value)) {
    return list;
  }
  const next = [...list, value];
  if (next.length > maxSize) {
    return next.slice(next.length - maxSize);
  }
  return next;
}

function upsertToolCallList(
  existing: readonly ToolCallBadge[],
  toolCall: ToolCallBadge,
): readonly ToolCallBadge[] {
  const index = existing.findIndex((entry) => entry.toolCallId === toolCall.toolCallId);
  if (index === -1) {
    return [...existing, toolCall];
  }
  const next = [...existing];
  next[index] = toolCall;
  return next;
}

function upsertAttachmentList(
  existing: readonly VisualAttachmentRef[],
  attachment: VisualAttachmentRef,
): readonly VisualAttachmentRef[] {
  const index = existing.findIndex((entry) => entry.attachmentId === attachment.attachmentId);
  if (index === -1) {
    return [...existing, attachment];
  }
  const next = [...existing];
  next[index] = attachment;
  return next;
}

function recordSeenEventId(
  eventId: string,
  currentSeen: readonly string[],
  seenSet: Set<string>,
): string[] | null {
  if (seenSet.has(eventId)) {
    return null;
  }
  seenSet.add(eventId);
  const next = [...currentSeen, eventId];
  if (next.length > TRANSCRIPT_SEEN_EVENT_BUFFER_SIZE) {
    const overflow = next.length - TRANSCRIPT_SEEN_EVENT_BUFFER_SIZE;
    for (let i = 0; i < overflow; i += 1) {
      seenSet.delete(next[i]);
    }
    return next.slice(overflow);
  }
  return next;
}

function advanceContiguousSeq(
  current: number,
  incomingSeq: number,
  futureSeqs: Set<number>,
): number {
  if (incomingSeq <= current) {
    return current;
  }
  if (incomingSeq === current + 1) {
    let next = incomingSeq;
    while (futureSeqs.has(next + 1)) {
      next += 1;
      futureSeqs.delete(next);
    }
    return next;
  }
  futureSeqs.add(incomingSeq);
  if (futureSeqs.size > MAX_FUTURE_SEQS) {
    const sorted = Array.from(futureSeqs).sort((a, b) => a - b);
    const excess = sorted.length - MAX_FUTURE_SEQS;
    for (let i = 0; i < excess; i += 1) {
      futureSeqs.delete(sorted[i]);
    }
  }
  return current;
}

function getNextMonotonicTimestampMs(itemsById: Record<string, TranscriptItem>): number {
  let maxTimestampMs = 0;
  for (const item of Object.values(itemsById)) {
    if (item.timestampMs > maxTimestampMs) {
      maxTimestampMs = item.timestampMs;
    }
  }
  const now = Date.now();
  return now > maxTimestampMs ? now : maxTimestampMs + 1;
}

export const useTranscriptStore = create<TranscriptStore>()(
  devtools(
    subscribeWithSelector((set, get) => {
      const seenEventIdSet = new Set<string>();
      const futureSeqs = new Set<number>();
      const placeholderItemIds = new Set<string>();
      const preOptimisticTextByItemId = new Map<string, string>();

      function applySnapshot(
        state: TranscriptState,
        payload: TranscriptSnapshotPayload,
        eventSeq: number,
        nextSeenEventIds: string[],
      ): Partial<TranscriptState> {
        placeholderItemIds.clear();
        preOptimisticTextByItemId.clear();

        const nextItemsById: Record<string, TranscriptItem> = {};
        const nextClientTempIdMap: Record<string, string> = {};
        let nextInterruptedTurnIds: string[] = [];

        for (const item of payload.items) {
          const existing = nextItemsById[item.itemId];
          if (!existing || item.revision > existing.revision) {
            nextItemsById[item.itemId] = item;
          }
          if (item.clientTempId) {
            nextClientTempIdMap[item.clientTempId] = item.itemId;
          }
          if (item.status === 'interrupted') {
            nextInterruptedTurnIds = appendUniqueBounded(
              nextInterruptedTurnIds,
              item.turnId,
              MAX_INTERRUPTED_TURN_IDS,
            );
          }
        }

        let nextContiguousSeq = Math.max(state.lastContiguousSeq, payload.snapshotAtSeq);
        for (const seq of futureSeqs) {
          if (seq <= nextContiguousSeq) {
            futureSeqs.delete(seq);
          }
        }
        nextContiguousSeq = advanceContiguousSeq(nextContiguousSeq, eventSeq, futureSeqs);

        return {
          itemsById: nextItemsById,
          orderedIds: sortItemIds(nextItemsById),
          seenEventIds: nextSeenEventIds,
          lastContiguousSeq: nextContiguousSeq,
          clientTempIdMap: nextClientTempIdMap,
          interruptedTurnIds: nextInterruptedTurnIds,
        };
      }

      function applyUpsert(
        state: TranscriptState,
        payload: TranscriptItemUpsertPayload,
        eventSeq: number,
        nextSeenEventIds: string[],
        nextContiguousSeq: number,
      ): Partial<TranscriptState> {
        const mappedExistingId = payload.clientTempId
          ? state.clientTempIdMap[payload.clientTempId]
          : undefined;
        const optimisticItem =
          payload.clientTempId && !mappedExistingId
            ? state.itemsById[payload.clientTempId]
            : undefined;
        const existing =
          state.itemsById[payload.itemId] ??
          (mappedExistingId ? state.itemsById[mappedExistingId] : undefined) ??
          optimisticItem;

        const isPlaceholder = placeholderItemIds.has(payload.itemId);
        const isOptimisticReconciliation = existing?.status === 'optimistic' || existing?.status === 'failed';
        const turnAlreadyInterrupted = state.interruptedTurnIds.includes(payload.turnId);
        const isLiveHypothesisStatus =
          payload.status === 'streaming' || payload.status === 'interim';

        // Ignore stale live updates once this item or turn was interrupted.
        if (
          isLiveHypothesisStatus &&
          (existing?.status === 'interrupted' || turnAlreadyInterrupted)
        ) {
          return {
            seenEventIds: nextSeenEventIds,
            lastContiguousSeq: nextContiguousSeq,
          };
        }

        if (
          existing &&
          !isPlaceholder &&
          !isOptimisticReconciliation &&
          payload.revision <= existing.revision
        ) {
          return {
            seenEventIds: nextSeenEventIds,
            lastContiguousSeq: nextContiguousSeq,
          };
        }

        if (isPlaceholder) {
          placeholderItemIds.delete(payload.itemId);
        }

        if (payload.status === 'final' || payload.status === 'interrupted') {
          preOptimisticTextByItemId.delete(payload.itemId);
        }

        const nextItemsById: Record<string, TranscriptItem> = { ...state.itemsById };
        let nextClientTempIdMap = state.clientTempIdMap;

        if (
          payload.clientTempId &&
          optimisticItem &&
          payload.clientTempId !== payload.itemId
        ) {
          delete nextItemsById[payload.clientTempId];
        }

        if (payload.clientTempId && state.clientTempIdMap[payload.clientTempId] !== payload.itemId) {
          nextClientTempIdMap = {
            ...state.clientTempIdMap,
            [payload.clientTempId]: payload.itemId,
          };
        }

        const preservedSeq =
          existing && existing.seq > 0 && !isOptimisticReconciliation
            ? existing.seq
            : eventSeq;

        const clientTempId = payload.clientTempId ?? existing?.clientTempId;
        const sttConfidence = payload.sttConfidence ?? existing?.sttConfidence;

        const nextItem: TranscriptItem = {
          itemId: payload.itemId,
          turnId: payload.turnId,
          ...(clientTempId !== undefined ? { clientTempId } : {}),
          seq: preservedSeq,
          revision: payload.revision,
          timestampMs: payload.timestampMs,
          role: payload.role,
          modality: payload.modality,
          status: payload.status,
          text: payload.text,
          ...(payload.status === 'interrupted' && existing?.interruptedAtChar !== undefined
            ? { interruptedAtChar: existing.interruptedAtChar }
            : {}),
          ...(payload.status === 'interrupted' && existing?.interruptedAtAudioMs !== undefined
            ? { interruptedAtAudioMs: existing.interruptedAtAudioMs }
            : {}),
          ...(payload.status === 'interrupted' && existing?.interruptionReason !== undefined
            ? { interruptionReason: existing.interruptionReason }
            : {}),
          toolCalls: existing ? existing.toolCalls : [],
          attachments: existing ? existing.attachments : [],
          ...(sttConfidence !== undefined ? { sttConfidence } : {}),
        };

        nextItemsById[payload.itemId] = nextItem;

        const sortedIds = sortItemIds(nextItemsById);
        const nextOrderedIds = arraysEqual(sortedIds, state.orderedIds)
          ? state.orderedIds
          : sortedIds;

        const nextInterruptedTurnIds =
          payload.status === 'interrupted'
            ? appendUniqueBounded(
                state.interruptedTurnIds,
                payload.turnId,
                MAX_INTERRUPTED_TURN_IDS,
              )
            : state.interruptedTurnIds;

        return {
          itemsById: nextItemsById,
          orderedIds: nextOrderedIds,
          seenEventIds: nextSeenEventIds,
          lastContiguousSeq: nextContiguousSeq,
          clientTempIdMap: nextClientTempIdMap,
          interruptedTurnIds: nextInterruptedTurnIds,
        };
      }

      function applyDelta(
        state: TranscriptState,
        payload: TranscriptItemDeltaPayload,
        eventSeq: number,
        sentAtMs: number,
        nextSeenEventIds: string[],
        nextContiguousSeq: number,
      ): Partial<TranscriptState> {
        const metaOnlyUpdate: Partial<TranscriptState> = {
          seenEventIds: nextSeenEventIds,
          lastContiguousSeq: nextContiguousSeq,
        };

        if (state.interruptedTurnIds.includes(payload.turnId)) {
          return metaOnlyUpdate;
        }

        const current = state.itemsById[payload.itemId];
        if (!current) {
          if (payload.offsetChar !== 0) {
            return metaOnlyUpdate;
          }
          const created: TranscriptItem = {
            itemId: payload.itemId,
            turnId: payload.turnId,
            seq: eventSeq,
            revision: payload.revision,
            timestampMs: sentAtMs,
            role: 'assistant',
            modality: 'voice',
            status: 'streaming',
            text: payload.deltaText,
            toolCalls: [],
            attachments: [],
          };
          const nextItemsById = { ...state.itemsById, [payload.itemId]: created };
          return {
            itemsById: nextItemsById,
            orderedIds: sortItemIds(nextItemsById),
            seenEventIds: nextSeenEventIds,
            lastContiguousSeq: nextContiguousSeq,
          };
        }

        if (
          current.status === 'final' ||
          current.status === 'interrupted' ||
          current.status === 'failed'
        ) {
          return metaOnlyUpdate;
        }

        const isPlaceholder = placeholderItemIds.has(payload.itemId);
        if (!isPlaceholder && payload.revision < current.revision) {
          return metaOnlyUpdate;
        }

        const currentLen = current.text.length;
        let appendedText: string | null = null;

        if (payload.offsetChar === currentLen) {
          appendedText = payload.deltaText;
        } else if (payload.offsetChar < currentLen) {
          const deltaEnd = payload.offsetChar + payload.deltaText.length;
          if (deltaEnd <= currentLen) {
            // Exact duplicate or already-applied range.
            return metaOnlyUpdate;
          }
          const overlapLen = currentLen - payload.offsetChar;
          if (
            current.text.slice(payload.offsetChar) === payload.deltaText.slice(0, overlapLen)
          ) {
            appendedText = payload.deltaText.slice(overlapLen);
          } else {
            return metaOnlyUpdate;
          }
        } else {
          // Out-of-order future delta (gap before offsetChar): never corrupt text.
          return metaOnlyUpdate;
        }

        if (isPlaceholder) {
          placeholderItemIds.delete(payload.itemId);
        }

        const updated: TranscriptItem = {
          ...current,
          revision: payload.revision,
          text: `${current.text}${appendedText}`,
        };

        return {
          itemsById: { ...state.itemsById, [payload.itemId]: updated },
          seenEventIds: nextSeenEventIds,
          lastContiguousSeq: nextContiguousSeq,
        };
      }

      function applyInterrupted(
        state: TranscriptState,
        payload: TranscriptItemInterruptedPayload,
        eventSeq: number,
        sentAtMs: number,
        nextSeenEventIds: string[],
        nextContiguousSeq: number,
      ): Partial<TranscriptState> {
        const nextInterruptedTurnIds = appendUniqueBounded(
          state.interruptedTurnIds,
          payload.turnId,
          MAX_INTERRUPTED_TURN_IDS,
        );
        const current = state.itemsById[payload.itemId];

        if (!current) {
          const text = payload.truncatedText ?? '';
          const created: TranscriptItem = {
            itemId: payload.itemId,
            turnId: payload.turnId,
            seq: eventSeq,
            revision: payload.revision,
            timestampMs: sentAtMs,
            role: 'assistant',
            modality: 'voice',
            status: 'interrupted',
            text,
            interruptedAtChar: payload.interruptedAtChar,
            ...(payload.interruptedAtAudioMs !== undefined
              ? { interruptedAtAudioMs: payload.interruptedAtAudioMs }
              : {}),
            interruptionReason: payload.reason,
            toolCalls: [],
            attachments: [],
          };
          const nextItemsById = { ...state.itemsById, [payload.itemId]: created };
          return {
            itemsById: nextItemsById,
            orderedIds: sortItemIds(nextItemsById),
            seenEventIds: nextSeenEventIds,
            lastContiguousSeq: nextContiguousSeq,
            interruptedTurnIds: nextInterruptedTurnIds,
          };
        }

        const isPlaceholder = placeholderItemIds.has(payload.itemId);
        if (!isPlaceholder && payload.revision < current.revision) {
          return {
            seenEventIds: nextSeenEventIds,
            lastContiguousSeq: nextContiguousSeq,
            interruptedTurnIds: nextInterruptedTurnIds,
          };
        }

        if (isPlaceholder) {
          placeholderItemIds.delete(payload.itemId);
        }

        const preOptimisticText = preOptimisticTextByItemId.get(payload.itemId) ?? current.text;
        preOptimisticTextByItemId.delete(payload.itemId);

        const nextText =
          payload.truncatedText !== undefined
            ? payload.truncatedText
            : preOptimisticText.slice(0, Math.max(0, payload.interruptedAtChar));

        const interruptedAtAudioMs =
          payload.interruptedAtAudioMs ?? current.interruptedAtAudioMs;

        const updated: TranscriptItem = {
          ...current,
          revision: payload.revision,
          status: 'interrupted',
          text: nextText,
          interruptedAtChar: payload.interruptedAtChar,
          ...(interruptedAtAudioMs !== undefined ? { interruptedAtAudioMs } : {}),
          interruptionReason: payload.reason,
        };

        return {
          itemsById: { ...state.itemsById, [payload.itemId]: updated },
          seenEventIds: nextSeenEventIds,
          lastContiguousSeq: nextContiguousSeq,
          interruptedTurnIds: nextInterruptedTurnIds,
        };
      }

      function applyToolCallUpsert(
        state: TranscriptState,
        itemId: string,
        turnId: string,
        toolCall: ToolCallBadge,
        eventSeq: number,
        sentAtMs: number,
        nextSeenEventIds: string[],
        nextContiguousSeq: number,
      ): Partial<TranscriptState> {
        const current = state.itemsById[itemId];
        if (!current) {
          placeholderItemIds.add(itemId);
          const created: TranscriptItem = {
            itemId,
            turnId,
            seq: eventSeq,
            revision: 0,
            timestampMs: sentAtMs,
            role: 'assistant',
            modality: 'multimodal',
            status: 'streaming',
            text: '',
            toolCalls: [toolCall],
            attachments: [],
          };
          const nextItemsById = { ...state.itemsById, [itemId]: created };
          return {
            itemsById: nextItemsById,
            orderedIds: sortItemIds(nextItemsById),
            seenEventIds: nextSeenEventIds,
            lastContiguousSeq: nextContiguousSeq,
          };
        }

        const updated: TranscriptItem = {
          ...current,
          toolCalls: upsertToolCallList(current.toolCalls, toolCall),
        };

        return {
          itemsById: { ...state.itemsById, [itemId]: updated },
          seenEventIds: nextSeenEventIds,
          lastContiguousSeq: nextContiguousSeq,
        };
      }

      function applyAttachmentAdded(
        state: TranscriptState,
        itemId: string,
        turnId: string,
        attachment: VisualAttachmentRef,
        eventSeq: number,
        sentAtMs: number,
        nextSeenEventIds: string[],
        nextContiguousSeq: number,
      ): Partial<TranscriptState> {
        const current = state.itemsById[itemId];
        if (!current) {
          placeholderItemIds.add(itemId);
          const created: TranscriptItem = {
            itemId,
            turnId,
            seq: eventSeq,
            revision: 0,
            timestampMs: sentAtMs,
            role: 'assistant',
            modality: 'multimodal',
            status: 'streaming',
            text: '',
            toolCalls: [],
            attachments: [attachment],
          };
          const nextItemsById = { ...state.itemsById, [itemId]: created };
          return {
            itemsById: nextItemsById,
            orderedIds: sortItemIds(nextItemsById),
            seenEventIds: nextSeenEventIds,
            lastContiguousSeq: nextContiguousSeq,
          };
        }

        const updated: TranscriptItem = {
          ...current,
          attachments: upsertAttachmentList(current.attachments, attachment),
        };

        return {
          itemsById: { ...state.itemsById, [itemId]: updated },
          seenEventIds: nextSeenEventIds,
          lastContiguousSeq: nextContiguousSeq,
        };
      }

      return {
        ...INITIAL_TRANSCRIPT_STATE,

        addOptimisticTextMessage: (input) => {
          const state = get();
          const alreadyMappedId = state.clientTempIdMap[input.clientTempId];
          if (alreadyMappedId && state.itemsById[alreadyMappedId]) {
            return state.itemsById[alreadyMappedId];
          }

          const existingOptimistic = state.itemsById[input.clientTempId];
          if (existingOptimistic && existingOptimistic.status === 'optimistic') {
            return existingOptimistic;
          }

          const timestampMs =
            input.timestampMs ?? getNextMonotonicTimestampMs(state.itemsById);
          const optimisticItem: TranscriptItem = {
            itemId: input.clientTempId,
            turnId: input.turnId ?? `pending:${input.clientTempId}`,
            clientTempId: input.clientTempId,
            seq: 0,
            revision: 0,
            timestampMs,
            role: 'user',
            modality: input.attachment ? 'multimodal' : 'text',
            status: 'optimistic',
            text: input.text,
            toolCalls: [],
            attachments: input.attachment ? [input.attachment] : [],
          };

          set(
            (prev) => {
              const nextItemsById = {
                ...prev.itemsById,
                [optimisticItem.itemId]: optimisticItem,
              };
              return {
                itemsById: nextItemsById,
                orderedIds: sortItemIds(nextItemsById),
              };
            },
            false,
            'transcript/addOptimisticTextMessage',
          );

          return optimisticItem;
        },

        markOptimisticFailed: (clientTempId) => {
          set(
            (state) => {
              const targetId = state.clientTempIdMap[clientTempId] ?? clientTempId;
              const current = state.itemsById[targetId];
              if (!current || current.status !== 'optimistic') {
                return state;
              }
              return {
                itemsById: {
                  ...state.itemsById,
                  [targetId]: {
                    ...current,
                    status: 'failed',
                  },
                },
              };
            },
            false,
            'transcript/markOptimisticFailed',
          );
        },

        applyWireEvent: (event) => {
          set(
            (state) => {
              const nextSeenEventIds = recordSeenEventId(
                event.eventId,
                state.seenEventIds,
                seenEventIdSet,
              );
              if (!nextSeenEventIds) {
                return state;
              }

              if (event.type === 'transcript.snapshot') {
                return applySnapshot(state, event.payload, event.seq, nextSeenEventIds);
              }

              const nextContiguousSeq = advanceContiguousSeq(
                state.lastContiguousSeq,
                event.seq,
                futureSeqs,
              );

              switch (event.type) {
                case 'transcript.item.upsert':
                  return applyUpsert(
                    state,
                    event.payload,
                    event.seq,
                    nextSeenEventIds,
                    nextContiguousSeq,
                  );
                case 'transcript.item.delta':
                  return applyDelta(
                    state,
                    event.payload,
                    event.seq,
                    event.sentAtMs,
                    nextSeenEventIds,
                    nextContiguousSeq,
                  );
                case 'transcript.item.interrupted':
                  return applyInterrupted(
                    state,
                    event.payload,
                    event.seq,
                    event.sentAtMs,
                    nextSeenEventIds,
                    nextContiguousSeq,
                  );
                case 'transcript.tool_call.upsert':
                  return applyToolCallUpsert(
                    state,
                    event.payload.itemId,
                    event.payload.turnId,
                    event.payload.toolCall,
                    event.seq,
                    event.sentAtMs,
                    nextSeenEventIds,
                    nextContiguousSeq,
                  );
                case 'transcript.attachment.added':
                  return applyAttachmentAdded(
                    state,
                    event.payload.itemId,
                    event.payload.turnId,
                    event.payload.attachment,
                    event.seq,
                    event.sentAtMs,
                    nextSeenEventIds,
                    nextContiguousSeq,
                  );
              }
            },
            false,
            `transcript/${event.type}`,
          );
        },

        markItemInterruptedOptimistic: (itemId, interruptedAtChar, reason) => {
          set(
            (state) => {
              const current = state.itemsById[itemId];
              if (!current) {
                return state;
              }
              if (current.status !== 'streaming' && current.status !== 'interim') {
                return state;
              }

              if (!preOptimisticTextByItemId.has(itemId)) {
                preOptimisticTextByItemId.set(itemId, current.text);
              }

              const clampedChar = Math.max(0, Math.min(interruptedAtChar, current.text.length));
              const nextInterruptedTurnIds = appendUniqueBounded(
                state.interruptedTurnIds,
                current.turnId,
                MAX_INTERRUPTED_TURN_IDS,
              );

              return {
                itemsById: {
                  ...state.itemsById,
                  [itemId]: {
                    ...current,
                    status: 'interrupted',
                    text: current.text.slice(0, clampedChar),
                    interruptedAtChar: clampedChar,
                    interruptionReason: reason,
                  },
                },
                interruptedTurnIds: nextInterruptedTurnIds,
              };
            },
            false,
            'transcript/markItemInterruptedOptimistic',
          );
        },

        finalizeActiveInterimOnConnectionLost: () => {
          set(
            (state) => {
              let changed = false;
              const nextItemsById: Record<string, TranscriptItem> = { ...state.itemsById };
              let nextInterruptedTurnIds = state.interruptedTurnIds;

              for (const [id, item] of Object.entries(state.itemsById)) {
                if (item.status === 'interim' || item.status === 'streaming') {
                  changed = true;
                  preOptimisticTextByItemId.delete(id);
                  nextItemsById[id] = {
                    ...item,
                    status: 'interrupted',
                    interruptedAtChar: item.text.length,
                    interruptionReason: 'connection_lost',
                  };
                  nextInterruptedTurnIds = appendUniqueBounded(
                    nextInterruptedTurnIds,
                    item.turnId,
                    MAX_INTERRUPTED_TURN_IDS,
                  );
                }
              }

              if (!changed) {
                return state;
              }

              return {
                itemsById: nextItemsById,
                interruptedTurnIds: nextInterruptedTurnIds,
              };
            },
            false,
            'transcript/finalizeActiveInterimOnConnectionLost',
          );
        },

        resetTranscript: () => {
          seenEventIdSet.clear();
          futureSeqs.clear();
          placeholderItemIds.clear();
          preOptimisticTextByItemId.clear();
          set(
            {
              itemsById: {},
              orderedIds: [],
              seenEventIds: [],
              lastContiguousSeq: 0,
              clientTempIdMap: {},
              interruptedTurnIds: [],
            },
            false,
            'transcript/resetTranscript',
          );
        },
      };
    }),
    { name: 'bonko-transcript-store' },
  ),
);
