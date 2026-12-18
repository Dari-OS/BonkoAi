import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION } from '@/contracts/protocol';
import type { TranscriptItem, TranscriptWireEvent } from '@/contracts/transcript';
import {
  TRANSCRIPT_SEEN_EVENT_BUFFER_SIZE,
  useTranscriptStore,
} from '@/stores/transcriptStore';

function makeEnvelope<TType extends TranscriptWireEvent['type']>(
  type: TType,
  payload: Extract<TranscriptWireEvent, { type: TType }>['payload'],
  overrides?: { eventId?: string; seq?: number; sentAtMs?: number; sessionId?: string },
): Extract<TranscriptWireEvent, { type: TType }> {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: overrides?.sessionId ?? 'sess-test-1',
    eventId: overrides?.eventId ?? `evt-${Math.random().toString(36).slice(2)}`,
    seq: overrides?.seq ?? 1,
    sentAtMs: overrides?.sentAtMs ?? 1775037600000,
    type,
    payload,
  } as Extract<TranscriptWireEvent, { type: TType }>;
}

describe('transcriptStore', () => {
  beforeEach(() => {
    useTranscriptStore.getState().resetTranscript();
  });

  it('adds optimistic text messages, marks failures, and reconciles via clientTempId seamlessly', () => {
    const store = useTranscriptStore.getState();

    const optimistic = store.addOptimisticTextMessage({
      clientTempId: 'temp-1',
      text: 'Ich möchte ein IT-Gewerbe anmelden.',
      timestampMs: 1000,
      attachment: {
        attachmentId: 'att-opt-1',
        source: 'screen',
        capturedAtMs: 999,
        width: 1280,
        height: 720,
      },
    });

    expect(optimistic.status).toBe('optimistic');
    expect(optimistic.modality).toBe('multimodal');
    expect(useTranscriptStore.getState().orderedIds).toEqual(['temp-1']);
    expect(useTranscriptStore.getState().itemsById['temp-1']?.attachments).toHaveLength(1);

    store.markOptimisticFailed('temp-1');
    expect(useTranscriptStore.getState().itemsById['temp-1']?.status).toBe('failed');

    // Reconciling via server upsert replaces temp-1 key with server itemId and preserves attachments
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'srv-item-1',
          turnId: 'turn-user-1',
          clientTempId: 'temp-1',
          revision: 1,
          timestampMs: 1005,
          role: 'user',
          modality: 'multimodal',
          status: 'final',
          text: 'Ich möchte ein IT-Gewerbe anmelden.',
        },
        { eventId: 'evt-1', seq: 1 },
      ),
    );

    const state = useTranscriptStore.getState();
    expect(state.itemsById['temp-1']).toBeUndefined();
    expect(state.itemsById['srv-item-1']).toBeDefined();
    expect(state.itemsById['srv-item-1']?.status).toBe('final');
    expect(state.itemsById['srv-item-1']?.clientTempId).toBe('temp-1');
    expect(state.itemsById['srv-item-1']?.attachments).toHaveLength(1);
    expect(state.orderedIds).toEqual(['srv-item-1']);
    expect(state.clientTempIdMap['temp-1']).toBe('srv-item-1');
    expect(state.lastContiguousSeq).toBe(1);

    // Calling markOptimisticFailed after server reconciliation must not overwrite final status
    store.markOptimisticFailed('temp-1');
    expect(useTranscriptStore.getState().itemsById['srv-item-1']?.status).toBe('final');
  });

  it('deduplicates repeated eventIds and keeps a bounded 2,000-entry ring buffer', () => {
    const store = useTranscriptStore.getState();

    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'item-1',
          turnId: 'turn-1',
          revision: 1,
          timestampMs: 1000,
          role: 'assistant',
          modality: 'voice',
          status: 'streaming',
          text: 'Hallo',
        },
        { eventId: 'evt-dup', seq: 1 },
      ),
    );

    // Replay same eventId even with different payload/seq -> completely ignored
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.delta',
        {
          itemId: 'item-1',
          turnId: 'turn-1',
          revision: 2,
          offsetChar: 5,
          deltaText: ' DOPPELT',
        },
        { eventId: 'evt-dup', seq: 2 },
      ),
    );

    expect(useTranscriptStore.getState().itemsById['item-1']?.text).toBe('Hallo');
    expect(useTranscriptStore.getState().lastContiguousSeq).toBe(1);

    // Fill ring buffer beyond 2,000 entries
    for (let i = 2; i <= TRANSCRIPT_SEEN_EVENT_BUFFER_SIZE + 5; i += 1) {
      store.applyWireEvent(
        makeEnvelope(
          'transcript.item.delta',
          {
            itemId: 'item-1',
            turnId: 'turn-1',
            revision: i,
            offsetChar: useTranscriptStore.getState().itemsById['item-1']!.text.length,
            deltaText: '',
          },
          { eventId: `evt-ring-${i}`, seq: i },
        ),
      );
    }

    const state = useTranscriptStore.getState();
    expect(state.seenEventIds).toHaveLength(TRANSCRIPT_SEEN_EVENT_BUFFER_SIZE);
    expect(state.lastContiguousSeq).toBe(TRANSCRIPT_SEEN_EVENT_BUFFER_SIZE + 5);
    // Oldest entries (evt-dup and first 4 evt-ring-*) were evicted
    expect(state.seenEventIds).not.toContain('evt-dup');
    expect(state.seenEventIds).toContain(`evt-ring-${TRANSCRIPT_SEEN_EVENT_BUFFER_SIZE + 5}`);

    // Recent entry inside buffer is still deduplicated in O(1)
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'item-should-ignore',
          turnId: 'turn-x',
          revision: 1,
          timestampMs: 9999,
          role: 'assistant',
          modality: 'text',
          status: 'final',
          text: 'Ignored duplicate',
        },
        { eventId: `evt-ring-${TRANSCRIPT_SEEN_EVENT_BUFFER_SIZE + 5}`, seq: 9999 },
      ),
    );
    expect(useTranscriptStore.getState().itemsById['item-should-ignore']).toBeUndefined();
  });

  it('tracks lastContiguousSeq accurately when wire events arrive out of order', () => {
    const store = useTranscriptStore.getState();

    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'item-1',
          turnId: 'turn-1',
          revision: 1,
          timestampMs: 1000,
          role: 'assistant',
          modality: 'text',
          status: 'streaming',
          text: 'A',
        },
        { eventId: 'e-1', seq: 1 },
      ),
    );
    expect(useTranscriptStore.getState().lastContiguousSeq).toBe(1);

    // seq 3 arrives before seq 2 -> lastContiguousSeq stays 1
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'item-3',
          turnId: 'turn-3',
          revision: 1,
          timestampMs: 3000,
          role: 'assistant',
          modality: 'text',
          status: 'final',
          text: 'C',
        },
        { eventId: 'e-3', seq: 3 },
      ),
    );
    expect(useTranscriptStore.getState().lastContiguousSeq).toBe(1);

    // seq 2 arrives -> catches up through 3
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'item-2',
          turnId: 'turn-2',
          revision: 1,
          timestampMs: 2000,
          role: 'user',
          modality: 'text',
          status: 'final',
          text: 'B',
        },
        { eventId: 'e-2', seq: 2 },
      ),
    );
    expect(useTranscriptStore.getState().lastContiguousSeq).toBe(3);
    expect(useTranscriptStore.getState().orderedIds).toEqual(['item-1', 'item-2', 'item-3']);
  });

  it('enforces monotonic revision guard on transcript.item.upsert and preserves orderedIds stability', () => {
    const store = useTranscriptStore.getState();
    const orderedIdsSpy = vi.fn();
    const unsub = useTranscriptStore.subscribe((s) => s.orderedIds, orderedIdsSpy);

    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'item-1',
          turnId: 'turn-1',
          revision: 3,
          timestampMs: 1000,
          role: 'assistant',
          modality: 'voice',
          status: 'final',
          text: 'Aktueller Text',
        },
        { eventId: 'e-1', seq: 1 },
      ),
    );
    expect(orderedIdsSpy).toHaveBeenCalledTimes(1);

    // Stale lower or equal revision must be rejected
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'item-1',
          turnId: 'turn-1',
          revision: 2,
          timestampMs: 1000,
          role: 'assistant',
          modality: 'voice',
          status: 'streaming',
          text: 'Veralteter Entwurf',
        },
        { eventId: 'e-2', seq: 2 },
      ),
    );

    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'item-1',
          turnId: 'turn-1',
          revision: 3,
          timestampMs: 1000,
          role: 'assistant',
          modality: 'voice',
          status: 'streaming',
          text: 'Gleiche Revision',
        },
        { eventId: 'e-3', seq: 3 },
      ),
    );

    expect(useTranscriptStore.getState().itemsById['item-1']?.text).toBe('Aktueller Text');
    expect(useTranscriptStore.getState().itemsById['item-1']?.status).toBe('final');
    expect(orderedIdsSpy).toHaveBeenCalledTimes(1);
    unsub();
  });

  it('guards transcript.item.delta with revision and offsetChar checks without corrupting text', () => {
    const store = useTranscriptStore.getState();

    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'item-stream',
          turnId: 'turn-1',
          revision: 2,
          timestampMs: 1000,
          role: 'assistant',
          modality: 'voice',
          status: 'streaming',
          text: 'Hallo',
        },
        { eventId: 'e-1', seq: 1 },
      ),
    );

    const orderedIdsBefore = useTranscriptStore.getState().orderedIds;

    // 1. Out-of-order delta with future offsetChar (> length 5) -> ignored, revision stays 2
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.delta',
        {
          itemId: 'item-stream',
          turnId: 'turn-1',
          revision: 3,
          offsetChar: 10,
          deltaText: 'Kaputt',
        },
        { eventId: 'e-2', seq: 2 },
      ),
    );
    expect(useTranscriptStore.getState().itemsById['item-stream']?.text).toBe('Hallo');
    expect(useTranscriptStore.getState().itemsById['item-stream']?.revision).toBe(2);

    // 2. Duplicate earlier offsetChar -> ignored
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.delta',
        {
          itemId: 'item-stream',
          turnId: 'turn-1',
          revision: 3,
          offsetChar: 0,
          deltaText: 'Hallo',
        },
        { eventId: 'e-3', seq: 3 },
      ),
    );
    expect(useTranscriptStore.getState().itemsById['item-stream']?.text).toBe('Hallo');

    // 3. Stale revision (< 2) even at valid offsetChar -> ignored
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.delta',
        {
          itemId: 'item-stream',
          turnId: 'turn-1',
          revision: 1,
          offsetChar: 5,
          deltaText: ' Alt',
        },
        { eventId: 'e-4', seq: 4 },
      ),
    );
    expect(useTranscriptStore.getState().itemsById['item-stream']?.text).toBe('Hallo');

    // 4. Valid contiguous delta at offsetChar 5 -> appends cleanly & preserves orderedIds ref
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.delta',
        {
          itemId: 'item-stream',
          turnId: 'turn-1',
          revision: 3,
          offsetChar: 5,
          deltaText: ', Gruender',
        },
        { eventId: 'e-5', seq: 5 },
      ),
    );
    expect(useTranscriptStore.getState().itemsById['item-stream']?.text).toBe('Hallo, Gruender');
    expect(useTranscriptStore.getState().itemsById['item-stream']?.revision).toBe(3);
    expect(useTranscriptStore.getState().orderedIds).toBe(orderedIdsBefore);

    // 5. Partial overlapping delta with matching prefix -> cleanly appends only missing suffix
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.delta',
        {
          itemId: 'item-stream',
          turnId: 'turn-1',
          revision: 4,
          offsetChar: 12,
          deltaText: 'der!',
        },
        { eventId: 'e-6', seq: 6 },
      ),
    );
    expect(useTranscriptStore.getState().itemsById['item-stream']?.text).toBe('Hallo, Gruender!');
  });

  it('handles optimistic barge-in interruption, blocks stale deltas, and reconciles authoritative truncatedText', () => {
    const store = useTranscriptStore.getState();

    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'ai-1',
          turnId: 'turn-ai-1',
          revision: 2,
          timestampMs: 2000,
          role: 'assistant',
          modality: 'voice',
          status: 'streaming',
          text: 'Bei einem freien Gewerbe duerfen Sie sofort starten.',
        },
        { eventId: 'e-1', seq: 1 },
      ),
    );

    // Optimistic client barge-in (< 16 ms)
    store.markItemInterruptedOptimistic('ai-1', 24, 'user_barge_in');
    let item = useTranscriptStore.getState().itemsById['ai-1']!;
    expect(item.status).toBe('interrupted');
    expect(item.text).toBe('Bei einem freien Gewerbe');
    expect(item.interruptedAtChar).toBe(24);
    expect(item.interruptionReason).toBe('user_barge_in');
    expect(useTranscriptStore.getState().interruptedTurnIds).toContain('turn-ai-1');

    // Late in-flight delta or streaming upsert for interrupted turn is ignored
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.delta',
        {
          itemId: 'ai-1',
          turnId: 'turn-ai-1',
          revision: 3,
          offsetChar: 24,
          deltaText: ' ZOMBIE_TEXT',
        },
        { eventId: 'e-2', seq: 2 },
      ),
    );
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'ai-1',
          turnId: 'turn-ai-1',
          revision: 4,
          timestampMs: 2000,
          role: 'assistant',
          modality: 'voice',
          status: 'streaming',
          text: 'SHOULD NOT REVIVE',
        },
        { eventId: 'e-3', seq: 3 },
      ),
    );
    expect(useTranscriptStore.getState().itemsById['ai-1']?.text).toBe('Bei einem freien Gewerbe');

    // Authoritative server transcript.item.interrupted reconciles exact spoken boundary
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.interrupted',
        {
          itemId: 'ai-1',
          turnId: 'turn-ai-1',
          revision: 5,
          interruptedAtChar: 32,
          interruptedAtAudioMs: 1450,
          reason: 'user_barge_in',
          truncatedText: 'Bei einem freien Gewerbe duerfen',
        },
        { eventId: 'e-4', seq: 4 },
      ),
    );

    item = useTranscriptStore.getState().itemsById['ai-1']!;
    expect(item.status).toBe('interrupted');
    expect(item.text).toBe('Bei einem freien Gewerbe duerfen');
    expect(item.interruptedAtChar).toBe(32);
    expect(item.interruptedAtAudioMs).toBe(1450);
    expect(item.revision).toBe(5);
  });

  it('recovers non-lossy truncated text when server interruption omits truncatedText and ignores orphan deltas with offsetChar > 0', () => {
    const store = useTranscriptStore.getState();

    // Orphan delta with offsetChar > 0 is ignored
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.delta',
        {
          itemId: 'orphan-1',
          turnId: 'turn-orphan',
          revision: 1,
          offsetChar: 4,
          deltaText: 'kaputt',
        },
        { eventId: 'e-orphan', seq: 1 },
      ),
    );
    expect(useTranscriptStore.getState().itemsById['orphan-1']).toBeUndefined();

    // Delta starting at offsetChar 0 creates streaming item cleanly
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.delta',
        {
          itemId: 'ai-2',
          turnId: 'turn-ai-2',
          revision: 1,
          offsetChar: 0,
          deltaText: 'Die Kleinunternehmergrenze betraegt 55.000 Euro.',
        },
        { eventId: 'e-create', seq: 2 },
      ),
    );

    // Local barge-in slices aggressively at 10 chars, then server sends interruptedAtChar 25 without truncatedText
    store.markItemInterruptedOptimistic('ai-2', 10, 'manual_stop');
    expect(useTranscriptStore.getState().itemsById['ai-2']?.text).toBe('Die Kleinu');

    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.interrupted',
        {
          itemId: 'ai-2',
          turnId: 'turn-ai-2',
          revision: 2,
          interruptedAtChar: 25,
          reason: 'manual_stop',
        },
        { eventId: 'e-int', seq: 3 },
      ),
    );

    expect(useTranscriptStore.getState().itemsById['ai-2']?.text).toBe(
      'Die Kleinunternehmergrenz',
    );
    expect(useTranscriptStore.getState().itemsById['ai-2']?.interruptedAtChar).toBe(25);
  });

  it('appends optimistic messages monotonically even when server timestamps are ahead of client clock', () => {
    const store = useTranscriptStore.getState();

    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'srv-future',
          turnId: 'turn-1',
          revision: 1,
          timestampMs: Date.now() + 60_000,
          role: 'assistant',
          modality: 'text',
          status: 'final',
          text: 'Willkommen!',
        },
        { eventId: 'e-1', seq: 1 },
      ),
    );

    store.addOptimisticTextMessage({
      clientTempId: 'temp-after',
      text: 'Danke!',
    });

    expect(useTranscriptStore.getState().orderedIds).toEqual(['srv-future', 'temp-after']);
  });

  it('upserts tool calls and attachments even when arriving before or after item upsert', () => {
    const store = useTranscriptStore.getState();

    // Tool call arrives before item upsert
    store.applyWireEvent(
      makeEnvelope(
        'transcript.tool_call.upsert',
        {
          itemId: 'ai-tc-1',
          turnId: 'turn-tc-1',
          toolCall: {
            toolCallId: 'tc-1',
            toolName: 'update_workflow_facts',
            status: 'running',
            startedAtMs: 1000,
            affectedStepIds: ['gewerbeanmeldung_gisa'],
          },
        },
        { eventId: 'e-1', seq: 1 },
      ),
    );

    expect(useTranscriptStore.getState().itemsById['ai-tc-1']?.toolCalls).toHaveLength(1);

    // Real item upsert arrives even with revision 0 -> hydrates text while keeping toolCalls
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'ai-tc-1',
          turnId: 'turn-tc-1',
          revision: 0,
          timestampMs: 1010,
          role: 'assistant',
          modality: 'multimodal',
          status: 'streaming',
          text: 'Ich pruefe das GISA-Gewerbe.',
        },
        { eventId: 'e-2', seq: 2 },
      ),
    );

    // Update same toolCallId to succeeded + add attachment
    store.applyWireEvent(
      makeEnvelope(
        'transcript.tool_call.upsert',
        {
          itemId: 'ai-tc-1',
          turnId: 'turn-tc-1',
          toolCall: {
            toolCallId: 'tc-1',
            toolName: 'update_workflow_facts',
            status: 'succeeded',
            startedAtMs: 1000,
            finishedAtMs: 1200,
            affectedStepIds: ['gewerbeanmeldung_gisa'],
            undoMutationId: 'mut-42',
          },
        },
        { eventId: 'e-3', seq: 3 },
      ),
    );

    store.applyWireEvent(
      makeEnvelope(
        'transcript.attachment.added',
        {
          itemId: 'ai-tc-1',
          turnId: 'turn-tc-1',
          attachment: {
            attachmentId: 'att-1',
            source: 'screen',
            capturedAtMs: 1250,
            frameSeq: 7,
            width: 1280,
            height: 720,
          },
        },
        { eventId: 'e-4', seq: 4 },
      ),
    );

    const item = useTranscriptStore.getState().itemsById['ai-tc-1']!;
    expect(item.text).toBe('Ich pruefe das GISA-Gewerbe.');
    expect(item.toolCalls).toHaveLength(1);
    expect(item.toolCalls[0]?.status).toBe('succeeded');
    expect(item.toolCalls[0]?.undoMutationId).toBe('mut-42');
    expect(item.attachments).toHaveLength(1);
    expect(item.attachments[0]?.frameSeq).toBe(7);

    // Attachment arriving before item upsert creates placeholder and updates by attachmentId
    store.applyWireEvent(
      makeEnvelope(
        'transcript.attachment.added',
        {
          itemId: 'ai-att-first',
          turnId: 'turn-att',
          attachment: {
            attachmentId: 'att-early',
            source: 'camera',
            capturedAtMs: 2000,
            width: 640,
            height: 480,
          },
        },
        { eventId: 'e-5', seq: 5 },
      ),
    );
    store.applyWireEvent(
      makeEnvelope(
        'transcript.attachment.added',
        {
          itemId: 'ai-att-first',
          turnId: 'turn-att',
          attachment: {
            attachmentId: 'att-early',
            source: 'camera',
            capturedAtMs: 2000,
            width: 1280,
            height: 720,
            caption: 'Bescheid',
          },
        },
        { eventId: 'e-6', seq: 6 },
      ),
    );
    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'ai-att-first',
          turnId: 'turn-att',
          revision: 0,
          timestampMs: 2010,
          role: 'assistant',
          modality: 'multimodal',
          status: 'final',
          text: 'Dokument erkannt.',
        },
        { eventId: 'e-7', seq: 7 },
      ),
    );
    const attItem = useTranscriptStore.getState().itemsById['ai-att-first']!;
    expect(attItem.text).toBe('Dokument erkannt.');
    expect(attItem.attachments).toHaveLength(1);
    expect(attItem.attachments[0]?.caption).toBe('Bescheid');
  });

  it('finalizes active interim and streaming items on CONNECTION_LOST without altering final or optimistic items', () => {
    const store = useTranscriptStore.getState();

    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'done-1',
          turnId: 't-done',
          revision: 1,
          timestampMs: 1000,
          role: 'user',
          modality: 'voice',
          status: 'final',
          text: 'Fertig',
        },
        { eventId: 'e-1', seq: 1 },
      ),
    );

    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'interim-1',
          turnId: 't-interim',
          revision: 1,
          timestampMs: 2000,
          role: 'user',
          modality: 'voice',
          status: 'interim',
          text: 'Ich wollte noch',
        },
        { eventId: 'e-2', seq: 2 },
      ),
    );

    store.applyWireEvent(
      makeEnvelope(
        'transcript.item.upsert',
        {
          itemId: 'stream-1',
          turnId: 't-stream',
          revision: 1,
          timestampMs: 3000,
          role: 'assistant',
          modality: 'voice',
          status: 'streaming',
          text: 'Gerne erklaere ich',
        },
        { eventId: 'e-3', seq: 3 },
      ),
    );

    store.addOptimisticTextMessage({
      clientTempId: 'temp-opt',
      text: 'Ausstehend',
      timestampMs: 4000,
    });

    store.finalizeActiveInterimOnConnectionLost();

    const state = useTranscriptStore.getState();
    expect(state.itemsById['done-1']?.status).toBe('final');
    expect(state.itemsById['interim-1']?.status).toBe('interrupted');
    expect(state.itemsById['interim-1']?.interruptionReason).toBe('connection_lost');
    expect(state.itemsById['interim-1']?.interruptedAtChar).toBe('Ich wollte noch'.length);
    expect(state.itemsById['stream-1']?.status).toBe('interrupted');
    expect(state.itemsById['stream-1']?.interruptionReason).toBe('connection_lost');
    expect(state.itemsById['temp-opt']?.status).toBe('optimistic');
    expect(state.interruptedTurnIds).toEqual(['t-interim', 't-stream']);
  });

  it('replaces state cleanly on transcript.snapshot and resets on resetTranscript', () => {
    const store = useTranscriptStore.getState();

    store.addOptimisticTextMessage({
      clientTempId: 'temp-stale',
      text: 'Alt',
      timestampMs: 500,
    });

    const snapshotItems: TranscriptItem[] = [
      {
        itemId: 'snap-2',
        turnId: 'turn-2',
        seq: 5,
        revision: 2,
        timestampMs: 2000,
        role: 'assistant',
        modality: 'text',
        status: 'interrupted',
        text: 'Unterbrochen',
        interruptedAtChar: 12,
        interruptionReason: 'manual_stop',
        toolCalls: [],
        attachments: [],
      },
      {
        itemId: 'snap-1',
        turnId: 'turn-1',
        clientTempId: 'temp-orig',
        seq: 4,
        revision: 1,
        timestampMs: 1000,
        role: 'user',
        modality: 'text',
        status: 'final',
        text: 'Hallo',
        toolCalls: [],
        attachments: [],
      },
    ];

    store.applyWireEvent(
      makeEnvelope(
        'transcript.snapshot',
        {
          items: snapshotItems,
          snapshotAtSeq: 5,
        },
        { eventId: 'e-snap', seq: 5 },
      ),
    );

    let state = useTranscriptStore.getState();
    expect(state.orderedIds).toEqual(['snap-1', 'snap-2']);
    expect(state.itemsById['temp-stale']).toBeUndefined();
    expect(state.clientTempIdMap['temp-orig']).toBe('snap-1');
    expect(state.interruptedTurnIds).toEqual(['turn-2']);
    expect(state.lastContiguousSeq).toBe(5);

    store.resetTranscript();
    state = useTranscriptStore.getState();
    expect(state.orderedIds).toEqual([]);
    expect(state.itemsById).toEqual({});
    expect(state.seenEventIds).toEqual([]);
    expect(state.lastContiguousSeq).toBe(0);
    expect(state.clientTempIdMap).toEqual({});
    expect(state.interruptedTurnIds).toEqual([]);
  });
});
