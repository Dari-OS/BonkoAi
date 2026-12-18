import * as React from 'react';
import {
  Brain,
  CheckCircle,
  CircleDashed,
  Ear,
  HandPalm,
  SpeakerHigh,
  Wrench,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/components/ui';
import type { VoiceI18nKey } from '@/i18n';
import {
  useTurnTakingState,
  type TurnTakingPhase,
} from '@/machines/SessionMachineContext';

interface TurnStateVisualSpec {
  readonly labelKey: VoiceI18nKey;
  readonly containerClass: string;
  readonly renderIcon: () => React.ReactNode;
}

const TURN_STATE_SPECS: Record<TurnTakingPhase, TurnStateVisualSpec> = {
  disabled: {
    labelKey: 'turnStates.disabled',
    containerClass: 'bg-surface-rail text-text-secondary border-border-subtle',
    renderIcon: () => <CircleDashed size={15} weight="bold" aria-hidden="true" />,
  },
  idle: {
    labelKey: 'turnStates.idle',
    containerClass: 'bg-surface-card text-text-primary border-border-control/45',
    renderIcon: () => <CheckCircle size={15} weight="bold" aria-hidden="true" />,
  },
  listening: {
    labelKey: 'turnStates.listening',
    containerClass: 'bg-surface-card text-accent-primary border-accent-primary/50',
    renderIcon: () => <Ear size={15} weight="bold" aria-hidden="true" />,
  },
  thinking: {
    labelKey: 'turnStates.thinking',
    containerClass:
      'bg-status-async-wait-bg text-status-async-wait-fg border-status-async-wait-fg/40',
    renderIcon: () => <Brain size={15} weight="bold" aria-hidden="true" />,
  },
  toolExecuting: {
    labelKey: 'turnStates.toolExecuting',
    containerClass:
      'bg-status-async-wait-bg text-status-async-wait-fg border-status-async-wait-fg/40',
    renderIcon: () => <Wrench size={15} weight="bold" aria-hidden="true" />,
  },
  speaking: {
    labelKey: 'turnStates.speaking',
    containerClass:
      'bg-status-allowed-bg text-status-allowed-fg border-status-allowed-fg/40',
    renderIcon: () => <SpeakerHigh size={15} weight="bold" aria-hidden="true" />,
  },
  interrupted: {
    labelKey: 'turnStates.interrupted',
    containerClass:
      'bg-status-blocked-bg text-status-blocked-fg border-status-blocked-fg/40',
    renderIcon: () => <HandPalm size={15} weight="bold" aria-hidden="true" />,
  },
};

export interface AiTurnStateBadgeProps {
  readonly phase: TurnTakingPhase;
  readonly className?: string;
}

/**
 * Pure presentation stamp for an AI turn-taking phase with explicit icon and
 * localized label (never color alone, zero ambient glow or pulsing dots).
 */
export function AiTurnStateBadge({ phase, className }: AiTurnStateBadgeProps) {
  const { t } = useTranslation('voice');
  const spec = TURN_STATE_SPECS[phase];

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="ai-turn-state"
      data-turn-state={phase}
      className={cn(
        'inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-[6px] border px-2.5 py-1 text-xs font-medium leading-tight transition-colors duration-150',
        spec.containerClass,
        className,
      )}
    >
      <span className="inline-flex shrink-0 items-center justify-center">
        {spec.renderIcon()}
      </span>
      <span className="whitespace-nowrap">{t(spec.labelKey)}</span>
    </div>
  );
}

export interface AiTurnStateIndicatorProps {
  readonly className?: string;
}

/**
 * Subscribes to the XState v5 turnTaking actor snapshot from SessionMachineContext
 * and renders the current turn phase with icon and localized label.
 */
export function AiTurnStateIndicator({ className }: AiTurnStateIndicatorProps) {
  const phase = useTurnTakingState();
  return <AiTurnStateBadge phase={phase} className={className} />;
}
