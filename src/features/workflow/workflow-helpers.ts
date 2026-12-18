import {
  CheckCircle,
  CircleDashed,
  Clock,
  Lock,
  MinusCircle,
  PlayCircle,
  WarningCircle,
} from '@phosphor-icons/react';
import type { Icon } from '@phosphor-icons/react';
import type { BadgeVariant } from '@/components/ui';
import type {
  AustrianAuthority,
  StepWaitMetadata,
  WorkflowStepId,
  WorkflowStepStatus,
} from '@/domain/einzelunternehmen';
import { AT_EINZELUNTERNEHMEN_2026_RULES } from '@/domain/einzelunternehmen';
import { formatCurrencyEur, type AppLocale } from '@/i18n';
import type { GlossaryI18nKey, WorkflowI18nKey } from '@/i18n/keys';

export interface StepStatusVisualMeta {
  readonly badgeVariant: BadgeVariant;
  readonly containerClassName: string;
  readonly iconClassName: string;
  readonly icon: Icon;
}

export const STEP_STATUS_META: Readonly<Record<WorkflowStepStatus, StepStatusVisualMeta>> = {
  action_required: {
    badgeVariant: 'accent',
    containerClassName: 'border-accent-primary/45 bg-surface-card',
    iconClassName: 'text-accent-primary',
    icon: WarningCircle,
  },
  active: {
    badgeVariant: 'accent',
    containerClassName: 'border-accent-primary bg-surface-card',
    iconClassName: 'text-accent-primary',
    icon: PlayCircle,
  },
  completed: {
    badgeVariant: 'allowed',
    containerClassName: 'border-status-allowed-fg/35 bg-status-allowed-bg/45',
    iconClassName: 'text-status-allowed-fg',
    icon: CheckCircle,
  },
  async_waiting: {
    badgeVariant: 'async',
    containerClassName: 'border-status-async-wait-fg/40 bg-status-async-wait-bg/55',
    iconClassName: 'text-status-async-wait-fg',
    icon: Clock,
  },
  blocked_waiting: {
    badgeVariant: 'blocked',
    containerClassName: 'border-status-blocked-fg/50 bg-status-blocked-bg/70',
    iconClassName: 'text-status-blocked-fg',
    icon: Lock,
  },
  skipped_by_branch: {
    badgeVariant: 'neutral',
    containerClassName: 'border-border-subtle bg-surface-rail/60',
    iconClassName: 'text-text-secondary',
    icon: MinusCircle,
  },
  optional_inactive: {
    badgeVariant: 'neutral',
    containerClassName: 'border-border-subtle bg-surface-card/70',
    iconClassName: 'text-text-secondary',
    icon: CircleDashed,
  },
};

export type GlossaryTermKey =
  | 'idAustria'
  | 'neufogNeufoe2'
  | 'freiesGewerbe'
  | 'befaehigungsnachweis'
  | 'gisa'
  | 'svs'
  | 'databox'
  | 'verf24'
  | 'uidNummer'
  | 'ergaenzungsersuchen'
  | 'elda'
  | 'firmenbuch';

export const STEP_GLOSSARY_TERMS: Readonly<Record<WorkflowStepId, readonly GlossaryTermKey[]>> = {
  id_austria_setup: ['idAustria'],
  neufog_neufoe2: ['neufogNeufoe2'],
  activity_classification: ['freiesGewerbe'],
  qualification_proof: ['befaehigungsnachweis'],
  gewerbeanmeldung_gisa: ['gisa'],
  svs_registration: ['svs'],
  finanzonline_databox_setup: ['databox'],
  finanzamt_verf24: ['verf24'],
  uid_and_ezustellung: ['uidNummer'],
  finanzamt_clarification: ['ergaenzungsersuchen'],
  oegk_elda_employees: ['elda'],
  firmenbuch_eu: ['firmenbuch'],
};

export function getGlossaryKeys(term: GlossaryTermKey): {
  readonly officialKey: GlossaryI18nKey;
  readonly glossKey: GlossaryI18nKey;
  readonly whereKey: GlossaryI18nKey;
} {
  return {
    officialKey: `terms.${term}.official` as GlossaryI18nKey,
    glossKey: `terms.${term}.gloss` as GlossaryI18nKey,
    whereKey: `terms.${term}.where` as GlossaryI18nKey,
  };
}

export function getAuthorityI18nKey(authority: AustrianAuthority): WorkflowI18nKey {
  return `authorities.${authority}` as WorkflowI18nKey;
}

export function getStatusI18nKey(status: WorkflowStepStatus): WorkflowI18nKey {
  return `statuses.${status}` as WorkflowI18nKey;
}

export function computeElapsedDays(startedAtIso: string, nowMs: number = Date.now()): number {
  const startedMs = Date.parse(startedAtIso);
  if (Number.isNaN(startedMs)) {
    return 1;
  }
  const diffDays = Math.floor((nowMs - startedMs) / 86_400_000);
  return Math.max(1, diffDays + 1);
}

export function isWaitOverdue(waitMetadata: StepWaitMetadata, elapsedDays: number): boolean {
  return elapsedDays > waitMetadata.expectedMaxDays;
}

export function getWaitScopeInterpolation(
  blocksScopeKey: string | undefined,
  locale: AppLocale,
): Record<string, string | number> | undefined {
  if (blocksScopeKey === 'waitBlocks.blocksInvoicesOver400UntilUid') {
    return {
      amount: formatCurrencyEur(
        AT_EINZELUNTERNEHMEN_2026_RULES.thresholds.kleinbetragsrechnungGrossEur,
        locale,
      ),
    };
  }
  return undefined;
}
