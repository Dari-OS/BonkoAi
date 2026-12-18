import type { WorkflowStepRuntimeState } from '@/contracts/workflow';
import type { WorkflowI18nKey } from '../../i18n/keys';
import { calculateLegalStatus } from './permissions';
import { getEinzelunternehmenRules } from './rules';
import {
  WORKFLOW_PHASES,
  WORKFLOW_STEPS,
  WORKFLOW_STEP_DEFINITIONS,
} from './steps';
import {
  WORKFLOW_STEP_IDS,
  type AustrianAuthority,
  type DerivedLegalStatus,
  type EinzelunternehmenFacts,
  type EinzelunternehmenRules2026,
  type StepWaitMetadata,
  type WorkflowPhaseId,
  type WorkflowStepId,
  type WorkflowStepStatus,
} from './types';

export interface StepOverride {
  readonly status?: WorkflowStepStatus;
  readonly waitMetadata?: StepWaitMetadata;
  readonly skipReasonKey?: string;
  readonly aiNote?: string;
  readonly referenceNumber?: string;
  readonly submittedAt?: string;
  readonly updatedAt?: string;
  readonly updatedBy?: 'agent' | 'user' | 'system';
}

export type StepOverridesMap = Partial<
  Record<WorkflowStepId, StepOverride | WorkflowStepRuntimeState>
>;

export interface ResolveWorkflowOptions {
  readonly rules?: EinzelunternehmenRules2026;
  readonly nowIso?: string;
}

export interface PhaseProgressSummary {
  readonly completed: number;
  readonly total: number;
}

export interface WorkflowResolutionResult {
  readonly steps: Record<WorkflowStepId, WorkflowStepRuntimeState>;
  readonly legalStatus: DerivedLegalStatus;
  readonly activeStepId: WorkflowStepId | null;
  readonly phaseProgress: Readonly<Record<WorkflowPhaseId, PhaseProgressSummary>>;
}

const DEFAULT_NOW_ISO = '2026-04-01T00:00:00.000Z';

function extractStickyOverride(
  raw: StepOverride | WorkflowStepRuntimeState | undefined,
): StepOverride | undefined {
  if (!raw) {
    return undefined;
  }

  const isSystemDerivedTransient =
    raw.updatedBy === 'system' &&
    (raw.status === 'action_required' ||
      raw.status === 'active' ||
      raw.status === 'skipped_by_branch' ||
      raw.status === 'optional_inactive');

  if (isSystemDerivedTransient) {
    return raw.aiNote !== undefined ? { aiNote: raw.aiNote } : undefined;
  }

  return raw;
}

function getReferenceNumber(override: StepOverride | undefined): string | undefined {
  return override?.referenceNumber ?? override?.waitMetadata?.referenceNumber;
}

function createWaitMetadata(params: {
  readonly override: StepOverride | undefined;
  readonly nowIso: string;
  readonly authority: AustrianAuthority;
  readonly expectedMinDays: number;
  readonly expectedMaxDays: number;
  readonly blocking: boolean;
  readonly documentExpectedKey: WorkflowI18nKey;
  readonly blocksScopeKey?: WorkflowI18nKey;
}): StepWaitMetadata {
  const referenceNumber = getReferenceNumber(params.override);
  const startedAt =
    params.override?.waitMetadata?.startedAt ??
    params.override?.submittedAt ??
    params.nowIso;

  return {
    startedAt,
    expectedMinDays: params.expectedMinDays,
    expectedMaxDays: params.expectedMaxDays,
    blocking: params.blocking,
    authority: params.authority,
    documentExpectedKey: params.documentExpectedKey,
    ...(params.blocksScopeKey !== undefined ? { blocksScopeKey: params.blocksScopeKey } : {}),
    ...(referenceNumber !== undefined ? { referenceNumber } : {}),
  };
}

