import type { WorkflowI18nKey } from '../../i18n/keys';
import {
  WORKFLOW_PHASE_IDS,
  WORKFLOW_STEP_IDS,
  type AustrianAuthority,
  type CitizenshipGroup,
  type EinzelunternehmenRules2026,
  type WorkflowPhaseId,
  type WorkflowStepId,
} from './types';

export interface WorkflowPhaseDefinition {
  readonly id: WorkflowPhaseId;
  readonly indexKey: WorkflowI18nKey;
  readonly titleKey: WorkflowI18nKey;
  readonly summaryKey: WorkflowI18nKey;
  readonly stepIds: readonly WorkflowStepId[];
}

export interface WorkflowStepDefinition {
  readonly id: WorkflowStepId;
  readonly phaseId: WorkflowPhaseId;
  readonly order: number;
  readonly authority: AustrianAuthority;
  readonly dependsOn: readonly WorkflowStepId[];
  readonly titleKey: WorkflowI18nKey;
  readonly summaryKey: WorkflowI18nKey;
  readonly portalLabelKey: WorkflowI18nKey;
  readonly getPortalUrl: (rules: EinzelunternehmenRules2026) => string;
  readonly optionalByDefault: boolean;
}

const ID_AUSTRIA_PORTAL_URL = 'https://www.id-austria.gv.at';

export const WORKFLOW_PHASES: readonly WorkflowPhaseDefinition[] = [
  {
    id: 0,
    indexKey: 'phases.0.index',
    titleKey: 'phases.0.title',
    summaryKey: 'phases.0.summary',
    stepIds: ['id_austria_setup', 'neufog_neufoe2'],
  },
  {
    id: 1,
    indexKey: 'phases.1.index',
    titleKey: 'phases.1.title',
    summaryKey: 'phases.1.summary',
    stepIds: ['activity_classification', 'qualification_proof', 'gewerbeanmeldung_gisa'],
  },
  {
    id: 2,
    indexKey: 'phases.2.index',
    titleKey: 'phases.2.title',
    summaryKey: 'phases.2.summary',
    stepIds: ['svs_registration'],
  },
  {
    id: 3,
    indexKey: 'phases.3.index',
    titleKey: 'phases.3.title',
    summaryKey: 'phases.3.summary',
    stepIds: [
      'finanzonline_databox_setup',
      'finanzamt_verf24',
      'uid_and_ezustellung',
      'finanzamt_clarification',
    ],
  },
  {
    id: 4,
    indexKey: 'phases.4.index',
    titleKey: 'phases.4.title',
    summaryKey: 'phases.4.summary',
    stepIds: ['oegk_elda_employees', 'firmenbuch_eu'],
  },
] as const;

