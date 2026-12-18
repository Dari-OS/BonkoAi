import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '@/app/providers/ThemeProvider';
import i18n from '@/i18n';
import { useMediaStore } from '@/stores/mediaStore';
import { useUiStore } from '@/stores/uiStore';
import { SettingsSheet, type SettingsSheetProps } from '../SettingsSheet';

const originalMediaDevicesDescriptor = Object.getOwnPropertyDescriptor(
  navigator,
  'mediaDevices',
);
const originalPermissionsDescriptor = Object.getOwnPropertyDescriptor(
  navigator,
  'permissions',
);
const originalSetSinkIdDescriptor = Object.getOwnPropertyDescriptor(
  HTMLMediaElement.prototype,
  'setSinkId',
);
const originalMatchMediaDescriptor = Object.getOwnPropertyDescriptor(
  window,
  'matchMedia',
);

function mockMatchMedia(prefersDark = false) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('dark') ? prefersDark : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function mockNavigatorMediaDevices(options: {
  devices?: MediaDeviceInfo[];
  permissionState?: PermissionState;
  selectAudioOutput?: () => Promise<MediaDeviceInfo>;
  setSinkIdSupported?: boolean;
}) {
  const enumerateDevices = vi
    .fn<() => Promise<MediaDeviceInfo[]>>()
    .mockResolvedValue(options.devices ?? []);

  const mediaDevices: Partial<MediaDevices> & {
    selectAudioOutput?: () => Promise<MediaDeviceInfo>;
  } = {
    enumerateDevices,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };

  if (options.selectAudioOutput) {
    mediaDevices.selectAudioOutput = options.selectAudioOutput;
  }

  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: mediaDevices,
  });

  if (options.permissionState) {
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: {
        query: vi.fn().mockResolvedValue({ state: options.permissionState }),
      },
    });
  } else {
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: undefined,
    });
  }

  if (options.setSinkIdSupported) {
    Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', {
      configurable: true,
      writable: true,
      value: vi.fn(async () => {}),
    });
  } else {
    delete (HTMLMediaElement.prototype as unknown as { setSinkId?: unknown })
      .setSinkId;
  }

  return { enumerateDevices };
}

function createFakeDevice(
  deviceId: string,
  kind: MediaDeviceKind,
  label: string,
): MediaDeviceInfo {
  return {
    deviceId,
    kind,
    label,
    groupId: `group-${deviceId}`,
    toJSON: () => ({ deviceId, kind, label, groupId: `group-${deviceId}` }),
  };
}

function renderSettingsSheet(props: SettingsSheetProps = {}, withThemeProvider = true) {
  const element = <SettingsSheet open={true} {...props} />;
  if (withThemeProvider) {
    return render(<ThemeProvider>{element}</ThemeProvider>);
  }
  return render(element);
}

async function selectRadixOption(
  user: ReturnType<typeof userEvent.setup>,
  triggerTestId: string,
  optionTextPattern: RegExp | string,
) {
  const trigger = screen.getByTestId(triggerTestId);
  await user.click(trigger);
  const listbox = await screen.findByRole('listbox');
  const option = within(listbox).getByRole('option', { name: optionTextPattern });
  await user.click(option);
}

