import { useEffect, useState, type ReactNode } from 'react';
import {
  Clock,
  FastForward,
  GitDiff,
  Lightning,
  MicrophoneSlash,
  Monitor,
  Pause,
  Play,
  Plugs,
  SkipForward,
  Sliders,
  SpeakerSlash,
  Stop,
  WifiSlash,
  Wrench,
} from '@phosphor-icons/react';
import type { AppLocale } from '@/contracts';
import {
  Badge,
  Button,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  cn,
} from '@/components/ui';
import type { ScenarioPlayerStatus, ScenarioSpeed } from './scenario-player';
import {
  MOCK_SCENARIO_SUMMARIES,
  type MockScenarioId,
  type MockScenarioSummary,
} from './scenarios';

export type MockFaultId =
  | 'mid_speech_barge_in'
  | 'ai_observing_screen'
  | 'network_drop_replay'
  | 'autoplay_blocked'
  | 'idle_warning_10s'
  | 'permission_denied'
  | 'hardware_unplugged'
  | 'workflow_occ_conflict';

export interface MockFaultOption {
  readonly id: MockFaultId;
  readonly label: string;
  readonly icon: ReactNode;
}

export const MOCK_FAULT_OPTIONS: readonly MockFaultOption[] = [
  {
    id: 'mid_speech_barge_in',
    label: 'Mid-Speech Barge-In',
    icon: <Lightning size={15} weight="bold" aria-hidden="true" />,
  },
  {
    id: 'ai_observing_screen',
    label: 'AI Observing Screen',
    icon: <Monitor size={15} weight="bold" aria-hidden="true" />,
  },
  {
    id: 'network_drop_replay',
    label: 'Network Drop + Seq Replay',
    icon: <WifiSlash size={15} weight="bold" aria-hidden="true" />,
  },
  {
    id: 'autoplay_blocked',
    label: 'Autoplay Blocked',
    icon: <SpeakerSlash size={15} weight="bold" aria-hidden="true" />,
  },
  {
    id: 'idle_warning_10s',
    label: 'Idle Warning (10s)',
    icon: <Clock size={15} weight="bold" aria-hidden="true" />,
  },
  {
    id: 'permission_denied',
    label: 'Permission Denied',
    icon: <MicrophoneSlash size={15} weight="bold" aria-hidden="true" />,
  },
  {
    id: 'hardware_unplugged',
    label: 'Hardware Unplugged',
    icon: <Plugs size={15} weight="bold" aria-hidden="true" />,
  },
  {
    id: 'workflow_occ_conflict',
    label: 'Workflow OCC Conflict',
    icon: <GitDiff size={15} weight="bold" aria-hidden="true" />,
  },
];

const SPEED_OPTIONS: readonly { readonly value: ScenarioSpeed; readonly label: string }[] = [
  { value: 0.5, label: '0.5x' },
  { value: 1, label: '1x' },
  { value: 2, label: '2x' },
  { value: 3, label: '3x' },
  { value: 'instant', label: 'Instant' },
];

export interface MockDevToolsDrawerProps {
  readonly scenarios?: readonly MockScenarioSummary[];
  readonly activeScenarioId?: MockScenarioId | null;
  readonly activeLocale?: AppLocale;
  readonly playerStatus?: ScenarioPlayerStatus;
  readonly currentStepIndex?: number;
  readonly speed?: ScenarioSpeed;
  readonly latencyMs: number;
  readonly isConnected: boolean;
  readonly defaultOpen?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly onRunScenario: (scenarioId: MockScenarioId, locale?: AppLocale) => void;
  readonly onPauseScenario?: () => void;
  readonly onResumeScenario?: () => void;
  readonly onStopScenario?: () => void;
  readonly onJumpToStep?: (stepIndex: number) => void;
  readonly onJumpToEnd?: () => void;
  readonly onSpeedChange?: (speed: ScenarioSpeed) => void;
  readonly onLatencyChange: (latencyMs: number) => void;
  readonly onInjectFault: (faultId: MockFaultId) => void;
}

const STATUS_BADGE_VARIANT: Record<ScenarioPlayerStatus, 'neutral' | 'accent' | 'async' | 'allowed'> = {
  idle: 'neutral',
  playing: 'accent',
  paused: 'async',
  completed: 'allowed',
};