function buildStepState(params: {
  readonly stepId: WorkflowStepId;
  readonly status: WorkflowStepStatus;
  readonly override: StepOverride | undefined;
  readonly nowIso: string;
  readonly waitMetadata?: StepWaitMetadata;
  readonly skipReasonKey?: WorkflowI18nKey;
  readonly forceSystemUpdate?: boolean;
}): WorkflowStepRuntimeState {
  const updatedAt =
    !params.forceSystemUpdate && params.override?.updatedAt
      ? params.override.updatedAt
      : params.nowIso;
  const updatedBy =
    !params.forceSystemUpdate && params.override?.updatedBy
      ? params.override.updatedBy
      : 'system';

  return {
    stepId: params.stepId,
    status: params.status,
    ...(params.waitMetadata !== undefined ? { waitMetadata: params.waitMetadata } : {}),
    ...(params.skipReasonKey !== undefined ? { skipReasonKey: params.skipReasonKey } : {}),
    ...(params.override?.aiNote !== undefined ? { aiNote: params.override.aiNote } : {}),
    updatedAt,
    updatedBy,
  };
}

function isWaitStatus(status: WorkflowStepStatus | undefined): boolean {
  return status === 'async_waiting' || status === 'blocked_waiting';
}

function resolveSingleStep(
  stepId: WorkflowStepId,
  facts: EinzelunternehmenFacts,
  override: StepOverride | undefined,
  rules: EinzelunternehmenRules2026,
  nowIso: string,
): WorkflowStepRuntimeState {
  const requestedStatus = override?.status;

  switch (stepId) {
    case 'id_austria_setup': {
      if (requestedStatus === 'completed') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      if (facts.idAustriaStatus === 'full') {
        return buildStepState({
          stepId,
          status: 'skipped_by_branch',
          override,
          nowIso,
          skipReasonKey: 'skipReasons.idAustriaAlreadyFull',
          forceSystemUpdate: true,
        });
      }
      if (isWaitStatus(requestedStatus)) {
        return buildStepState({
          stepId,
          status: 'async_waiting',
          override,
          nowIso,
          waitMetadata: createWaitMetadata({
            override,
            nowIso,
            authority: 'ID_AUSTRIA_LPD_BH',
            expectedMinDays: 1,
            expectedMaxDays: 14,
            blocking: false,
            documentExpectedKey: 'waitDocuments.idAustriaActivation',
            blocksScopeKey: 'waitBlocks.noneNonBlocking',
          }),
        });
      }
      if (requestedStatus === 'active') {
        return buildStepState({ stepId, status: 'active', override, nowIso });
      }
      return buildStepState({ stepId, status: 'action_required', override, nowIso });
    }

    case 'neufog_neufoe2': {
      if (facts.isFirstTimeFounder === false) {
        return buildStepState({
          stepId,
          status: 'skipped_by_branch',
          override,
          nowIso,
          skipReasonKey: 'skipReasons.notFirstTimeFounder',
          forceSystemUpdate: true,
        });
      }
      const isNonGewoWithoutExtras =
        (facts.tradeCategory === 'neuer_selbststaendiger' ||
          facts.tradeCategory === 'freier_beruf') &&
        facts.plansEmployees !== true &&
        facts.wantsFantasyName !== true;

      if (isNonGewoWithoutExtras) {
        if (requestedStatus === 'completed') {
          return buildStepState({ stepId, status: 'completed', override, nowIso });
        }
        return buildStepState({
          stepId,
          status: 'optional_inactive',
          override,
          nowIso,
          forceSystemUpdate: true,
        });
      }
      if (requestedStatus === 'completed') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      if (requestedStatus === 'active') {
        return buildStepState({ stepId, status: 'active', override, nowIso });
      }
      return buildStepState({ stepId, status: 'action_required', override, nowIso });
    }

    case 'activity_classification': {
      if (requestedStatus === 'completed') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      if (requestedStatus === 'active') {
        return buildStepState({ stepId, status: 'active', override, nowIso });
      }
      if (facts.tradeCategory !== 'unknown') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      return buildStepState({ stepId, status: 'action_required', override, nowIso });
    }

    case 'qualification_proof': {
      if (facts.tradeCategory === 'freies_gewerbe') {
        return buildStepState({
          stepId,
          status: 'skipped_by_branch',
          override,
          nowIso,
          skipReasonKey: 'skipReasons.noQualificationNeededForFreeTrade',
          forceSystemUpdate: true,
        });
      }
      if (facts.tradeCategory === 'neuer_selbststaendiger') {
        return buildStepState({
          stepId,
          status: 'skipped_by_branch',
          override,
          nowIso,
          skipReasonKey: 'skipReasons.noGisaForNeuerSelbststaendiger',
          forceSystemUpdate: true,
        });
      }
      if (facts.tradeCategory === 'freier_beruf') {
        return buildStepState({
          stepId,
          status: 'skipped_by_branch',
          override,
          nowIso,
          skipReasonKey: 'skipReasons.noGisaForFreierBeruf',
          forceSystemUpdate: true,
        });
      }
      if (facts.tradeCategory === 'unknown') {
        if (requestedStatus === 'completed') {
          return buildStepState({ stepId, status: 'completed', override, nowIso });
        }
        return buildStepState({ stepId, status: 'action_required', override, nowIso });
      }

      if (facts.qualificationProof === 'available' || requestedStatus === 'completed') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      if (isWaitStatus(requestedStatus)) {
        return buildStepState({
          stepId,
          status: 'blocked_waiting',
          override,
          nowIso,
          waitMetadata: createWaitMetadata({
            override,
            nowIso,
            authority: 'GISA_BH',
            expectedMinDays: 14,
            expectedMaxDays: rules.deadlinesDays.gewoAuthorityMaxDays,
            blocking: true,
            documentExpectedKey: 'waitDocuments.gisaExtract',
            blocksScopeKey: 'waitBlocks.blocksWorkUntilQualificationApproved',
          }),
        });
      }
      if (requestedStatus === 'active') {
        return buildStepState({ stepId, status: 'active', override, nowIso });
      }
      return buildStepState({ stepId, status: 'action_required', override, nowIso });
    }

    case 'gewerbeanmeldung_gisa': {
      if (facts.tradeCategory === 'neuer_selbststaendiger') {
        return buildStepState({
          stepId,
          status: 'skipped_by_branch',
          override,
          nowIso,
          skipReasonKey: 'skipReasons.noGisaForNeuerSelbststaendiger',
          forceSystemUpdate: true,
        });
      }
      if (facts.tradeCategory === 'freier_beruf') {
        return buildStepState({
          stepId,
          status: 'skipped_by_branch',
          override,
          nowIso,
          skipReasonKey: 'skipReasons.noGisaForFreierBeruf',
          forceSystemUpdate: true,
        });
      }
      if (requestedStatus === 'completed') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      if (isWaitStatus(requestedStatus)) {
        if (facts.tradeCategory === 'zuverlaessigkeitsgewerbe_95') {
          return buildStepState({
            stepId,
            status: 'blocked_waiting',
            override,
            nowIso,
            waitMetadata: createWaitMetadata({
              override,
              nowIso,
              authority: 'GISA_BH',
              expectedMinDays: 14,
              expectedMaxDays: rules.deadlinesDays.gewoAuthorityMaxDays,
              blocking: true,
              documentExpectedKey: 'waitDocuments.section95Bescheid',
              blocksScopeKey: 'waitBlocks.blocksWorkUntilSection95Rechtskraft',
            }),
          });
        }
        const missingRegulatedProof =
          facts.tradeCategory === 'reglementiertes_gewerbe_standard' &&
          facts.qualificationProof !== 'available' &&
          facts.qualificationProof !== 'not_applicable';

        if (missingRegulatedProof) {
          return buildStepState({
            stepId,
            status: 'blocked_waiting',
            override,
            nowIso,
            waitMetadata: createWaitMetadata({
              override,
              nowIso,
              authority: 'GISA_BH',
              expectedMinDays: 14,
              expectedMaxDays: rules.deadlinesDays.gewoAuthorityMaxDays,
              blocking: true,
              documentExpectedKey: 'waitDocuments.gisaExtract',
              blocksScopeKey: 'waitBlocks.blocksWorkUntilQualificationApproved',
            }),
          });
        }

        return buildStepState({
          stepId,
          status: 'async_waiting',
          override,
          nowIso,
          waitMetadata: createWaitMetadata({
            override,
            nowIso,
            authority: 'GISA_BH',
            expectedMinDays: 1,
            expectedMaxDays: 14,
            blocking: false,
            documentExpectedKey: 'waitDocuments.gisaExtract',
            blocksScopeKey: 'waitBlocks.noneNonBlocking',
          }),
        });
      }
      if (requestedStatus === 'active') {
        return buildStepState({ stepId, status: 'active', override, nowIso });
      }
      return buildStepState({ stepId, status: 'action_required', override, nowIso });
    }

    case 'svs_registration': {
      if (requestedStatus === 'completed') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      if (isWaitStatus(requestedStatus)) {
        return buildStepState({
          stepId,
          status: 'async_waiting',
          override,
          nowIso,
          waitMetadata: createWaitMetadata({
            override,
            nowIso,
            authority: 'SVS',
            expectedMinDays: 7,
            expectedMaxDays: rules.deadlinesDays.svsRegistrationDays,
            blocking: false,
            documentExpectedKey: 'waitDocuments.svsWelcomeAndAssessment',
            blocksScopeKey: 'waitBlocks.noneNonBlocking',
          }),
        });
      }
      if (requestedStatus === 'active') {
        return buildStepState({ stepId, status: 'active', override, nowIso });
      }
      return buildStepState({ stepId, status: 'action_required', override, nowIso });
    }

    case 'finanzonline_databox_setup': {
      if (requestedStatus === 'completed') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      if (requestedStatus === 'active') {
        return buildStepState({ stepId, status: 'active', override, nowIso });
      }
      return buildStepState({ stepId, status: 'action_required', override, nowIso });
    }

    case 'finanzamt_verf24': {
      if (requestedStatus === 'completed') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      if (isWaitStatus(requestedStatus)) {
        return buildStepState({
          stepId,
          status: 'async_waiting',
          override,
          nowIso,
          waitMetadata: createWaitMetadata({
            override,
            nowIso,
            authority: 'FINANZAMT',
            expectedMinDays: 7,
            expectedMaxDays: rules.deadlinesDays.finanzamtVerf24Days,
            blocking: false,
            documentExpectedKey: 'waitDocuments.finanzamtSteuernummer',
            blocksScopeKey: 'waitBlocks.noneNonBlocking',
          }),
        });
      }
      if (requestedStatus === 'active') {
        return buildStepState({ stepId, status: 'active', override, nowIso });
      }
      return buildStepState({ stepId, status: 'action_required', override, nowIso });
    }

    case 'uid_and_ezustellung': {
      if (facts.vatRegime === 'kleinunternehmer' && !facts.hasEuCrossBorderServices) {
        return buildStepState({
          stepId,
          status: 'skipped_by_branch',
          override,
          nowIso,
          skipReasonKey: 'skipReasons.noUidRequiredForDomesticKleinunternehmer',
          forceSystemUpdate: true,
        });
      }
      if (requestedStatus === 'completed') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      if (isWaitStatus(requestedStatus)) {
        const blocksOver400 = facts.vatRegime === 'regelbesteuerung';
        return buildStepState({
          stepId,
          status: blocksOver400 ? 'blocked_waiting' : 'async_waiting',
          override,
          nowIso,
          waitMetadata: createWaitMetadata({
            override,
            nowIso,
            authority: 'FINANZAMT',
            expectedMinDays: 7,
            expectedMaxDays: 28,
            blocking: blocksOver400,
            documentExpectedKey: 'waitDocuments.uidBescheid',
            blocksScopeKey: blocksOver400
              ? 'waitBlocks.blocksInvoicesOver400UntilUid'
              : 'waitBlocks.noneNonBlocking',
          }),
        });
      }
      if (requestedStatus === 'active') {
        return buildStepState({ stepId, status: 'active', override, nowIso });
      }
      return buildStepState({ stepId, status: 'action_required', override, nowIso });
    }

    case 'finanzamt_clarification': {
      if (facts.finanzamtRequestedClarification === false) {
        return buildStepState({
          stepId,
          status: 'skipped_by_branch',
          override,
          nowIso,
          skipReasonKey: 'skipReasons.noClarificationRequested',
          forceSystemUpdate: true,
        });
      }
      if (facts.finanzamtRequestedClarification !== true) {
        return buildStepState({
          stepId,
          status: 'optional_inactive',
          override,
          nowIso,
          forceSystemUpdate: true,
        });
      }
      if (requestedStatus === 'completed') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      if (isWaitStatus(requestedStatus)) {
        return buildStepState({
          stepId,
          status: 'async_waiting',
          override,
          nowIso,
          waitMetadata: createWaitMetadata({
            override,
            nowIso,
            authority: 'FINANZAMT',
            expectedMinDays: 7,
            expectedMaxDays: 28,
            blocking: false,
            documentExpectedKey: 'waitDocuments.finanzamtClarificationNotice',
            blocksScopeKey: 'waitBlocks.noneNonBlocking',
          }),
        });
      }
      if (requestedStatus === 'active') {
        return buildStepState({ stepId, status: 'active', override, nowIso });
      }
      return buildStepState({ stepId, status: 'action_required', override, nowIso });
    }

    case 'oegk_elda_employees': {
      if (facts.plansEmployees !== true) {
        return buildStepState({
          stepId,
          status: 'optional_inactive',
          override,
          nowIso,
          forceSystemUpdate: true,
        });
      }
      if (requestedStatus === 'completed') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      if (isWaitStatus(requestedStatus)) {
        const isBlocked = requestedStatus === 'blocked_waiting';
        return buildStepState({
          stepId,
          status: isBlocked ? 'blocked_waiting' : 'async_waiting',
          override,
          nowIso,
          waitMetadata: createWaitMetadata({
            override,
            nowIso,
            authority: 'OEGK_ELDA',
            expectedMinDays: 1,
            expectedMaxDays: rules.deadlinesDays.eldaEmergencyVollmeldungDays,
            blocking: isBlocked,
            documentExpectedKey: 'waitDocuments.oegkDienstgeberkontonummer',
            blocksScopeKey: 'waitBlocks.blocksEmployeeOnboardingUntilElda',
          }),
        });
      }
      if (requestedStatus === 'active') {
        return buildStepState({ stepId, status: 'active', override, nowIso });
      }
      return buildStepState({ stepId, status: 'action_required', override, nowIso });
    }

    case 'firmenbuch_eu': {
      const revenue = facts.expectedAnnualGrossRevenueEur;
      const requiresFirmenbuch =
        facts.wantsFantasyName === true ||
        (revenue !== null && revenue > rules.thresholds.firmenbuchConsecutive2YrEur);

      if (!requiresFirmenbuch) {
        return buildStepState({
          stepId,
          status: 'optional_inactive',
          override,
          nowIso,
          forceSystemUpdate: true,
        });
      }
      if (requestedStatus === 'completed') {
        return buildStepState({ stepId, status: 'completed', override, nowIso });
      }
      if (isWaitStatus(requestedStatus)) {
        return buildStepState({
          stepId,
          status: 'async_waiting',
          override,
          nowIso,
          waitMetadata: createWaitMetadata({
            override,
            nowIso,
            authority: 'FIRMENBUCH',
            expectedMinDays: 5,
            expectedMaxDays: 21,
            blocking: false,
            documentExpectedKey: 'waitDocuments.firmenbuchRegistration',
            blocksScopeKey: 'waitBlocks.noneNonBlocking',
          }),
        });
      }
      if (requestedStatus === 'active') {
        return buildStepState({ stepId, status: 'active', override, nowIso });
      }
      return buildStepState({ stepId, status: 'action_required', override, nowIso });
    }
  }
}

