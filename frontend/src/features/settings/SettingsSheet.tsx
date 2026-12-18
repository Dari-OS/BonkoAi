import * as React from 'react';
import {
  Desktop,
  Microphone,
  Moon,
  SlidersHorizontal,
  SpeakerHigh,
  Sun,
  Translate,
  VideoCamera,
  WarningCircle,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@/app/providers/ThemeProvider';
import {
  probePermission,
  subscribeDeviceChanges,
  type MediaPermissionState,
} from '@/adapters/media/media-device.service';
import {
  supportsNativeOutputPicker,
  supportsSinkSelection,
} from '@/adapters/media/remote-audio-player.service';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Switch,
} from '@/components/ui';
import type { AppLocale } from '@/contracts/protocol';
import { useMediaStore, type MediaDeviceItem, type MediaDeviceKind } from '@/stores/mediaStore';
import { useUiStore, type ThemePreference, type VoiceInputMode } from '@/stores/uiStore';

interface NativeOutputPickerNavigatorMediaDevices extends MediaDevices {
  selectAudioOutput?: (options?: { deviceId?: string }) => Promise<MediaDeviceInfo>;
}

interface DeviceProbeState {
  readonly micPermission: MediaPermissionState;
  readonly camPermission: MediaPermissionState;
  readonly unlabeledAudioInput: boolean;
  readonly unlabeledAudioOutput: boolean;
  readonly unlabeledVideoInput: boolean;
}

const INITIAL_DEVICE_PROBE_STATE: DeviceProbeState = {
  micPermission: 'unknown',
  camPermission: 'unknown',
  unlabeledAudioInput: false,
  unlabeledAudioOutput: false,
  unlabeledVideoInput: false,
};

export interface SettingsSheetProps {
  /** Controlled open state; falls back to `uiStore.settingsOpen` when omitted. */
  readonly open?: boolean;
  /** Controlled open-change handler; falls back to `uiStore.setSettingsOpen` when omitted. */
  readonly onOpenChange?: (open: boolean) => void;
  /** Optional callback invoked when the user switches UI locale to notify an active session. */
  readonly onLocaleChanged?: (locale: AppLocale, syncVoice: boolean) => void;
  /** Optional callback invoked when the user selects a new microphone, camera, or speaker. */
  readonly onSwitchDevice?: (
    kind: MediaDeviceKind,
    deviceId: string,
  ) => Promise<void> | void;
  /** Optional callback invoked by the Firefox native audio output picker button. */
  readonly onSelectNativeSpeaker?: () =>
    | Promise<MediaDeviceInfo | null | void>
    | MediaDeviceInfo
    | null
    | void;
  /** Optional override for speaker `setSinkId` support detection. */
  readonly speakerSelectionSupported?: boolean;
  /** Optional override for Firefox `selectAudioOutput` support detection. */
  readonly nativeOutputPickerSupported?: boolean;
  /** Optional custom handler invoked when the user triggers permission grant from the notice. */
  readonly onRequestPermissions?: () => Promise<void> | void;
}

function isValidDeviceItem(device: MediaDeviceItem): boolean {
  return device.deviceId.trim().length > 0 && device.label.trim().length > 0;
}