describe('SettingsSheet', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    document.documentElement.classList.remove('dark');
    useUiStore.getState().resetUiPrefs();
    useMediaStore.getState().resetSessionMedia();
    useMediaStore.setState({
      audioInputs: [],
      audioOutputs: [],
      videoInputs: [],
      selectedDeviceIds: {
        audioinput: null,
        audiooutput: null,
        videoinput: null,
      },
      speakerSelectionSupported: false,
      screenShareSupported: false,
    });
    await i18n.changeLanguage('de-AT');
    mockMatchMedia(false);

    // jsdom lacks scrollIntoView / pointer capture used by Radix Select
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
  });

  afterEach(() => {
    if (originalMediaDevicesDescriptor) {
      Object.defineProperty(navigator, 'mediaDevices', originalMediaDevicesDescriptor);
    } else {
      delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
    }

    if (originalPermissionsDescriptor) {
      Object.defineProperty(navigator, 'permissions', originalPermissionsDescriptor);
    } else {
      delete (navigator as unknown as { permissions?: unknown }).permissions;
    }

    if (originalSetSinkIdDescriptor) {
      Object.defineProperty(
        HTMLMediaElement.prototype,
        'setSinkId',
        originalSetSinkIdDescriptor,
      );
    } else {
      delete (HTMLMediaElement.prototype as unknown as { setSinkId?: unknown })
        .setSinkId;
    }

    if (originalMatchMediaDescriptor) {
      Object.defineProperty(window, 'matchMedia', originalMatchMediaDescriptor);
    }

    vi.restoreAllMocks();
  });

  it('switches locale with voice sync toggle, updates i18next and uiStore, and invokes onLocaleChanged', async () => {
    const user = userEvent.setup();
    const onLocaleChanged = vi.fn();

    mockNavigatorMediaDevices({
      permissionState: 'granted',
      devices: [
        createFakeDevice('mic-1', 'audioinput', 'Built-in Microphone'),
        createFakeDevice('cam-1', 'videoinput', 'FaceTime HD Camera'),
      ],
    });

    renderSettingsSheet({ onLocaleChanged });

    const sheet = await screen.findByTestId('settings-sheet');
    expect(sheet).toBeInTheDocument();

    const voiceSyncSwitch = screen.getByTestId('settings-voice-sync-switch');
    expect(voiceSyncSwitch).toHaveAttribute('data-state', 'checked');

    await selectRadixOption(user, 'settings-locale-select', /Englisch/i);

    await waitFor(() => {
      expect(useUiStore.getState().locale).toBe('en');
      expect(i18n.language).toBe('en');
    });
    expect(onLocaleChanged).toHaveBeenCalledWith('en', true);

    // Disable voice sync and switch back to de-AT
    await user.click(screen.getByTestId('settings-voice-sync-switch'));
    expect(useUiStore.getState().syncVoiceWithUiLocale).toBe(false);
    expect(onLocaleChanged).toHaveBeenLastCalledWith('en', false);

    await selectRadixOption(user, 'settings-locale-select', /German \(Austria\)/i);

    await waitFor(() => {
      expect(useUiStore.getState().locale).toBe('de-AT');
      expect(i18n.language).toBe('de-AT');
    });
    expect(onLocaleChanged).toHaveBeenLastCalledWith('de-AT', false);
  });

  it('syncs Light / Dark / System theme selection with uiStore and ThemeProvider', async () => {
    const user = userEvent.setup();

    mockNavigatorMediaDevices({
      permissionState: 'granted',
      devices: [createFakeDevice('mic-1', 'audioinput', 'Studio Mic')],
    });
    mockMatchMedia(true);

    renderSettingsSheet();

    expect(document.documentElement.classList.contains('dark')).toBe(false);

    await selectRadixOption(user, 'settings-theme-select', /Dunkel/i);
    expect(useUiStore.getState().theme).toBe('dark');
    expect(window.localStorage.getItem('bonko.theme')).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    await selectRadixOption(user, 'settings-theme-select', /Hell/i);
    expect(useUiStore.getState().theme).toBe('light');
    expect(window.localStorage.getItem('bonko.theme')).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    await selectRadixOption(user, 'settings-theme-select', /Systemeinstellung/i);
    expect(useUiStore.getState().theme).toBe('system');
    expect(window.localStorage.getItem('bonko.theme')).toBe('system');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('toggles Voice Input Mode between VAD and Push-to-Talk and closes Sheet on Escape', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();

    mockNavigatorMediaDevices({
      permissionState: 'granted',
      devices: [createFakeDevice('mic-1', 'audioinput', 'USB Mic')],
    });

    renderSettingsSheet({ onOpenChange });

    const inputModeSwitch = screen.getByTestId('settings-input-mode-switch');
    expect(inputModeSwitch).toHaveAttribute('data-state', 'unchecked');
    expect(useUiStore.getState().voiceInputMode).toBe('vad');

    await user.click(inputModeSwitch);
    expect(useUiStore.getState().voiceInputMode).toBe('ptt');
    expect(inputModeSwitch).toHaveAttribute('data-state', 'checked');

    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('suppresses blank/unlabeled pre-grant devices and shows localized permission notice instead of blank dropdown options', async () => {
    const { enumerateDevices } = mockNavigatorMediaDevices({
      permissionState: 'prompt',
      setSinkIdSupported: true,
      devices: [
        createFakeDevice('', 'audioinput', ''),
        createFakeDevice('default', 'audiooutput', '   '),
        createFakeDevice('', 'videoinput', 'Camera'),
      ],
    });

    renderSettingsSheet();

    await waitFor(() => {
      expect(enumerateDevices).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByTestId('settings-permission-notice')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-mic-select')).not.toBeInTheDocument();
    expect(screen.queryByTestId('settings-cam-select')).not.toBeInTheDocument();
    expect(screen.queryByTestId('settings-speaker-select')).not.toBeInTheDocument();
    expect(useMediaStore.getState().audioInputs).toEqual([]);
    expect(useMediaStore.getState().audioOutputs).toEqual([]);
    expect(useMediaStore.getState().videoInputs).toEqual([]);
  });

  it('refreshes enumerateDevices whenever the Sheet opens (Safari quirk) and calls onSwitchDevice for mic and cam', async () => {
    const user = userEvent.setup();
    const onSwitchDevice = vi.fn();

    const { enumerateDevices } = mockNavigatorMediaDevices({
      permissionState: 'granted',
      setSinkIdSupported: true,
      devices: [
        createFakeDevice('mic-1', 'audioinput', 'Built-in Microphone'),
        createFakeDevice('mic-2', 'audioinput', 'USB Headset Mic'),
        createFakeDevice('cam-1', 'videoinput', 'Integrated Camera'),
        createFakeDevice('cam-2', 'videoinput', 'External Document Cam'),
        createFakeDevice('spk-1', 'audiooutput', 'Built-in Speakers'),
        createFakeDevice('spk-2', 'audiooutput', 'Desk Headphones'),
      ],
    });

    const { rerender } = render(
      <ThemeProvider>
        <SettingsSheet open={false} onSwitchDevice={onSwitchDevice} />
      </ThemeProvider>,
    );

    expect(enumerateDevices).not.toHaveBeenCalled();

    rerender(
      <ThemeProvider>
        <SettingsSheet open={true} onSwitchDevice={onSwitchDevice} />
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(enumerateDevices).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('settings-mic-select')).toBeInTheDocument();
    });

    expect(screen.queryByTestId('settings-permission-notice')).not.toBeInTheDocument();

    await selectRadixOption(user, 'settings-mic-select', 'USB Headset Mic');
    expect(useMediaStore.getState().selectedDeviceIds.audioinput).toBe('mic-2');
    expect(onSwitchDevice).toHaveBeenCalledWith('audioinput', 'mic-2');

    await selectRadixOption(user, 'settings-cam-select', 'External Document Cam');
    expect(useMediaStore.getState().selectedDeviceIds.videoinput).toBe('cam-2');
    expect(onSwitchDevice).toHaveBeenCalledWith('videoinput', 'cam-2');

    await selectRadixOption(user, 'settings-speaker-select', 'Desk Headphones');
    expect(useMediaStore.getState().selectedDeviceIds.audiooutput).toBe('spk-2');
    expect(onSwitchDevice).toHaveBeenCalledWith('audiooutput', 'spk-2');

    // Re-opening triggers a fresh enumerateDevices() call
    rerender(
      <ThemeProvider>
        <SettingsSheet open={false} onSwitchDevice={onSwitchDevice} />
      </ThemeProvider>,
    );
    enumerateDevices.mockResolvedValueOnce([
      createFakeDevice('mic-3', 'audioinput', 'Bluetooth Boom Mic'),
      createFakeDevice('cam-1', 'videoinput', 'Integrated Camera'),
    ]);
    rerender(
      <ThemeProvider>
        <SettingsSheet open={true} onSwitchDevice={onSwitchDevice} />
      </ThemeProvider>,
    );

    await waitFor(() => {
      expect(enumerateDevices).toHaveBeenCalledTimes(2);
      expect(useMediaStore.getState().audioInputs[0]?.label).toBe('Bluetooth Boom Mic');
    });
  });

  it('renders native speaker picker button on Firefox when selectAudioOutput is supported without enumerated outputs', async () => {
    const user = userEvent.setup();
    const selectedSpeaker = createFakeDevice(
      'ff-spk-1',
      'audiooutput',
      'Firefox Studio Monitor',
    );
    const onSelectNativeSpeaker = vi.fn().mockResolvedValue(selectedSpeaker);

    mockNavigatorMediaDevices({
      permissionState: 'granted',
      setSinkIdSupported: false,
      selectAudioOutput: vi.fn().mockResolvedValue(selectedSpeaker),
      devices: [
        createFakeDevice('mic-1', 'audioinput', 'USB Mic'),
        createFakeDevice('cam-1', 'videoinput', 'HD Webcam'),
      ],
    });

    renderSettingsSheet({ onSelectNativeSpeaker });

    await waitFor(() => {
      expect(screen.getByTestId('settings-mic-select')).toBeInTheDocument();
    });

    expect(screen.queryByTestId('settings-speaker-select')).not.toBeInTheDocument();
    const nativeBtn = screen.getByTestId('settings-speaker-native-btn');
    expect(nativeBtn).toBeInTheDocument();
    expect(nativeBtn).toHaveTextContent('Ausgabegerät wählen');

    await user.click(nativeBtn);
    await waitFor(() => {
      expect(onSelectNativeSpeaker).toHaveBeenCalledTimes(1);
      expect(useMediaStore.getState().selectedDeviceIds.audiooutput).toBe('ff-spk-1');
    });
  });

  it('hides the speaker output control cleanly when neither setSinkId nor selectAudioOutput is supported', async () => {
    mockNavigatorMediaDevices({
      permissionState: 'granted',
      setSinkIdSupported: false,
      devices: [
        createFakeDevice('mic-1', 'audioinput', 'Phone Mic'),
        createFakeDevice('cam-1', 'videoinput', 'Front Camera'),
      ],
    });

    renderSettingsSheet();

    await waitFor(() => {
      expect(screen.getByTestId('settings-mic-select')).toBeInTheDocument();
    });

    expect(screen.queryByTestId('settings-speaker-select')).not.toBeInTheDocument();
    expect(screen.queryByTestId('settings-speaker-native-btn')).not.toBeInTheDocument();
    expect(screen.queryByText(/Lautsprecher \/ Ausgabe/i)).not.toBeInTheDocument();
  });

  it('controls open state via uiStore when open prop is omitted and closes on Escape', async () => {
    const user = userEvent.setup();
    mockNavigatorMediaDevices({
      permissionState: 'granted',
      devices: [createFakeDevice('mic-1', 'audioinput', 'Built-in Mic')],
    });

    render(
      <ThemeProvider>
        <SettingsSheet />
      </ThemeProvider>,
    );

    expect(screen.queryByTestId('settings-sheet')).not.toBeInTheDocument();

    act(() => {
      useUiStore.getState().setSettingsOpen(true);
    });

    expect(await screen.findByTestId('settings-sheet')).toBeInTheDocument();

    await user.keyboard('{Escape}');

    await waitFor(() => {
      expect(useUiStore.getState().settingsOpen).toBe(false);
      expect(screen.queryByTestId('settings-sheet')).not.toBeInTheDocument();
    });
  });

  it('contains zero em dashes in rendered SettingsSheet text in both de-AT and en locales', async () => {
    mockNavigatorMediaDevices({
      permissionState: 'granted',
      setSinkIdSupported: true,
      devices: [
        createFakeDevice('mic-1', 'audioinput', 'Built-in Mic'),
        createFakeDevice('spk-1', 'audiooutput', 'Built-in Speakers'),
        createFakeDevice('cam-1', 'videoinput', 'FaceTime HD'),
      ],
    });

    renderSettingsSheet();
    const sheet = await screen.findByTestId('settings-sheet');
    expect(sheet.textContent).not.toContain('—');

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expect(sheet.textContent).not.toContain('—');
  });
});
