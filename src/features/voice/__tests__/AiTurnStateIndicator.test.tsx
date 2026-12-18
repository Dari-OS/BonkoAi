import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { PROTOCOL_VERSION } from '@/contracts';
import {
  SessionMachineProvider,
  useSessionActorRef,
  useTurnTakingActor,
  type TurnTakingPhase,
} from '@/machines/SessionMachineContext';
import { AiTurnStateBadge, AiTurnStateIndicator } from '../AiTurnStateIndicator';
import { createTestMockAdapter, createTestMockApiClient } from './mockSessionHarness';

function TurnStateProbe({
  onBind,
}: {
  readonly onBind: (controls: {
    startSession: () => void;
    sendTurnEvent: (event: Parameters<ReturnType<typeof useTurnTakingActor>['send']>[0]) => void;
  }) => void;
}) {
  const root = useSessionActorRef();
  const turnTaking = useTurnTakingActor();
  onBind({
    startSession: () => root.send({ type: 'START_SESSION', requestedModalities: ['text'] }),
    sendTurnEvent: (event) => turnTaking.send(event),
  });
  return <AiTurnStateIndicator />;
}

describe('AiTurnStateIndicator', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de-AT');
  });

  it('renders an explicit icon and localized label for every TurnTakingPhase without color alone', async () => {
    const expectedLabels: ReadonlyArray<readonly [TurnTakingPhase, string]> = [
      ['disabled', 'Sprachkanal inaktiv'],
      ['idle', 'Bereit'],
      ['listening', 'Hört zu'],
      ['thinking', 'Denkt nach'],
      ['toolExecuting', 'Prüft Gründungsdaten'],
      ['speaking', 'Spricht'],
      ['interrupted', 'Unterbrochen'],
    ];

    const { rerender } = render(<AiTurnStateBadge phase="disabled" />);
    for (const [phase, label] of expectedLabels) {
      rerender(<AiTurnStateBadge phase={phase} />);
      const badge = screen.getByTestId('ai-turn-state');
      expect(badge).toHaveAttribute('data-turn-state', phase);
      expect(badge).toHaveTextContent(label);
      expect(badge.querySelector('svg')).toBeInTheDocument();
    }

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    rerender(<AiTurnStateBadge phase="speaking" />);
    expect(screen.getByTestId('ai-turn-state')).toHaveTextContent('Speaking');
  });

  it('subscribes live to turnTaking actor transitions from SessionMachineContext', async () => {
    const adapter = createTestMockAdapter();
    const apiClient = createTestMockApiClient();
    let controls: {
      startSession: () => void;
      sendTurnEvent: (event: Parameters<ReturnType<typeof useTurnTakingActor>['send']>[0]) => void;
    } | null = null;

    render(
      <SessionMachineProvider
        input={{
          adapter,
          apiClient,
          enableTokenAutoRefresh: false,
          jitterFn: () => 0,
        }}
      >
        <TurnStateProbe
          onBind={(next) => {
            controls = next;
          }}
        />
      </SessionMachineProvider>,
    );

    expect(screen.getByTestId('ai-turn-state')).toHaveAttribute('data-turn-state', 'disabled');
    expect(screen.getByTestId('ai-turn-state')).toHaveTextContent('Sprachkanal inaktiv');

    act(() => {
      controls?.startSession();
    });

    await waitFor(() => {
      expect(screen.getByTestId('ai-turn-state')).toHaveAttribute('data-turn-state', 'idle');
    });
    expect(screen.getByTestId('ai-turn-state')).toHaveTextContent('Bereit');

    act(() => {
      controls?.sendTurnEvent({ type: 'VAD_SPEECH_STARTED', turnId: 'turn-1' });
    });
    expect(screen.getByTestId('ai-turn-state')).toHaveAttribute('data-turn-state', 'listening');
    expect(screen.getByTestId('ai-turn-state')).toHaveTextContent('Hört zu');

    act(() => {
      controls?.sendTurnEvent({ type: 'USER_UTTERANCE_COMMITTED', turnId: 'turn-1' });
    });
    expect(screen.getByTestId('ai-turn-state')).toHaveAttribute('data-turn-state', 'thinking');
    expect(screen.getByTestId('ai-turn-state')).toHaveTextContent('Denkt nach');

    act(() => {
      controls?.sendTurnEvent({
        type: 'TOOL_CALL_STARTED',
        turnId: 'turn-ai-1',
        toolCallId: 'tc-1',
        toolName: 'lookup_gisa_trade',
      });
    });
    expect(screen.getByTestId('ai-turn-state')).toHaveAttribute('data-turn-state', 'toolExecuting');
    expect(screen.getByTestId('ai-turn-state')).toHaveTextContent('Prüft Gründungsdaten');

    act(() => {
      adapter.emit('controlEvent', {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-voice-test-1',
        eventId: 'ev-speak-1',
        seq: 1,
        sentAtMs: 1775037600000,
        type: 'agent.turn_state',
        payload: { turnId: 'turn-ai-1', state: 'speaking', activeItemId: 'item-ai-1' },
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId('ai-turn-state')).toHaveAttribute('data-turn-state', 'speaking');
    });
    expect(screen.getByTestId('ai-turn-state')).toHaveTextContent('Spricht');
  });
});
