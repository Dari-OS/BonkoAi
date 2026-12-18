import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSessionActorRef } from '@/machines';
import { AudioUnlockBanner } from '../AudioUnlockBanner';
import { ConnectionStatusPill } from '../ConnectionStatusPill';
import {
  WorkspaceTestProviders,
  createTestSessionHarness,
  resetWorkspaceStores,
} from './testHelpers';

function SessionLifecycleHarnessView() {
  const sessionActor = useSessionActorRef();
  return (
    <div>
      <button
        type="button"
        data-testid="test-connect-btn"
        onClick={() =>
          sessionActor.send({
            type: 'START_SESSION',
            requestedModalities: ['text', 'voice'],
          })
        }
      >
        Connect
      </button>
      <button
        type="button"
        data-testid="test-reset-btn"
        onClick={() => sessionActor.send({ type: 'RESET' })}
      >
        Reset
      </button>
      <ConnectionStatusPill />
      <AudioUnlockBanner />
    </div>
  );
}

describe('AudioUnlockBanner and ConnectionStatusPill', () => {
  beforeEach(() => {
    resetWorkspaceStores();
  });

  it('shows AudioUnlockBanner only when audioPlayback is audioLocked and dispatches UNLOCK_AUDIO on click', async () => {
    const user = userEvent.setup();
    const harness = createTestSessionHarness({ canPlaybackAudio: false });

    render(
      <WorkspaceTestProviders harness={harness}>
        <SessionLifecycleHarnessView />
      </WorkspaceTestProviders>,
    );

    expect(screen.getByTestId('connection-status-pill')).toHaveTextContent('Nicht verbunden');
    expect(screen.queryByTestId('audio-unlock-banner')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('test-connect-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('connection-status-pill')).toHaveTextContent('Verbunden');
      expect(screen.getByTestId('audio-unlock-banner')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('audio-unlock-btn'));

    await waitFor(() => {
      expect(harness.adapter.unlockAudioPlayback).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('audio-unlock-banner')).not.toBeInTheDocument();
    });

    // Re-locking playback via transport event shows banner again
    act(() => {
      harness.adapter.setAudioPlayback(false);
    });

    await waitFor(() => {
      expect(screen.getByTestId('audio-unlock-banner')).toBeInTheDocument();
    });
  });

  it('updates ConnectionStatusPill label and icon across transport reconnect and error states', async () => {
    const user = userEvent.setup();
    const harness = createTestSessionHarness({ canPlaybackAudio: true });

    render(
      <WorkspaceTestProviders harness={harness}>
        <SessionLifecycleHarnessView />
      </WorkspaceTestProviders>,
    );

    await user.click(screen.getByTestId('test-connect-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('connection-status-pill')).toHaveTextContent('Verbunden');
    });

    act(() => {
      harness.adapter.emit('connectionError', {
        code: 'SESSION_EXPIRED',
        retryable: false,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('connection-status-pill')).toHaveTextContent('Sitzung abgelaufen');
    });

    // Reset and reconnect to test reconnecting state via disconnected transport drop
    await user.click(screen.getByTestId('test-reset-btn'));
    await user.click(screen.getByTestId('test-connect-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('connection-status-pill')).toHaveTextContent('Verbunden');
    });

    act(() => {
      harness.adapter.emit('disconnected', { reason: 'socket_lost', willReconnect: true });
    });

    await waitFor(() => {
      expect(screen.getByTestId('connection-status-pill')).toHaveTextContent(
        'Verbindung wird wiederhergestellt',
      );
    });
  });
});
