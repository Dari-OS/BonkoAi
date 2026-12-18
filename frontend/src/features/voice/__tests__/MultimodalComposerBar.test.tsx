import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { SessionMachineProvider } from '@/machines/SessionMachineContext';
import { useMediaStore } from '@/stores/mediaStore';
import { useUiStore } from '@/stores/uiStore';
import { MultimodalComposerBar } from '../MultimodalComposerBar';
import { createTestMockAdapter, createTestMockApiClient } from './mockSessionHarness';

describe('MultimodalComposerBar', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de-AT');
    useMediaStore.getState().resetSessionMedia();
    useUiStore.getState().resetUiPrefs();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('composes turn indicator, visualizer, voice controls, vision trigger slot, and text input slot without cross-feature imports', () => {
    const adapter = createTestMockAdapter();
    const apiClient = createTestMockApiClient();

    render(
      <SessionMachineProvider
        input={{
          adapter,
          apiClient,
          enableTokenAutoRefresh: false,
        }}
      >
        <MultimodalComposerBar
          visionTriggerSlot={<button type="button" data-testid="slot-vision-trigger">Cam</button>}
          textInputSlot={<input data-testid="slot-text-input" placeholder="Frage stellen" />}
        />
      </SessionMachineProvider>,
    );

    expect(screen.getByTestId('multimodal-composer-bar')).toBeInTheDocument();
    expect(screen.getByTestId('ai-turn-state')).toBeInTheDocument();
    expect(screen.getByTestId('audio-visualizer-canvas')).toBeInTheDocument();
    expect(screen.getByTestId('mic-mute-btn')).toBeInTheDocument();
    expect(screen.getByTestId('ptt-toggle-btn')).toBeInTheDocument();
    expect(screen.getByTestId('interrupt-btn')).toBeInTheDocument();
    expect(screen.getByTestId('slot-vision-trigger')).toBeInTheDocument();
    expect(screen.getByTestId('slot-text-input')).toBeInTheDocument();
  });

  it('displays localized hardware warning when mediaStore.hardwareWarningKey is set', () => {
    const adapter = createTestMockAdapter();
    const apiClient = createTestMockApiClient();

    render(
      <SessionMachineProvider
        input={{
          adapter,
          apiClient,
          enableTokenAutoRefresh: false,
        }}
      >
        <MultimodalComposerBar
          textInputSlot={<input data-testid="slot-text-input" />}
        />
      </SessionMachineProvider>,
    );

    act(() => {
      useMediaStore.getState().setHardwareWarning('status.hardwareLost');
    });

    expect(
      screen.getByText('Mikrofon getrennt. Systemstandard wird gesucht.'),
    ).toBeInTheDocument();
  });
});