const STATUS_LABEL: Record<ScenarioPlayerStatus, string> = {
  idle: 'Idle',
  playing: 'Playing',
  paused: 'Paused',
  completed: 'Completed',
};

export function MockDevToolsDrawer({
  scenarios = MOCK_SCENARIO_SUMMARIES,
  activeScenarioId = null,
  activeLocale = 'de-AT',
  playerStatus = 'idle',
  currentStepIndex = -1,
  speed = 1,
  latencyMs,
  isConnected,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  onRunScenario,
  onPauseScenario,
  onResumeScenario,
  onStopScenario,
  onJumpToStep,
  onJumpToEnd,
  onSpeedChange,
  onLatencyChange,
  onInjectFault,
}: MockDevToolsDrawerProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isOpen = controlledOpen ?? uncontrolledOpen;

  const setOpen = (nextOpen: boolean) => {
    if (controlledOpen === undefined) {
      setUncontrolledOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === 'm') {
        event.preventDefault();
        setOpen(!isOpen);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  });

  const activeScenario =
    scenarios.find((scenario) => scenario.id === activeScenarioId) ?? null;

  return (
    <>
      <div className="fixed bottom-3 right-3 z-40 hidden sm:block">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="mock-devtools-toggle"
          aria-expanded={isOpen}
          aria-controls="mock-devtools-sheet"
          onClick={() => setOpen(!isOpen)}
          className="shadow-sm"
        >
          <Wrench size={16} weight="bold" aria-hidden="true" />
          <span>Mock DevTools</span>
          <span className="hidden font-mono text-[11px] text-text-secondary sm:inline">
            Ctrl+Shift+M
          </span>
        </Button>
      </div>

      <Sheet open={isOpen} onOpenChange={setOpen}>
        <SheetContent
          id="mock-devtools-sheet"
          side="right"
          data-testid="mock-devtools-drawer"
          closeLabel="Close Mock DevTools"
          className="w-[min(96vw,460px)] gap-5"
        >
          <SheetHeader>
            <div className="flex flex-wrap items-center gap-2">
              <SheetTitle>Mock DevTools</SheetTitle>
              <Badge variant={isConnected ? 'allowed' : 'neutral'}>
                {isConnected ? 'Connected' : 'Disconnected'}
              </Badge>
              <Badge variant={STATUS_BADGE_VARIANT[playerStatus]}>
                {STATUS_LABEL[playerStatus]}
              </Badge>
            </div>
            <SheetDescription>
              Deterministic Austrian founding scenarios, timeline controls, and transport fault injection.
            </SheetDescription>
          </SheetHeader>

          <section aria-labelledby="mock-scenarios-heading" className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3
                id="mock-scenarios-heading"
                className="text-sm font-semibold text-text-primary"
              >
                Austrian Legal Scenarios
              </h3>
              <Badge variant="neutral" className="font-mono">
                {activeLocale}
              </Badge>
            </div>

            <div className="flex flex-col gap-2">
              {scenarios.map((scenario) => {
                const isSelected = scenario.id === activeScenarioId;
                return (
                  <button
                    key={scenario.id}
                    type="button"
                    data-testid={`mock-scenario-${scenario.id}`}
                    aria-pressed={isSelected}
                    onClick={() => onRunScenario(scenario.id, activeLocale)}
                    className={cn(
                      'flex w-full flex-col gap-1 rounded-[10px] border p-3 text-left transition-colors duration-150',
                      isSelected
                        ? 'border-accent-primary bg-surface-rail'
                        : 'border-border-subtle bg-surface-card hover:bg-surface-rail',
                    )}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-text-primary">
                        {scenario.title[activeLocale]}
                      </span>
                      <Badge variant="accent" className="shrink-0 font-mono">
                        {scenario.badge}
                      </Badge>
                    </div>
                    <span className="text-xs leading-relaxed text-text-secondary">
                      {scenario.summary[activeLocale]}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section
            aria-labelledby="mock-playback-heading"
            className="flex flex-col gap-3 border-t border-border-subtle pt-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3
                id="mock-playback-heading"
                className="flex items-center gap-1.5 text-sm font-semibold text-text-primary"
              >
                <Sliders size={15} weight="bold" aria-hidden="true" />
                <span>Timeline &amp; Speed</span>
              </h3>
              <div className="flex items-center gap-1.5">
                {playerStatus === 'paused' ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-testid="mock-resume-btn"
                    onClick={onResumeScenario}
                    disabled={!onResumeScenario}
                  >
                    <Play size={14} weight="bold" aria-hidden="true" />
                    <span>Resume</span>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-testid="mock-pause-btn"
                    onClick={onPauseScenario}
                    disabled={!onPauseScenario || playerStatus !== 'playing'}
                  >
                    <Pause size={14} weight="bold" aria-hidden="true" />
                    <span>Pause</span>
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="mock-stop-btn"
                  onClick={onStopScenario}
                  disabled={!onStopScenario || playerStatus === 'idle'}
                >
                  <Stop size={14} weight="bold" aria-hidden="true" />
                  <span>Stop</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  data-testid="mock-jump-end"
                  onClick={onJumpToEnd}
                  disabled={!onJumpToEnd || !activeScenarioId}
                >
                  <FastForward size={14} weight="bold" aria-hidden="true" />
                  <span>Jump to End</span>
                </Button>
              </div>
            </div>

            <div
              role="group"
              aria-label="Scenario playback speed"
              className="flex flex-wrap gap-1.5"
            >
              {SPEED_OPTIONS.map((option) => (
                <Button
                  key={String(option.value)}
                  type="button"
                  size="sm"
                  variant={speed === option.value ? 'primary' : 'outline'}
                  data-testid={`mock-speed-${String(option.value)}`}
                  aria-pressed={speed === option.value}
                  onClick={() => onSpeedChange?.(option.value)}
                  disabled={!onSpeedChange}
                  className="font-mono"
                >
                  {option.label}
                </Button>
              ))}
            </div>

            {activeScenario ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-text-secondary">
                  Step Jump ({activeScenario.title[activeLocale]})
                </span>
                <div className="flex flex-col gap-1.5">
                  {activeScenario.steps.map((step, index) => (
                    <Button
                      key={step.id}
                      type="button"
                      size="sm"
                      variant={currentStepIndex === index ? 'primary' : 'outline'}
                      data-testid={`mock-jump-step-${index}`}
                      onClick={() => onJumpToStep?.(index)}
                      disabled={!onJumpToStep}
                      className="justify-start text-left"
                    >
                      <SkipForward size={14} weight="bold" aria-hidden="true" />
                      <span className="truncate">{step.label[activeLocale]}</span>
                    </Button>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-xs text-text-secondary">
                Select a scenario above to enable step-by-step jump controls.
              </p>
            )}

            <div className="flex flex-col gap-1.5 pt-1">
              <div className="flex items-center justify-between text-xs">
                <label
                  htmlFor="mock-latency-slider"
                  className="font-medium text-text-primary"
                >
                  Simulated Latency (0 to 1500 ms)
                </label>
                <span className="font-mono tabular-nums text-text-secondary">
                  {latencyMs} ms
                </span>
              </div>
              <input
                id="mock-latency-slider"
                data-testid="mock-latency-slider"
                type="range"
                min={0}
                max={1500}
                step={50}
                value={latencyMs}
                onChange={(event) => onLatencyChange(Number(event.target.value))}
                className="w-full accent-accent-primary"
              />
            </div>
          </section>

          <section
            aria-labelledby="mock-faults-heading"
            className="flex flex-col gap-2.5 border-t border-border-subtle pt-4"
          >
            <h3
              id="mock-faults-heading"
              className="text-sm font-semibold text-text-primary"
            >
              Fault &amp; Edge-Case Injection
            </h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {MOCK_FAULT_OPTIONS.map((fault) => (
                <Button
                  key={fault.id}
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid={`mock-fault-${fault.id}`}
                  onClick={() => onInjectFault(fault.id)}
                  className="justify-start text-left"
                >
                  {fault.icon}
                  <span className="truncate">{fault.label}</span>
                </Button>
              ))}
            </div>
          </section>
        </SheetContent>
      </Sheet>
    </>
  );
}