function resolveDocumentThemeClass(preference: ThemePreference): void {
  if (typeof document === 'undefined') {
    return;
  }
  const prefersDark =
    preference === 'dark' ||
    (preference === 'system' &&
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', prefersDark);
}

/**
 * Safely reads `ThemeProvider` context when mounted inside one while still
 * allowing standalone renders in isolated tests without crashing.
 */
function useOptionalTheme() {
  try {
    return useTheme();
  } catch {
    return null;
  }
}

/**
 * Slide-over settings sheet for locale + AI voice language sync, Light/Dark/System
 * appearance, VAD/Push-to-Talk mode, and cross-browser audio/video device selection.
 */
export function SettingsSheet({
  open,
  onOpenChange,
  onLocaleChanged,
  onSwitchDevice,
  onSelectNativeSpeaker,
  speakerSelectionSupported: speakerSupportOverride,
  nativeOutputPickerSupported: nativePickerOverride,
  onRequestPermissions,
}: SettingsSheetProps) {
  const { t, i18n } = useTranslation(['settings', 'common', 'voice', 'video', 'modals']);
  const themeCtx = useOptionalTheme();

  const storeOpen = useUiStore((s) => s.settingsOpen);
  const setStoreOpen = useUiStore((s) => s.setSettingsOpen);
  const locale = useUiStore((s) => s.locale);
  const setLocale = useUiStore((s) => s.setLocale);
  const syncVoiceWithUiLocale = useUiStore((s) => s.syncVoiceWithUiLocale);
  const setSyncVoiceWithUiLocale = useUiStore((s) => s.setSyncVoiceWithUiLocale);
  const storeTheme = useUiStore((s) => s.theme);
  const setStoreTheme = useUiStore((s) => s.setTheme);
  const voiceInputMode = useUiStore((s) => s.voiceInputMode);
  const setVoiceInputMode = useUiStore((s) => s.setVoiceInputMode);

  const audioInputs = useMediaStore((s) => s.audioInputs);
  const audioOutputs = useMediaStore((s) => s.audioOutputs);
  const videoInputs = useMediaStore((s) => s.videoInputs);
  const selectedDeviceIds = useMediaStore((s) => s.selectedDeviceIds);
  const targetFps = useMediaStore((s) => s.targetFps);
  const storeSpeakerSelectionSupported = useMediaStore(
    (s) => s.speakerSelectionSupported,
  );
  const setDevices = useMediaStore((s) => s.setDevices);
  const selectDevice = useMediaStore((s) => s.selectDevice);

  const isOpen = open ?? storeOpen;

  const [probeState, setProbeState] = React.useState<DeviceProbeState>(
    INITIAL_DEVICE_PROBE_STATE,
  );

  const localeLabelId = React.useId();
  const localeSelectId = React.useId();
  const voiceSyncLabelId = React.useId();
  const voiceSyncDescId = React.useId();
  const voiceSyncSwitchId = React.useId();
  const themeLabelId = React.useId();
  const themeSelectId = React.useId();
  const voiceModeLabelId = React.useId();
  const voiceModeToggleLabelId = React.useId();
  const voiceModeStatusId = React.useId();
  const voiceModeSwitchId = React.useId();
  const micLabelId = React.useId();
  const micSelectId = React.useId();
  const speakerLabelId = React.useId();
  const speakerSelectId = React.useId();
  const camLabelId = React.useId();
  const camSelectId = React.useId();

  // Keep `uiStore.theme` and `ThemeProvider` aligned in both directions.
  const prevStoreThemeRef = React.useRef<ThemePreference>(storeTheme);
  const prevProviderThemeRef = React.useRef<ThemePreference | null>(
    themeCtx?.preference ?? null,
  );
  const didMountThemeSyncRef = React.useRef(false);

  React.useEffect(() => {
    if (!themeCtx) {
      resolveDocumentThemeClass(storeTheme);
      prevStoreThemeRef.current = storeTheme;
      return;
    }

    if (!didMountThemeSyncRef.current) {
      didMountThemeSyncRef.current = true;
      if (storeTheme !== themeCtx.preference) {
        if (storeTheme !== 'light') {
          prevStoreThemeRef.current = storeTheme;
          prevProviderThemeRef.current = storeTheme;
          themeCtx.setPreference(storeTheme);
        } else {
          prevStoreThemeRef.current = themeCtx.preference;
          prevProviderThemeRef.current = themeCtx.preference;
          setStoreTheme(themeCtx.preference);
        }
      } else {
        prevStoreThemeRef.current = storeTheme;
        prevProviderThemeRef.current = themeCtx.preference;
      }
      return;
    }

    if (storeTheme !== prevStoreThemeRef.current) {
      prevStoreThemeRef.current = storeTheme;
      if (themeCtx.preference !== storeTheme) {
        prevProviderThemeRef.current = storeTheme;
        themeCtx.setPreference(storeTheme);
      }
      return;
    }

    if (themeCtx.preference !== prevProviderThemeRef.current) {
      prevProviderThemeRef.current = themeCtx.preference;
      if (storeTheme !== themeCtx.preference) {
        prevStoreThemeRef.current = themeCtx.preference;
        setStoreTheme(themeCtx.preference);
      }
    }
  }, [setStoreTheme, storeTheme, themeCtx]);

  // Keep `uiStore.locale` aligned if `i18next.changeLanguage` is triggered elsewhere.
  React.useEffect(() => {
    const handleLanguageChanged = (lng: string) => {
      const normalized: AppLocale = lng === 'en' ? 'en' : 'de-AT';
      if (useUiStore.getState().locale !== normalized) {
        setLocale(normalized);
      }
    };
    i18n.on('languageChanged', handleLanguageChanged);
    return () => {
      i18n.off('languageChanged', handleLanguageChanged);
    };
  }, [i18n, setLocale]);

  React.useEffect(() => {
    const currentLng: AppLocale = i18n.language === 'en' ? 'en' : 'de-AT';
    if (currentLng !== locale) {
      void i18n.changeLanguage(locale);
    }
  }, [i18n, locale]);

  // Refresh `enumerateDevices()` on every open (Safari quirk) and while open on `devicechange`.
  const refreshDevices = React.useCallback(async (isCancelled?: () => boolean) => {
    const hasEnumerateDevices =
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaDevices?.enumerateDevices === 'function';

    const [micPermission, camPermission, rawDevices] = await Promise.all([
      probePermission('microphone'),
      probePermission('camera'),
      hasEnumerateDevices
        ? navigator.mediaDevices.enumerateDevices().catch(() => null)
        : Promise.resolve(null),
    ]);

    if (isCancelled?.()) {
      return;
    }

    let unlabeledAudioInput = false;
    let unlabeledAudioOutput = false;
    let unlabeledVideoInput = false;

    if (rawDevices !== null) {
      const normalized: MediaDeviceItem[] = [];
      const seenKeys = new Set<string>();

      for (const device of rawDevices) {
        const deviceId =
          typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
        const label = typeof device.label === 'string' ? device.label.trim() : '';

        if (!deviceId || !label) {
          if (device.kind === 'audioinput') {
            unlabeledAudioInput = true;
          } else if (device.kind === 'audiooutput') {
            unlabeledAudioOutput = true;
          } else if (device.kind === 'videoinput') {
            unlabeledVideoInput = true;
          }
          continue;
        }

        if (
          device.kind !== 'audioinput' &&
          device.kind !== 'audiooutput' &&
          device.kind !== 'videoinput'
        ) {
          continue;
        }

        const dedupeKey = `${device.kind}:${deviceId}`;
        if (seenKeys.has(dedupeKey)) {
          continue;
        }
        seenKeys.add(dedupeKey);
        normalized.push({
          deviceId,
          label,
          kind: device.kind,
        });
      }

      setDevices(normalized);
    }

    setProbeState({
      micPermission,
      camPermission,
      unlabeledAudioInput,
      unlabeledAudioOutput,
      unlabeledVideoInput,
    });
  }, [setDevices]);

  React.useEffect(() => {
    if (!isOpen) {
      return;
    }

    let cancelled = false;
    const isCancelled = () => cancelled;
    void refreshDevices(isCancelled);

    const unsubscribe = subscribeDeviceChanges(() => {
      if (!cancelled) {
        void refreshDevices(isCancelled);
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [isOpen, refreshDevices]);

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      onOpenChange?.(nextOpen);
      if (open === undefined) {
        setStoreOpen(nextOpen);
      }
    },
    [onOpenChange, open, setStoreOpen],
  );

  const handleLocaleChange = React.useCallback(
    (value: string) => {
      if (value !== 'de-AT' && value !== 'en') {
        return;
      }
      setLocale(value);
      void i18n.changeLanguage(value);
      onLocaleChanged?.(value, syncVoiceWithUiLocale);
    },
    [i18n, onLocaleChanged, setLocale, syncVoiceWithUiLocale],
  );

  const handleVoiceSyncChange = React.useCallback(
    (checked: boolean) => {
      setSyncVoiceWithUiLocale(checked);
      onLocaleChanged?.(locale, checked);
    },
    [locale, onLocaleChanged, setSyncVoiceWithUiLocale],
  );

  const handleThemeChange = React.useCallback(
    (value: string) => {
      if (value !== 'light' && value !== 'dark' && value !== 'system') {
        return;
      }
      prevStoreThemeRef.current = value;
      prevProviderThemeRef.current = value;
      setStoreTheme(value);
      if (themeCtx) {
        themeCtx.setPreference(value);
      } else {
        resolveDocumentThemeClass(value);
      }
    },
    [setStoreTheme, themeCtx],
  );

  const handleVoiceInputModeChange = React.useCallback(
    (checked: boolean) => {
      const nextMode: VoiceInputMode = checked ? 'ptt' : 'vad';
      setVoiceInputMode(nextMode);
    },
    [setVoiceInputMode],
  );

  const handleDeviceSelect = React.useCallback(
    (kind: MediaDeviceKind, deviceId: string) => {
      if (!deviceId.trim()) {
        return;
      }
      selectDevice(kind, deviceId);
      if (onSwitchDevice) {
        Promise.resolve(onSwitchDevice(kind, deviceId)).catch(() => {
          // Device switch failures are surfaced by session/media error handlers.
        });
      }
    },
    [onSwitchDevice, selectDevice],
  );

  const handleNativeSpeakerSelect = React.useCallback(async () => {
    try {
      let selected: MediaDeviceInfo | null | void = null;
      if (onSelectNativeSpeaker) {
        selected = await onSelectNativeSpeaker();
      } else if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
        const mediaDevices =
          navigator.mediaDevices as NativeOutputPickerNavigatorMediaDevices;
        selected = await mediaDevices.selectAudioOutput?.();
      }
      if (
        selected &&
        typeof selected === 'object' &&
        'deviceId' in selected &&
        typeof selected.deviceId === 'string' &&
        selected.deviceId.trim().length > 0
      ) {
        selectDevice('audiooutput', selected.deviceId);
        if (onSwitchDevice) {
          Promise.resolve(onSwitchDevice('audiooutput', selected.deviceId)).catch(
            () => {},
          );
        }
      }
    } catch {
      // User dismissal or cancelled native picker requires no error interruption.
    }
  }, [onSelectNativeSpeaker, onSwitchDevice, selectDevice]);

  // Defensively filter out any empty/unlabeled entries even if injected into store directly.
  const validAudioInputs = React.useMemo(
    () => audioInputs.filter(isValidDeviceItem),
    [audioInputs],
  );
  const validAudioOutputs = React.useMemo(
    () => audioOutputs.filter(isValidDeviceItem),
    [audioOutputs],
  );
  const validVideoInputs = React.useMemo(
    () => videoInputs.filter(isValidDeviceItem),
    [videoInputs],
  );

  const hasStoreBlankAudioInput = audioInputs.some((d) => !isValidDeviceItem(d));
  const hasStoreBlankAudioOutput = audioOutputs.some((d) => !isValidDeviceItem(d));
  const hasStoreBlankVideoInput = videoInputs.some((d) => !isValidDeviceItem(d));

  const hasAnyGrantedLabels =
    validAudioInputs.length > 0 ||
    validAudioOutputs.length > 0 ||
    validVideoInputs.length > 0;

  const micNeedsPermission =
    validAudioInputs.length === 0 &&
    (probeState.unlabeledAudioInput ||
      hasStoreBlankAudioInput ||
      probeState.micPermission === 'prompt' ||
      probeState.micPermission === 'denied' ||
      (!hasAnyGrantedLabels && probeState.micPermission !== 'granted'));

  const camNeedsPermission =
    validVideoInputs.length === 0 &&
    (probeState.unlabeledVideoInput ||
      hasStoreBlankVideoInput ||
      probeState.camPermission === 'prompt' ||
      probeState.camPermission === 'denied' ||
      (!hasAnyGrantedLabels && probeState.camPermission !== 'granted'));

  const speakerNeedsPermission =
    validAudioOutputs.length === 0 &&
    (probeState.unlabeledAudioOutput ||
      hasStoreBlankAudioOutput ||
      (!hasAnyGrantedLabels && probeState.micPermission !== 'granted'));

  const showPermissionNotice =
    micNeedsPermission ||
    camNeedsPermission ||
    probeState.unlabeledAudioInput ||
    probeState.unlabeledAudioOutput ||
    probeState.unlabeledVideoInput ||
    hasStoreBlankAudioInput ||
    hasStoreBlankAudioOutput ||
    hasStoreBlankVideoInput;

  const nativePickerSupported =
    nativePickerOverride ?? supportsNativeOutputPicker();
  const sinkSelectionSupported =
    speakerSupportOverride ??
    (supportsSinkSelection() ||
      (storeSpeakerSelectionSupported && !nativePickerSupported));

  const showNativeSpeakerPicker =
    nativePickerSupported && validAudioOutputs.length === 0;
  const showSpeakerSelect =
    !showNativeSpeakerPicker &&
    sinkSelectionSupported &&
    validAudioOutputs.length > 0;
  const showSpeakerNoDevices =
    !showNativeSpeakerPicker &&
    sinkSelectionSupported &&
    validAudioOutputs.length === 0 &&
    !speakerNeedsPermission;

  const selectedMicValue =
    selectedDeviceIds.audioinput &&
    validAudioInputs.some((d) => d.deviceId === selectedDeviceIds.audioinput)
      ? selectedDeviceIds.audioinput
      : '';

  const selectedSpeakerValue =
    selectedDeviceIds.audiooutput &&
    validAudioOutputs.some((d) => d.deviceId === selectedDeviceIds.audiooutput)
      ? selectedDeviceIds.audiooutput
      : '';

  const selectedCamValue =
    selectedDeviceIds.videoinput &&
    validVideoInputs.some((d) => d.deviceId === selectedDeviceIds.videoinput)
      ? selectedDeviceIds.videoinput
      : '';

  const activeTheme: ThemePreference = themeCtx?.preference ?? storeTheme;
  const effectiveFps = targetFps > 0 ? targetFps : 2;

  return (
    <Sheet open={isOpen} onOpenChange={handleOpenChange}>
      <SheetContent side="right" data-testid="settings-sheet">
        <SheetHeader>
          <SheetTitle>{t('settings:title')}</SheetTitle>
          <SheetDescription className="de-compound-wrap">
            {t('settings:description')}
          </SheetDescription>
        </SheetHeader>

        <div className="mt-6 flex flex-col gap-6 pb-4">
          {/* Language & Voice Sync */}
          <section aria-labelledby={localeLabelId} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label
                id={localeLabelId}
                htmlFor={localeSelectId}
                className="flex items-center gap-2 text-sm font-semibold text-text-primary"
              >
                <Translate
                  size={16}
                  weight="bold"
                  className="shrink-0 text-accent-primary"
                  aria-hidden="true"
                />
                <span>{t('settings:language.label')}</span>
              </label>
              <Select value={locale} onValueChange={handleLocaleChange}>
                <SelectTrigger
                  id={localeSelectId}
                  data-testid="settings-locale-select"
                  aria-labelledby={localeLabelId}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="de-AT">
                    {t('settings:language.deAtOption')}
                  </SelectItem>
                  <SelectItem value="en">
                    {t('settings:language.enOption')}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex min-h-11 items-start justify-between gap-4 rounded-[10px] border border-border-subtle bg-surface-rail px-3.5 py-2.5">
              <div className="flex flex-col gap-0.5">
                <label
                  id={voiceSyncLabelId}
                  htmlFor={voiceSyncSwitchId}
                  className="text-sm font-medium text-text-primary de-compound-wrap"
                >
                  {t('settings:language.syncVoiceLabel')}
                </label>
                <p
                  id={voiceSyncDescId}
                  className="text-xs leading-relaxed text-text-secondary de-compound-wrap"
                >
                  {t('settings:language.syncVoiceDescription')}
                </p>
              </div>
              <Switch
                id={voiceSyncSwitchId}
                data-testid="settings-voice-sync-switch"
                checked={syncVoiceWithUiLocale}
                onCheckedChange={handleVoiceSyncChange}
                aria-labelledby={voiceSyncLabelId}
                aria-describedby={voiceSyncDescId}
                className="mt-0.5"
              />
            </div>
          </section>

          {/* Appearance Theme */}
          <section
            aria-labelledby={themeLabelId}
            className="flex flex-col gap-1.5 border-t border-border-subtle pt-5"
          >
            <label
              id={themeLabelId}
              htmlFor={themeSelectId}
              className="flex items-center gap-2 text-sm font-semibold text-text-primary"
            >
              {activeTheme === 'dark' ? (
                <Moon
                  size={16}
                  weight="bold"
                  className="shrink-0 text-accent-primary"
                  aria-hidden="true"
                />
              ) : activeTheme === 'system' ? (
                <Desktop
                  size={16}
                  weight="bold"
                  className="shrink-0 text-accent-primary"
                  aria-hidden="true"
                />
              ) : (
                <Sun
                  size={16}
                  weight="bold"
                  className="shrink-0 text-accent-primary"
                  aria-hidden="true"
                />
              )}
              <span>{t('settings:appearance.label')}</span>
            </label>
            <Select value={activeTheme} onValueChange={handleThemeChange}>
              <SelectTrigger
                id={themeSelectId}
                data-testid="settings-theme-select"
                aria-labelledby={themeLabelId}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="light">
                  {t('settings:appearance.lightOption')}
                </SelectItem>
                <SelectItem value="dark">
                  {t('settings:appearance.darkOption')}
                </SelectItem>
                <SelectItem value="system">
                  {t('settings:appearance.systemOption')}
                </SelectItem>
              </SelectContent>
            </Select>
          </section>

          {/* Voice Input Mode */}
          <section
            aria-labelledby={voiceModeLabelId}
            className="flex flex-col gap-2.5 border-t border-border-subtle pt-5"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-text-primary">
              <SlidersHorizontal
                size={16}
                weight="bold"
                className="shrink-0 text-accent-primary"
                aria-hidden="true"
              />
              <span id={voiceModeLabelId}>{t('settings:audio.voiceModeLabel')}</span>
            </div>

            <div className="flex min-h-11 items-center justify-between gap-4 rounded-[10px] border border-border-subtle bg-surface-rail px-3.5 py-2.5">
              <div className="flex flex-col gap-0.5">
                <label
                  id={voiceModeToggleLabelId}
                  htmlFor={voiceModeSwitchId}
                  className="text-sm font-medium text-text-primary de-compound-wrap"
                >
                  {t('settings:audio.pttOption')}
                </label>
                <p
                  id={voiceModeStatusId}
                  className="text-xs leading-relaxed text-text-secondary de-compound-wrap"
                >
                  {voiceInputMode === 'ptt'
                    ? t('voice:controls.pttHoldHint')
                    : t('settings:audio.vadOption')}
                </p>
              </div>
              <Switch
                id={voiceModeSwitchId}
                data-testid="settings-input-mode-switch"
                checked={voiceInputMode === 'ptt'}
                onCheckedChange={handleVoiceInputModeChange}
                aria-labelledby={voiceModeToggleLabelId}
                aria-describedby={voiceModeStatusId}
              />
            </div>
          </section>

          {/* Audio & Video Devices */}
          <section className="flex flex-col gap-4 border-t border-border-subtle pt-5">
            {showPermissionNotice ? (
              <Alert variant="neutral" data-testid="settings-permission-notice">
                <WarningCircle
                  size={18}
                  weight="bold"
                  className="mt-0.5 shrink-0 text-accent-primary"
                  aria-hidden="true"
                />
                <div className="flex flex-1 flex-col gap-2">
                  <AlertTitle>{t('modals:permissionsPreflight.title')}</AlertTitle>
                  <AlertDescription className="text-text-secondary de-compound-wrap">
                    {t('modals:permissionsPreflight.description')}
                  </AlertDescription>
                  {onRequestPermissions ? (
                    <div>
                      <Button
                        size="sm"
                        variant="outline"
                        data-testid="settings-request-permissions-btn"
                        onClick={() => {
                          void Promise.resolve(onRequestPermissions()).finally(() => {
                            void refreshDevices();
                          });
                        }}
                      >
                        {t('common:actions.retry')}
                      </Button>
                    </div>
                  ) : null}
                </div>
              </Alert>
            ) : null}

            {/* Microphone Selector */}
            <div className="flex flex-col gap-1.5">
              <label
                id={micLabelId}
                htmlFor={micSelectId}
                className="flex items-center gap-2 text-sm font-semibold text-text-primary"
              >
                <Microphone
                  size={16}
                  weight="bold"
                  className="shrink-0 text-accent-primary"
                  aria-hidden="true"
                />
                <span>{t('settings:audio.micSelectLabel')}</span>
              </label>
              {validAudioInputs.length > 0 ? (
                <Select
                  value={selectedMicValue}
                  onValueChange={(id) => handleDeviceSelect('audioinput', id)}
                >
                  <SelectTrigger
                    id={micSelectId}
                    data-testid="settings-mic-select"
                    aria-labelledby={micLabelId}
                  >
                    <SelectValue placeholder={t('settings:audio.defaultDevice')} />
                  </SelectTrigger>
                  <SelectContent>
                    {validAudioInputs.map((device) => (
                      <SelectItem key={device.deviceId} value={device.deviceId}>
                        {device.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : !micNeedsPermission ? (
                <p className="text-sm text-text-secondary de-compound-wrap">
                  {t('settings:audio.noDevicesFound')}
                </p>
              ) : null}
            </div>

            {/* Audio Output / Speaker Selector (feature-detected cross-browser rule) */}
            {showSpeakerSelect || showNativeSpeakerPicker || showSpeakerNoDevices ? (
              <div className="flex flex-col gap-1.5">
                <label
                  id={speakerLabelId}
                  htmlFor={showSpeakerSelect ? speakerSelectId : undefined}
                  className="flex items-center gap-2 text-sm font-semibold text-text-primary"
                >
                  <SpeakerHigh
                    size={16}
                    weight="bold"
                    className="shrink-0 text-accent-primary"
                    aria-hidden="true"
                  />
                  <span>{t('settings:audio.speakerSelectLabel')}</span>
                </label>

                {showSpeakerSelect ? (
                  <Select
                    value={selectedSpeakerValue}
                    onValueChange={(id) => handleDeviceSelect('audiooutput', id)}
                  >
                    <SelectTrigger
                      id={speakerSelectId}
                      data-testid="settings-speaker-select"
                      aria-labelledby={speakerLabelId}
                    >
                      <SelectValue placeholder={t('settings:audio.defaultDevice')} />
                    </SelectTrigger>
                    <SelectContent>
                      {validAudioOutputs.map((device) => (
                        <SelectItem key={device.deviceId} value={device.deviceId}>
                          {device.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : showNativeSpeakerPicker ? (
                  <div>
                    <Button
                      variant="outline"
                      size="md"
                      data-testid="settings-speaker-native-btn"
                      onClick={() => {
                        void handleNativeSpeakerSelect();
                      }}
                    >
                      <SpeakerHigh size={16} weight="bold" aria-hidden="true" />
                      <span>{t('settings:audio.speakerChangeButton')}</span>
                    </Button>
                  </div>
                ) : (
                  <p className="text-sm text-text-secondary de-compound-wrap">
                    {t('settings:audio.noDevicesFound')}
                  </p>
                )}
              </div>
            ) : null}

            {/* Camera Selector */}
            <div className="flex flex-col gap-1.5">
              <label
                id={camLabelId}
                htmlFor={camSelectId}
                className="flex items-center gap-2 text-sm font-semibold text-text-primary"
              >
                <VideoCamera
                  size={16}
                  weight="bold"
                  className="shrink-0 text-accent-primary"
                  aria-hidden="true"
                />
                <span>{t('settings:video.cameraSelectLabel')}</span>
              </label>
              {validVideoInputs.length > 0 ? (
                <Select
                  value={selectedCamValue}
                  onValueChange={(id) => handleDeviceSelect('videoinput', id)}
                >
                  <SelectTrigger
                    id={camSelectId}
                    data-testid="settings-cam-select"
                    aria-labelledby={camLabelId}
                  >
                    <SelectValue placeholder={t('settings:audio.defaultDevice')} />
                  </SelectTrigger>
                  <SelectContent>
                    {validVideoInputs.map((device) => (
                      <SelectItem key={device.deviceId} value={device.deviceId}>
                        {device.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : !camNeedsPermission ? (
                <p className="text-sm text-text-secondary de-compound-wrap">
                  {t('settings:video.noCameraFound')}
                </p>
              ) : null}

              <p className="text-xs leading-relaxed text-text-secondary tabular-nums de-compound-wrap">
                {t('settings:video.fpsInfoLabel', { fps: effectiveFps })}
              </p>
            </div>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}
