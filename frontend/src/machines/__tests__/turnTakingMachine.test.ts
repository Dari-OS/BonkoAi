import { describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import type { ClientControlEvent } from '@/contracts';
import type { RealtimeSessionAdapter } from '@/adapters/interfaces';
import {
  MAX_INTERRUPTED_TURN_IDS,
  turnTakingMachine,
  type TurnTakingSinks,
} from '../turnTakingMachine';

function createTurnTakingHarness(overrides?: {
  sinks?: TurnTakingSinks;
  adapter?: RealtimeSessionAdapter;
  minPttDurationMs?: number;
}) {
  const duckAiAudio = vi.fn();
  const unduckAiAudio = vi.fn();
  const markItemInterruptedOptimistic = vi.fn();
  const publishTurnInterrupt = vi.fn();
  const publishTextSend = vi.fn();
  const publishPttStart = vi.fn();
  const publishPttEnd = vi.fn();
  const onConnectionLostCleanup = vi.fn();
  const publishedEvents: ClientControlEvent[] = [];

  const sinks: TurnTakingSinks = {
    duckAiAudio,
    unduckAiAudio,
    markItemInterruptedOptimistic,
    publishTurnInterrupt,
    publishTextSend,
    publishPttStart,
    publishPttEnd,
    onConnectionLostCleanup,
    onClientControlPublished: (ev) => {
      publishedEvents.push(ev);
    },
    ...overrides?.sinks,
  };

  const actor = createActor(turnTakingMachine, {
    input: {
      sessionId: 'sess-tt-1',
      adapter: overrides?.adapter,
      sinks,
      minPttDurationMs: overrides?.minPttDurationMs ?? 180,
      now: () => 1775037600000,
    },
  });

  actor.start();

  return {
    actor,
    spies: {
      duckAiAudio,
      unduckAiAudio,
      markItemInterruptedOptimistic,
      publishTurnInterrupt,
      publishTextSend,
      publishPttStart,
      publishPttEnd,
      onConnectionLostCleanup,
      publishedEvents,
    },
  };
}

describe('turnTakingMachine', () => {
  it('follows disabled -> idle -> listening -> thinking -> speaking -> idle lifecycle', () => {
    const { actor, spies } = createTurnTakingHarness();

    expect(actor.getSnapshot().matches('disabled')).toBe(true);

    actor.send({ type: 'CONNECTION_READY', sessionId: 'sess-tt-1' });
    expect(actor.getSnapshot().matches('idle')).toBe(true);

    actor.send({ type: 'VAD_SPEECH_STARTED', turnId: 'turn-user-1' });
    expect(actor.getSnapshot().matches('listening')).toBe(true);

    actor.send({ type: 'USER_UTTERANCE_COMMITTED', turnId: 'turn-user-1' });
    expect(actor.getSnapshot().matches({ thinking: 'generating' })).toBe(true);

    actor.send({
      type: 'AI_SPEAKING_STARTED',
      turnId: 'turn-ai-1',
      activeItemId: 'item-ai-1',
    });
    expect(actor.getSnapshot().matches('speaking')).toBe(true);
    expect(spies.unduckAiAudio).toHaveBeenCalledTimes(2); // transition + entry

    actor.send({ type: 'AI_SPEAKING_FINISHED', turnId: 'turn-ai-1' });
    expect(actor.getSnapshot().matches('idle')).toBe(true);
  });

  it('handles Push-to-Talk short tap vs held utterance and VAD cancellation', () => {
    const { actor, spies } = createTurnTakingHarness({ minPttDurationMs: 200 });
    actor.send({ type: 'CONNECTION_READY' });

    // Short PTT tap returns to idle
    actor.send({ type: 'PTT_START', clientTurnId: 'ptt-1' });
    expect(actor.getSnapshot().matches('listening')).toBe(true);
    expect(spies.publishPttStart).toHaveBeenCalledWith({ clientTurnId: 'ptt-1' });

    actor.send({ type: 'PTT_END', clientTurnId: 'ptt-1', holdDurationMs: 90 });
    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(spies.publishPttEnd).toHaveBeenCalledWith({
      clientTurnId: 'ptt-1',
      holdDurationMs: 90,
    });

    // Held PTT commits to thinking
    actor.send({ type: 'PTT_START', clientTurnId: 'ptt-2' });
    actor.send({ type: 'PTT_END', clientTurnId: 'ptt-2', holdDurationMs: 450 });
    expect(actor.getSnapshot().matches({ thinking: 'generating' })).toBe(true);

    // Text-only turn completion returns to idle
    actor.send({ type: 'AI_TURN_COMPLETED', turnId: 'ptt-2' });
    expect(actor.getSnapshot().matches('idle')).toBe(true);

    // VAD cancellation returns to idle
    actor.send({ type: 'VAD_SPEECH_STARTED', turnId: 'vad-noise' });
    expect(actor.getSnapshot().matches('listening')).toBe(true);
    actor.send({ type: 'VAD_SPEECH_CANCELLED', turnId: 'vad-noise' });
    expect(actor.getSnapshot().matches('idle')).toBe(true);
  });

  it('supports multi-tool thinking (generating <-> toolExecuting tracking activeToolCallIds)', () => {
    const { actor } = createTurnTakingHarness();
    actor.send({ type: 'CONNECTION_READY' });

    actor.send({
      type: 'TEXT_SUBMITTED',
      clientTempId: 'tmp-1',
      text: 'Ich starte als Webdesigner.',
      locale: 'de-AT',
    });
    expect(actor.getSnapshot().matches({ thinking: 'generating' })).toBe(true);

    // First tool starts -> toolExecuting
    actor.send({
      type: 'TOOL_CALL_STARTED',
      turnId: 'tmp-1',
      toolCallId: 'tc-1',
      toolName: 'lookup_gisa_trade',
    });
    expect(actor.getSnapshot().matches({ thinking: 'toolExecuting' })).toBe(true);
    expect(actor.getSnapshot().context.activeToolCallIds).toEqual(['tc-1']);

    // Second tool starts concurrently (and duplicate tc-1 is ignored)
    actor.send({
      type: 'TOOL_CALL_STARTED',
      turnId: 'tmp-1',
      toolCallId: 'tc-1',
    });
    actor.send({
      type: 'TOOL_CALL_STARTED',
      turnId: 'tmp-1',
      toolCallId: 'tc-2',
      toolName: 'update_workflow_facts',
    });
    expect(actor.getSnapshot().matches({ thinking: 'toolExecuting' })).toBe(true);
    expect(actor.getSnapshot().context.activeToolCallIds).toEqual(['tc-1', 'tc-2']);

    // First finishes -> still in toolExecuting because tc-2 is still running
    actor.send({ type: 'TOOL_CALL_FINISHED', turnId: 'tmp-1', toolCallId: 'tc-1' });
    expect(actor.getSnapshot().matches({ thinking: 'toolExecuting' })).toBe(true);
    expect(actor.getSnapshot().context.activeToolCallIds).toEqual(['tc-2']);

    // Second finishes -> back to generating
    actor.send({ type: 'TOOL_CALL_FINISHED', turnId: 'tmp-1', toolCallId: 'tc-2' });
    expect(actor.getSnapshot().matches({ thinking: 'generating' })).toBe(true);
    expect(actor.getSnapshot().context.activeToolCallIds).toEqual([]);
  });

  it('handles TEXT_SUBMITTED during idle, listening, thinking, and speaking (typed barge-in)', () => {
    const { actor, spies } = createTurnTakingHarness();
    actor.send({ type: 'CONNECTION_READY' });

    // 1. From idle
    actor.send({
      type: 'TEXT_SUBMITTED',
      clientTempId: 'tmp-idle',
      text: 'Frage 1',
      locale: 'de-AT',
    });
    expect(actor.getSnapshot().matches('thinking')).toBe(true);
    expect(spies.publishTextSend).toHaveBeenLastCalledWith(
      expect.objectContaining({ clientTempId: 'tmp-idle', interruptActiveTurn: false }),
    );

    // 2. From thinking (interrupts tmp-idle -> thinking)
    actor.send({
      type: 'TEXT_SUBMITTED',
      clientTempId: 'tmp-think',
      text: 'Korrektur',
      locale: 'de-AT',
    });
    expect(actor.getSnapshot().matches('thinking')).toBe(true);
    expect(actor.getSnapshot().context.interruptedTurnIds).toContain('tmp-idle');
    expect(spies.duckAiAudio).toHaveBeenCalledTimes(1);
    expect(spies.publishTurnInterrupt).toHaveBeenLastCalledWith(
      expect.objectContaining({ targetTurnId: 'tmp-idle', trigger: 'text_submit' }),
    );
    expect(spies.publishTextSend).toHaveBeenLastCalledWith(
      expect.objectContaining({ clientTempId: 'tmp-think', interruptActiveTurn: true }),
    );

    // 3. From listening
    actor.send({ type: 'AI_TURN_COMPLETED' });
    actor.send({ type: 'VAD_SPEECH_STARTED', turnId: 'vad-2' });
    actor.send({
      type: 'TEXT_SUBMITTED',
      clientTempId: 'tmp-listen',
      text: 'Doch lieber per Text',
      locale: 'de-AT',
    });
    expect(actor.getSnapshot().matches('thinking')).toBe(true);
    expect(spies.publishTextSend).toHaveBeenLastCalledWith(
      expect.objectContaining({ clientTempId: 'tmp-listen', interruptActiveTurn: false }),
    );

    // 4. From speaking -> interrupted -> thinking (<16ms synchronous side-effects)
    actor.send({
      type: 'AI_SPEAKING_STARTED',
      turnId: 'turn-ai-speak-1',
      activeItemId: 'item-speak-1',
    });
    actor.send({
      type: 'UPDATE_PLAYBACK_OFFSET',
      estimatedCharOffset: 48,
      audioPlaybackMs: 1920,
    });
    expect(actor.getSnapshot().matches('speaking')).toBe(true);

    const visitedStates: string[] = [];
    const sub = actor.subscribe((snap) => {
      visitedStates.push(String(snap.value));
    });

    const startMs = performance.now();
    actor.send({
      type: 'TEXT_SUBMITTED',
      clientTempId: 'tmp-barge',
      text: 'Moment, meine Umsatzschätzung ist 62.000 EUR.',
      locale: 'de-AT',
      attachedFrameSeq: 12,
    });
    const elapsedMs = performance.now() - startMs;
    sub.unsubscribe();

    expect(elapsedMs).toBeLessThan(16);
    expect(actor.getSnapshot().matches('thinking')).toBe(true);
    expect(actor.getSnapshot().context.activeTurnId).toBe('tmp-barge');
    expect(actor.getSnapshot().context.interruptedTurnIds).toContain('turn-ai-speak-1');

    expect(spies.duckAiAudio).toHaveBeenCalledTimes(2);
    expect(spies.markItemInterruptedOptimistic).toHaveBeenLastCalledWith({
      itemId: 'item-speak-1',
      turnId: 'turn-ai-speak-1',
      interruptedAtChar: 48,
      clientAudioPlaybackMs: 1920,
      reason: 'text_override',
    });
    expect(spies.publishTurnInterrupt).toHaveBeenLastCalledWith({
      targetTurnId: 'turn-ai-speak-1',
      targetItemId: 'item-speak-1',
      clientAudioPlaybackMs: 1920,
      trigger: 'text_submit',
    });
    expect(spies.publishTextSend).toHaveBeenLastCalledWith({
      clientTempId: 'tmp-barge',
      text: 'Moment, meine Umsatzschätzung ist 62.000 EUR.',
      locale: 'de-AT',
      interruptActiveTurn: true,
      attachedFrameSeq: 12,
    });
  });

  it('routes interrupted -> listening for VAD_BARGE_IN / PTT_START and -> idle for MANUAL_INTERRUPT', () => {
    const { actor, spies } = createTurnTakingHarness();
    actor.send({ type: 'CONNECTION_READY' });

    // VAD_BARGE_IN -> listening
    actor.send({ type: 'AI_SPEAKING_STARTED', turnId: 'turn-1', activeItemId: 'item-1' });
    actor.send({
      type: 'VAD_BARGE_IN',
      turnId: 'vad-barge-1',
      estimatedPlaybackCharOffset: 15,
      clientAudioPlaybackMs: 700,
    });
    expect(actor.getSnapshot().matches('listening')).toBe(true);
    expect(actor.getSnapshot().context.activeTurnId).toBe('vad-barge-1');
    expect(spies.markItemInterruptedOptimistic).toHaveBeenLastCalledWith({
      itemId: 'item-1',
      turnId: 'turn-1',
      interruptedAtChar: 15,
      clientAudioPlaybackMs: 700,
      reason: 'user_barge_in',
    });

    // PTT_START during speaking -> listening
    actor.send({ type: 'AI_SPEAKING_STARTED', turnId: 'turn-2', activeItemId: 'item-2' });
    actor.send({ type: 'PTT_START', clientTurnId: 'ptt-barge-2' });
    expect(actor.getSnapshot().matches('listening')).toBe(true);
    expect(spies.publishPttStart).toHaveBeenLastCalledWith({ clientTurnId: 'ptt-barge-2' });
    expect(spies.publishTurnInterrupt).toHaveBeenLastCalledWith(
      expect.objectContaining({ targetTurnId: 'turn-2', trigger: 'ptt_start' }),
    );

    // MANUAL_INTERRUPT during speaking -> idle
    actor.send({ type: 'AI_SPEAKING_STARTED', turnId: 'turn-3', activeItemId: 'item-3' });
    actor.send({ type: 'MANUAL_INTERRUPT', trigger: 'keyboard_shortcut' });
    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(spies.markItemInterruptedOptimistic).toHaveBeenLastCalledWith(
      expect.objectContaining({ turnId: 'turn-3', reason: 'manual_stop' }),
    );
  });

  it('ignores stale server events for interruptedTurnIds and bounds the history array', () => {
    const { actor } = createTurnTakingHarness();
    actor.send({ type: 'CONNECTION_READY' });

    // Start and interrupt turn-stale
    actor.send({ type: 'AI_SPEAKING_STARTED', turnId: 'turn-stale', activeItemId: 'item-stale' });
    actor.send({ type: 'MANUAL_INTERRUPT', trigger: 'manual_button' });
    expect(actor.getSnapshot().matches('idle')).toBe(true);

    // Start a fresh turn
    actor.send({ type: 'TEXT_SUBMITTED', clientTempId: 'turn-fresh', text: 'Neu', locale: 'en' });
    expect(actor.getSnapshot().matches({ thinking: 'generating' })).toBe(true);

    // Stale events for turn-stale must all be ignored
    actor.send({ type: 'TOOL_CALL_STARTED', turnId: 'turn-stale', toolCallId: 'tc-stale' });
    expect(actor.getSnapshot().matches({ thinking: 'generating' })).toBe(true);

    actor.send({ type: 'AI_SPEAKING_STARTED', turnId: 'turn-stale', activeItemId: 'item-stale' });
    expect(actor.getSnapshot().matches({ thinking: 'generating' })).toBe(true);

    actor.send({ type: 'AI_TURN_COMPLETED', turnId: 'turn-stale' });
    expect(actor.getSnapshot().matches({ thinking: 'generating' })).toBe(true);

    actor.send({ type: 'AGENT_TURN_IDLE', turnId: 'turn-stale' });
    expect(actor.getSnapshot().matches({ thinking: 'generating' })).toBe(true);

    // New turn progresses normally
    actor.send({ type: 'AI_SPEAKING_STARTED', turnId: 'turn-fresh', activeItemId: 'item-fresh' });
    expect(actor.getSnapshot().matches('speaking')).toBe(true);

    // Stale finish from turn-stale doesn't end turn-fresh
    actor.send({ type: 'AI_SPEAKING_FINISHED', turnId: 'turn-stale' });
    expect(actor.getSnapshot().matches('speaking')).toBe(true);

    // Verify bounded size of interruptedTurnIds (> 50)
    actor.send({ type: 'MANUAL_INTERRUPT' });
    for (let i = 0; i < MAX_INTERRUPTED_TURN_IDS + 15; i++) {
      actor.send({ type: 'AI_SPEAKING_STARTED', turnId: `bounded-turn-${i}` });
      actor.send({ type: 'MANUAL_INTERRUPT' });
    }
    const ids = actor.getSnapshot().context.interruptedTurnIds;
    expect(ids.length).toBe(MAX_INTERRUPTED_TURN_IDS);
    expect(ids[ids.length - 1]).toBe(`bounded-turn-${MAX_INTERRUPTED_TURN_IDS + 14}`);
  });

  it('publishes valid ClientControlEvent envelopes directly via adapter when custom sinks omit publish overrides', () => {
    const publishControl = vi.fn(async () => {});
    const fakeAdapter = { publishControl } as unknown as RealtimeSessionAdapter;
    const published: ClientControlEvent[] = [];

    const actor = createActor(turnTakingMachine, {
      input: {
        sessionId: 'sess-envelope-1',
        adapter: fakeAdapter,
        sinks: {
          onClientControlPublished: (ev) => published.push(ev),
        },
      },
    });
    actor.start();
    actor.send({ type: 'CONNECTION_READY', sessionId: 'sess-envelope-1' });

    actor.send({ type: 'AI_SPEAKING_STARTED', turnId: 'turn-a', activeItemId: 'item-a' });
    actor.send({
      type: 'TEXT_SUBMITTED',
      clientTempId: 'tmp-env-1',
      text: 'Hallo Wien',
      locale: 'de-AT',
    });

    expect(publishControl).toHaveBeenCalledTimes(2);
    expect(published[0].type).toBe('turn.interrupt');
    expect(published[0].clientSeq).toBe(1);
    expect(published[1].type).toBe('text.send');
    expect(published[1].clientSeq).toBe(2);
    expect(published[1].sessionId).toBe('sess-envelope-1');
  });

  it('handles CONNECTION_LOST atomically from all active states (idle, listening, thinking, speaking) and ALL_TOOL_CALLS_FINISHED', () => {
    const { actor, spies } = createTurnTakingHarness();

    // 1. idle -> CONNECTION_LOST -> disabled
    actor.send({ type: 'CONNECTION_READY' });
    expect(actor.getSnapshot().matches('idle')).toBe(true);
    actor.send({ type: 'CONNECTION_LOST', reason: 'idle_drop' });
    expect(actor.getSnapshot().matches('disabled')).toBe(true);

    // 2. listening -> CONNECTION_LOST -> disabled
    actor.send({ type: 'CONNECTION_READY' });
    actor.send({ type: 'VAD_SPEECH_STARTED', turnId: 'v-1' });
    expect(actor.getSnapshot().matches('listening')).toBe(true);
    actor.send({ type: 'CONNECTION_LOST', reason: 'listen_drop' });
    expect(actor.getSnapshot().matches('disabled')).toBe(true);

    // 3. thinking.toolExecuting (including ALL_TOOL_CALLS_FINISHED) -> CONNECTION_LOST -> disabled
    actor.send({ type: 'CONNECTION_READY' });
    actor.send({ type: 'TEXT_SUBMITTED', clientTempId: 't-1', text: 'Hallo', locale: 'de-AT' });
    actor.send({ type: 'TOOL_CALL_STARTED', turnId: 't-1', toolCallId: 'tc-1' });
    actor.send({ type: 'TOOL_CALL_STARTED', turnId: 't-1', toolCallId: 'tc-2' });
    expect(actor.getSnapshot().matches({ thinking: 'toolExecuting' })).toBe(true);
    actor.send({ type: 'ALL_TOOL_CALLS_FINISHED', turnId: 't-1' });
    expect(actor.getSnapshot().matches({ thinking: 'generating' })).toBe(true);
    actor.send({ type: 'TOOL_CALL_STARTED', turnId: 't-1', toolCallId: 'tc-3' });
    actor.send({ type: 'CONNECTION_LOST', reason: 'websocket_closed' });
    expect(actor.getSnapshot().matches('disabled')).toBe(true);
    expect(actor.getSnapshot().context.activeTurnId).toBeNull();
    expect(actor.getSnapshot().context.activeToolCallIds).toEqual([]);
    expect(spies.onConnectionLostCleanup).toHaveBeenLastCalledWith({
      reason: 'websocket_closed',
      activeTurnId: 't-1',
      activeItemId: null,
    });

    // 4. speaking -> CONNECTION_LOST -> disabled
    actor.send({ type: 'CONNECTION_READY' });
    actor.send({ type: 'AI_SPEAKING_STARTED', turnId: 's-1', activeItemId: 'item-s-1' });
    expect(actor.getSnapshot().matches('speaking')).toBe(true);
    actor.send({ type: 'CONNECTION_LOST', reason: 'speak_drop' });
    expect(actor.getSnapshot().matches('disabled')).toBe(true);
    expect(spies.onConnectionLostCleanup).toHaveBeenLastCalledWith({
      reason: 'speak_drop',
      activeTurnId: 's-1',
      activeItemId: 'item-s-1',
    });
  });
});