export const WORKFLOW_STEPS: readonly WorkflowStepDefinition[] = [
  {
    id: 'id_austria_setup',
    phaseId: 0,
    order: 0,
    authority: 'ID_AUSTRIA_LPD_BH',
    dependsOn: [],
    titleKey: 'steps.id_austria_setup.title',
    summaryKey: 'steps.id_austria_setup.summary',
    portalLabelKey: 'steps.id_austria_setup.portalLabel',
    getPortalUrl: () => ID_AUSTRIA_PORTAL_URL,
    optionalByDefault: false,
  },
  {
    id: 'neufog_neufoe2',
    phaseId: 0,
    order: 1,
    authority: 'WKO',
    dependsOn: [],
    titleKey: 'steps.neufog_neufoe2.title',
    summaryKey: 'steps.neufog_neufoe2.summary',
    portalLabelKey: 'steps.neufog_neufoe2.portalLabel',
    getPortalUrl: (rules) => rules.appsAndPortals.wkoGruenderserviceUrl,
    optionalByDefault: false,
  },
  {
    id: 'activity_classification',
    phaseId: 1,
    order: 2,
    authority: 'WKO',
    dependsOn: [],
    titleKey: 'steps.activity_classification.title',
    summaryKey: 'steps.activity_classification.summary',
    portalLabelKey: 'steps.activity_classification.portalLabel',
    getPortalUrl: (rules) => rules.appsAndPortals.uspUrl,
    optionalByDefault: false,
  },
  {
    id: 'qualification_proof',
    phaseId: 1,
    order: 3,
    authority: 'GISA_BH',
    dependsOn: ['activity_classification'],
    titleKey: 'steps.qualification_proof.title',
    summaryKey: 'steps.qualification_proof.summary',
    portalLabelKey: 'steps.qualification_proof.portalLabel',
    getPortalUrl: (rules) => rules.appsAndPortals.wkoGruenderserviceUrl,
    optionalByDefault: false,
  },
  {
    id: 'gewerbeanmeldung_gisa',
    phaseId: 1,
    order: 4,
    authority: 'GISA_BH',
    dependsOn: [
      'activity_classification',
      'qualification_proof',
      'id_austria_setup',
      'neufog_neufoe2',
    ],
    titleKey: 'steps.gewerbeanmeldung_gisa.title',
    summaryKey: 'steps.gewerbeanmeldung_gisa.summary',
    portalLabelKey: 'steps.gewerbeanmeldung_gisa.portalLabel',
    getPortalUrl: (rules) => rules.appsAndPortals.uspUrl,
    optionalByDefault: false,
  },
  {
    id: 'svs_registration',
    phaseId: 2,
    order: 5,
    authority: 'SVS',
    dependsOn: ['activity_classification', 'gewerbeanmeldung_gisa'],
    titleKey: 'steps.svs_registration.title',
    summaryKey: 'steps.svs_registration.summary',
    portalLabelKey: 'steps.svs_registration.portalLabel',
    getPortalUrl: (rules) => rules.appsAndPortals.svsUrl,
    optionalByDefault: false,
  },
  {
    id: 'finanzonline_databox_setup',
    phaseId: 3,
    order: 6,
    authority: 'FINANZAMT',
    dependsOn: ['id_austria_setup'],
    titleKey: 'steps.finanzonline_databox_setup.title',
    summaryKey: 'steps.finanzonline_databox_setup.summary',
    portalLabelKey: 'steps.finanzonline_databox_setup.portalLabel',
    getPortalUrl: (rules) => rules.appsAndPortals.finanzOnlineUrl,
    optionalByDefault: false,
  },
  {
    id: 'finanzamt_verf24',
    phaseId: 3,
    order: 7,
    authority: 'FINANZAMT',
    dependsOn: ['activity_classification', 'finanzonline_databox_setup'],
    titleKey: 'steps.finanzamt_verf24.title',
    summaryKey: 'steps.finanzamt_verf24.summary',
    portalLabelKey: 'steps.finanzamt_verf24.portalLabel',
    getPortalUrl: (rules) => rules.appsAndPortals.finanzOnlineUrl,
    optionalByDefault: false,
  },
  {
    id: 'uid_and_ezustellung',
    phaseId: 3,
    order: 8,
    authority: 'FINANZAMT',
    dependsOn: ['finanzamt_verf24'],
    titleKey: 'steps.uid_and_ezustellung.title',
    summaryKey: 'steps.uid_and_ezustellung.summary',
    portalLabelKey: 'steps.uid_and_ezustellung.portalLabel',
    getPortalUrl: (rules) => rules.appsAndPortals.uspUrl,
    optionalByDefault: false,
  },
  {
    id: 'finanzamt_clarification',
    phaseId: 3,
    order: 9,
    authority: 'FINANZAMT',
    dependsOn: ['finanzamt_verf24'],
    titleKey: 'steps.finanzamt_clarification.title',
    summaryKey: 'steps.finanzamt_clarification.summary',
    portalLabelKey: 'steps.finanzamt_clarification.portalLabel',
    getPortalUrl: (rules) => rules.appsAndPortals.finanzOnlineUrl,
    optionalByDefault: true,
  },
  {
    id: 'oegk_elda_employees',
    phaseId: 4,
    order: 10,
    authority: 'OEGK_ELDA',
    dependsOn: ['activity_classification'],
    titleKey: 'steps.oegk_elda_employees.title',
    summaryKey: 'steps.oegk_elda_employees.summary',
    portalLabelKey: 'steps.oegk_elda_employees.portalLabel',
    getPortalUrl: (rules) => rules.appsAndPortals.eldaUrl,
    optionalByDefault: true,
  },
  {
    id: 'firmenbuch_eu',
    phaseId: 4,
    order: 11,
    authority: 'FIRMENBUCH',
    dependsOn: ['activity_classification'],
    titleKey: 'steps.firmenbuch_eu.title',
    summaryKey: 'steps.firmenbuch_eu.summary',
    portalLabelKey: 'steps.firmenbuch_eu.portalLabel',
    getPortalUrl: (rules) => rules.appsAndPortals.uspUrl,
    optionalByDefault: true,
  },
] as const;