function isDependencySatisfied(status: WorkflowStepStatus): boolean {
  return (
    status === 'completed' ||
    status === 'skipped_by_branch' ||
    status === 'optional_inactive' ||
    status === 'async_waiting'
  );
}

function areDependenciesSatisfied(
  stepId: WorkflowStepId,
  steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>,
): boolean {
  const { dependsOn } = WORKFLOW_STEP_DEFINITIONS[stepId];
  return dependsOn.every((depId) => isDependencySatisfied(steps[depId].status));
}

function selectAndPromoteActiveStep(
  steps: Record<WorkflowStepId, WorkflowStepRuntimeState>,
): WorkflowStepId | null {
  const explicitActive = WORKFLOW_STEPS.find((def) => steps[def.id].status === 'active');
  if (explicitActive) {
    return explicitActive.id;
  }

  const readyActionStep = WORKFLOW_STEPS.find(
    (def) =>
      steps[def.id].status === 'action_required' &&
      areDependenciesSatisfied(def.id, steps),
  );
  if (readyActionStep) {
    steps[readyActionStep.id] = {
      ...steps[readyActionStep.id],
      status: 'active',
    };
    return readyActionStep.id;
  }

  const blockedStep = WORKFLOW_STEPS.find((def) => steps[def.id].status === 'blocked_waiting');
  if (blockedStep) {
    return blockedStep.id;
  }

  const asyncWaitStep = WORKFLOW_STEPS.find((def) => steps[def.id].status === 'async_waiting');
  if (asyncWaitStep) {
    return asyncWaitStep.id;
  }

  const fallbackActionStep = WORKFLOW_STEPS.find(
    (def) => steps[def.id].status === 'action_required',
  );
  if (fallbackActionStep) {
    steps[fallbackActionStep.id] = {
      ...steps[fallbackActionStep.id],
      status: 'active',
    };
    return fallbackActionStep.id;
  }

  return null;
}

