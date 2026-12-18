import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { PROTOCOL_VERSION } from '@/contracts';
import {
  SessionMachineProvider,
  useSessionActorRef,
  useTurnTakingState,
} from '@/machines/SessionMachineContext';
import type { SessionStoreSinks } from '@/machines/sessionSystemMachine';
import { useMediaStore } from '@/stores/mediaStore';
import { useUiStore } from '@/stores/uiStore';
import { VoiceControls } from '../VoiceControls';
import { createTestMockAdapter, createTestMockApiClient } from './mockSessionHarness';

function VoiceControlsHarness({
  modalOpen,
  onMicToggle,
  onBind,
}: {
  readonly modalOpen?: boolean;
  readonly onMicToggle?: (muted: boolean) => void;
  readonly onBind?: (actions: { startSession: () => void }) => void;
}) {
  const root = useSessionActorRef();
  const turnState = useTurnTakingState();
  onBind?.({
    startSession: () => root.send({ type: 'START_SESSION', requestedModalities: ['text'] }),
  });

  return (
    <div>
      <span data-testid="probe-turn-state">{turnState}</span>
      <input data-testid="sample-text-input" aria-label="Text input" />
      <textarea data-testid="sample-textarea" aria-label="Textarea input" />
      <div data-testid="sample-contenteditable" contentEditable suppressContentEditableWarning>
        Editable
      </div>
      <VoiceControls modalOpen={modalOpen} onMicToggle={onMicToggle} />
    </div>
  );
}