export const WORKFLOW_STEP_DEFINITIONS: Readonly<Record<WorkflowStepId, WorkflowStepDefinition>> =
  Object.fromEntries(WORKFLOW_STEPS.map((step) => [step.id, step])) as Readonly<
    Record<WorkflowStepId, WorkflowStepDefinition>
  >;

export const WORKFLOW_PHASE_DEFINITIONS: Readonly<
  Record<WorkflowPhaseId, WorkflowPhaseDefinition>
> = Object.fromEntries(WORKFLOW_PHASES.map((phase) => [phase.id, phase])) as Readonly<
  Record<WorkflowPhaseId, WorkflowPhaseDefinition>
>;

export function getStepsForPhase(phaseId: WorkflowPhaseId): readonly WorkflowStepDefinition[] {
  return WORKFLOW_STEPS.filter((step) => step.phaseId === phaseId);
}

export function getIdAustriaDetailKey(citizenshipGroup: CitizenshipGroup): WorkflowI18nKey {
  return citizenshipGroup === 'non_at'
    ? 'steps.id_austria_setup.detailNonAt'
    : 'steps.id_austria_setup.detailAt';
}

export function validateWorkflowDag(): void {
  const stepSet = new Set(WORKFLOW_STEPS.map((s) => s.id));
  if (stepSet.size !== WORKFLOW_STEP_IDS.length) {
    throw new Error('Workflow DAG does not match WORKFLOW_STEP_IDS cardinality.');
  }

  for (const id of WORKFLOW_STEP_IDS) {
    if (!stepSet.has(id)) {
      throw new Error(`Missing step definition in WORKFLOW_STEPS: ${id}`);
    }
  }

  const phaseStepCount = WORKFLOW_PHASES.reduce((acc, phase) => acc + phase.stepIds.length, 0);
  if (WORKFLOW_PHASES.length !== WORKFLOW_PHASE_IDS.length || phaseStepCount !== WORKFLOW_STEP_IDS.length) {
    throw new Error('WORKFLOW_PHASES must partition all WORKFLOW_PHASE_IDS and WORKFLOW_STEP_IDS.');
  }

  // Kahn topological sort to ensure acyclic DAG
  const visiting = new Set<WorkflowStepId>();
  const visited = new Set<WorkflowStepId>();

  const dfs = (stepId: WorkflowStepId): void => {
    if (visited.has(stepId)) return;
    if (visiting.has(stepId)) {
      throw new Error(`Cycle detected in workflow DAG at ${stepId}`);
    }
    visiting.add(stepId);
    const def = WORKFLOW_STEP_DEFINITIONS[stepId];
    for (const dep of def.dependsOn) {
      if (!stepSet.has(dep)) {
        throw new Error(`Unknown dependency ${dep} on step ${stepId}`);
      }
      dfs(dep);
    }
    visiting.delete(stepId);
    visited.add(stepId);
  };

  for (const step of WORKFLOW_STEPS) {
    dfs(step.id);
  }
}