function computePhaseProgress(
  steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>,
): Record<WorkflowPhaseId, PhaseProgressSummary> {
  const result = {} as Record<WorkflowPhaseId, PhaseProgressSummary>;
  for (const phase of WORKFLOW_PHASES) {
    let completed = 0;
    let total = 0;
    for (const stepId of phase.stepIds) {
      const status = steps[stepId].status;
      if (status === 'skipped_by_branch' || status === 'optional_inactive') {
        continue;
      }
      total += 1;
      if (status === 'completed') {
        completed += 1;
      }
    }
    result[phase.id] = { completed, total };
  }
  return result;
}

export function gruendungEinzelunternehmen(
  facts: EinzelunternehmenFacts,
  overrides: StepOverridesMap = {},
  options: ResolveWorkflowOptions = {},
): WorkflowResolutionResult {
  const rules = options.rules ?? getEinzelunternehmenRules(facts.rulesYear);
  const nowIso = options.nowIso ?? DEFAULT_NOW_ISO;

  const steps = {} as Record<WorkflowStepId, WorkflowStepRuntimeState>;
  for (const stepId of WORKFLOW_STEP_IDS) {
    const stickyOverride = extractStickyOverride(overrides[stepId]);
    steps[stepId] = resolveSingleStep(stepId, facts, stickyOverride, rules, nowIso);
  }

  const activeStepId = selectAndPromoteActiveStep(steps);
  const legalStatus = calculateLegalStatus(facts, steps, rules);
  const phaseProgress = computePhaseProgress(steps);

  return {
    steps,
    legalStatus,
    activeStepId,
    phaseProgress,
  };
}