describe('VoiceControls', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de-AT');
    useMediaStore.getState().resetSessionMedia();
    useUiStore.getState().resetUiPrefs();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('toggles mic mute state, aria-pressed, and publishes mic.mute control when connected', async () => {
    const adapter = createTestMockAdapter();
    const apiClient = createTestMockApiClient();
    const onMicToggle = vi.fn();
    let startSession: (() => void) | null = null;

    render(
      <SessionMachineProvider
        input={{
          adapter,
          apiClient,
          enableTokenAutoRefresh: false,
          jitterFn: () => 0,
        }}
      >
        <VoiceControlsHarness
          onMicToggle={onMicToggle}
          onBind={(actions) => {
            startSession = actions.startSession;
          }}
        />
      </SessionMachineProvider>,
    );

    const muteBtn = screen.getByTestId('mic-mute-btn');
    expect(muteBtn).toHaveAttribute('aria-pressed', 'false');
    expect(muteBtn.className).toContain('min-h-11');
    expect(muteBtn.className).toContain('min-w-11');

    act(() => {
      startSession?.();
    });
    await waitFor(() => {
      expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('idle');
    });

    fireEvent.click(muteBtn);
    expect(muteBtn).toHaveAttribute('aria-pressed', 'true');
    expect(useMediaStore.getState().micMuted).toBe(true);
    expect(onMicToggle).toHaveBeenCalledWith(true);
    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'mic.mute',
        payload: { muted: true, reason: 'user_toggle' },
      }),
    );
  });

  it('switches between VAD and PTT, supports hold-to-talk pointer/Space, and blocks Space inside inputs/contenteditable', async () => {
    const adapter = createTestMockAdapter();
    const apiClient = createTestMockApiClient();
    let startSession: (() => void) | null = null;

    render(
      <SessionMachineProvider
        input={{
          adapter,
          apiClient,
          enableTokenAutoRefresh: false,
          jitterFn: () => 0,
          minPttDurationMs: 180,
        }}
      >
        <VoiceControlsHarness
          onBind={(actions) => {
            startSession = actions.startSession;
          }}
        />
      </SessionMachineProvider>,
    );

    act(() => {
      startSession?.();
    });
    await waitFor(() => {
      expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('idle');
    });

    // Hidden in VAD mode initially
    expect(screen.queryByTestId('ptt-hold-btn')).not.toBeInTheDocument();

    // Switch to PTT mode
    fireEvent.click(screen.getByTestId('ptt-toggle-btn'));
    expect(useUiStore.getState().voiceInputMode).toBe('ptt');
    const holdBtn = screen.getByTestId('ptt-hold-btn');
    expect(holdBtn).toBeEnabled();

    // Mouse/Pointer hold >= 180ms commits utterance -> thinking
    let fakeNow = 10_000;
    vi.spyOn(Date, 'now').mockImplementation(() => fakeNow);

    fireEvent.mouseDown(holdBtn, { button: 0 });
    expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('listening');
    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'mic.ptt_start' }),
    );

    fakeNow = 10_260;
    fireEvent.mouseUp(holdBtn);
    expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('thinking');
    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'mic.ptt_end',
        payload: expect.objectContaining({ holdDurationMs: 260 }),
      }),
    );

    // Return to idle for Space hold test
    act(() => {
      adapter.emit('controlEvent', {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-voice-test-1',
        eventId: 'ev-idle-1',
        seq: 1,
        sentAtMs: 1775037600000,
        type: 'agent.turn_state',
        payload: { turnId: 'turn-1', state: 'idle' },
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('idle');
    });

    // Guard: Space inside <input>, <textarea>, and [contenteditable] must NOT trigger PTT
    const textInput = screen.getByTestId('sample-text-input');
    textInput.focus();
    const inputSpaceEvent = new KeyboardEvent('keydown', {
      key: ' ',
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    textInput.dispatchEvent(inputSpaceEvent);
    expect(inputSpaceEvent.defaultPrevented).toBe(false);
    expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('idle');

    const textarea = screen.getByTestId('sample-textarea');
    textarea.focus();
    const textareaSpaceEvent = new KeyboardEvent('keydown', {
      key: ' ',
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    textarea.dispatchEvent(textareaSpaceEvent);
    expect(textareaSpaceEvent.defaultPrevented).toBe(false);
    expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('idle');

    const editable = screen.getByTestId('sample-contenteditable');
    const editableSpaceEvent = new KeyboardEvent('keydown', {
      key: ' ',
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    editable.dispatchEvent(editableSpaceEvent);
    expect(editableSpaceEvent.defaultPrevented).toBe(false);
    expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('idle');

    // Outside inputs (document.body): Space hold triggers PTT_START and release triggers PTT_END
    document.body.focus();
    fakeNow = 20_000;
    const bodyDown = new KeyboardEvent('keydown', {
      key: ' ',
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      document.body.dispatchEvent(bodyDown);
    });
    expect(bodyDown.defaultPrevented).toBe(true);
    expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('listening');

    fakeNow = 20_300;
    const bodyUp = new KeyboardEvent('keyup', {
      key: ' ',
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      document.body.dispatchEvent(bodyUp);
    });
    expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('thinking');
  });

  it('dispatches MANUAL_INTERRUPT on interrupt-btn click and Escape only when no modal is open', async () => {
    const adapter = createTestMockAdapter();
    const apiClient = createTestMockApiClient();
    const duckAiAudio = vi.fn();
    const sinks: SessionStoreSinks = { duckAiAudio };
    let startSession: (() => void) | null = null;

    const { rerender } = render(
      <SessionMachineProvider
        input={{
          adapter,
          apiClient,
          sinks,
          enableTokenAutoRefresh: false,
          jitterFn: () => 0,
        }}
      >
        <VoiceControlsHarness
          modalOpen={false}
          onBind={(actions) => {
            startSession = actions.startSession;
          }}
        />
      </SessionMachineProvider>,
    );

    const interruptBtn = screen.getByTestId('interrupt-btn');
    expect(interruptBtn).toBeDisabled();

    act(() => {
      startSession?.();
    });
    await waitFor(() => {
      expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('idle');
    });
    expect(interruptBtn).toBeDisabled();

    // Enter speaking phase
    act(() => {
      adapter.emit('controlEvent', {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-voice-test-1',
        eventId: 'ev-speak-start',
        seq: 1,
        sentAtMs: 1775037600000,
        type: 'agent.turn_state',
        payload: { turnId: 'turn-ai-1', state: 'speaking', activeItemId: 'item-ai-1' },
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('speaking');
    });
    expect(interruptBtn).toBeEnabled();

    // Escape while modalOpen === true must NOT interrupt
    rerender(
      <SessionMachineProvider
        input={{
          adapter,
          apiClient,
          sinks,
          enableTokenAutoRefresh: false,
          jitterFn: () => 0,
        }}
      >
        <VoiceControlsHarness
          modalOpen={true}
          onBind={(actions) => {
            startSession = actions.startSession;
          }}
        />
      </SessionMachineProvider>,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('speaking');

    // Escape when modalOpen === false interrupts with trigger: keyboard_shortcut
    rerender(
      <SessionMachineProvider
        input={{
          adapter,
          apiClient,
          sinks,
          enableTokenAutoRefresh: false,
          jitterFn: () => 0,
        }}
      >
        <VoiceControlsHarness
          modalOpen={false}
          onBind={(actions) => {
            startSession = actions.startSession;
          }}
        />
      </SessionMachineProvider>,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('idle');
    });
    expect(duckAiAudio).toHaveBeenCalledTimes(1);
    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'turn.interrupt',
        payload: expect.objectContaining({
          targetTurnId: 'turn-ai-1',
          trigger: 'keyboard_shortcut',
        }),
      }),
    );

    // Also test manual button click while thinking
    act(() => {
      adapter.emit('controlEvent', {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-voice-test-1',
        eventId: 'ev-think-start',
        seq: 2,
        sentAtMs: 1775037601000,
        type: 'agent.turn_state',
        payload: { turnId: 'turn-ai-2', state: 'thinking', activeItemId: 'item-ai-2' },
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('thinking');
    });

    fireEvent.click(screen.getByTestId('interrupt-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('probe-turn-state')).toHaveTextContent('idle');
    });
    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'turn.interrupt',
        payload: expect.objectContaining({
          targetTurnId: 'turn-ai-2',
          trigger: 'manual_button',
        }),
      }),
    );
  });
});
