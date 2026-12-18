import { WORKFLOW_STEP_ID_VALUES } from '@/contracts';
import type {
  AppLocale,
  KnownAgentToolName,
  WorkflowStepRuntimeState,
} from '@/contracts';
import type {
  DerivedLegalStatus,
  EinzelunternehmenFacts,
  StepWaitMetadata,
  WorkflowStepId,
  WorkflowStepStatus,
} from '@/domain/einzelunternehmen/types';
import { freiesGewerbeKuScenario } from './freies-gewerbe-ku';
import { neuerSelbststaendigerScenario } from './neuer-selbststaendiger';
import { regelbesteuerungUidScenario } from './regelbesteuerung-uid';
import { zuverlaessigkeitsgewerbeNoIdScenario } from './zuverlaessigkeitsgewerbe-no-id';

export type MockScenarioId =
  | 'freies-gewerbe-ku'
  | 'zuverlaessigkeitsgewerbe-no-id'
  | 'regelbesteuerung-uid'
  | 'neuer-selbststaendiger';

export type LocalizedText = Readonly<Record<AppLocale, string>>;

export interface ScenarioAttachmentTemplate {
  readonly attachmentId: string;
  readonly source: 'camera' | 'screen' | 'document';
  readonly width: number;
  readonly height: number;
  readonly frameSeq?: number;
  readonly caption: LocalizedText;
}

export interface ScenarioVideoAttentionTemplate {
  readonly observing: boolean;
  readonly source: 'camera' | 'screen' | 'none';
  readonly lastProcessedFrameSeq?: number;
}

export interface ScenarioStepChangeTemplate {
  readonly stepId: WorkflowStepId;
  readonly status: WorkflowStepStatus;
  readonly waitMetadata?: StepWaitMetadata;
  readonly skipReasonKey?: string;
  readonly aiNote?: LocalizedText;
  readonly updatedAt?: string;
  readonly updatedBy: 'agent' | 'user' | 'system';
}

export interface ScenarioWorkflowPatchTemplate {
  readonly updatedAt: string;
  readonly lastMutationId?: string;
  readonly factChanges?: Partial<EinzelunternehmenFacts>;
  readonly stepChanges?: readonly ScenarioStepChangeTemplate[];
  readonly activeStepId?: WorkflowStepId | null;
  readonly legalStatus?: DerivedLegalStatus;
  readonly triggeredByToolCallId?: string;
}

export interface ScenarioToolCallTemplate {
  readonly toolCallId: string;
  readonly toolName: KnownAgentToolName;
  readonly affectedStepIds?: readonly WorkflowStepId[];
  readonly summaryParams?: Readonly<Record<string, string | number>>;
  readonly undoMutationId?: string;
  readonly patch?: ScenarioWorkflowPatchTemplate;
}

export interface MockScenarioStep {
  readonly id: string;
  readonly label: LocalizedText;
  readonly userTurn: {
    readonly modality: 'voice' | 'text' | 'multimodal';
    readonly interimTranscripts?: Readonly<Record<AppLocale, readonly string[]>>;
    readonly finalText: LocalizedText;
    readonly sttConfidence?: number;
    readonly attachment?: ScenarioAttachmentTemplate;
    readonly videoAttention?: ScenarioVideoAttentionTemplate;
  };
  readonly assistantTurn: {
    readonly modality?: 'voice' | 'text' | 'multimodal';
    readonly toolCalls?: readonly ScenarioToolCallTemplate[];
    readonly extraPatches?: readonly ScenarioWorkflowPatchTemplate[];
    readonly text: LocalizedText;
    readonly clearVideoAttentionOnEnd?: boolean;
  };
}

export interface ScenarioInitialStepOverride {
  readonly status: WorkflowStepStatus;
  readonly waitMetadata?: StepWaitMetadata;
  readonly skipReasonKey?: string;
  readonly aiNote?: LocalizedText;
  readonly updatedAt?: string;
  readonly updatedBy?: 'agent' | 'user' | 'system';
}

export interface MockScenarioDefinition {
  readonly id: MockScenarioId;
  readonly badge: string;
  readonly title: LocalizedText;
  readonly summary: LocalizedText;
  readonly initialUpdatedAt: string;
  readonly initialFacts: EinzelunternehmenFacts;
  readonly initialStepOverrides?: Partial<Record<WorkflowStepId, ScenarioInitialStepOverride>>;
  readonly initialLegalStatus: DerivedLegalStatus;
  readonly initialActiveStepId: WorkflowStepId | null;
  readonly steps: readonly MockScenarioStep[];
}

export interface MockScenarioSummary {
  readonly id: MockScenarioId;
  readonly badge: string;
  readonly title: LocalizedText;
  readonly summary: LocalizedText;
  readonly steps: readonly {
    readonly id: string;
    readonly label: LocalizedText;
  }[];
}

export function buildWorkflowStepsSnapshot(
  overrides: MockScenarioDefinition['initialStepOverrides'],
  defaultUpdatedAt: string,
  locale: AppLocale,
): Record<WorkflowStepId, WorkflowStepRuntimeState> {
  const result = {} as Record<WorkflowStepId, WorkflowStepRuntimeState>;

  for (const stepId of WORKFLOW_STEP_ID_VALUES) {
    const override = overrides?.[stepId];
    result[stepId] = {
      stepId,
      status: override?.status ?? 'action_required',
      ...(override?.waitMetadata ? { waitMetadata: override.waitMetadata } : {}),
      ...(override?.skipReasonKey ? { skipReasonKey: override.skipReasonKey } : {}),
      ...(override?.aiNote ? { aiNote: override.aiNote[locale] } : {}),
      updatedAt: override?.updatedAt ?? defaultUpdatedAt,
      updatedBy: override?.updatedBy ?? 'system',
    };
  }

  return result;
}

export {
  freiesGewerbeKuScenario,
  zuverlaessigkeitsgewerbeNoIdScenario,
  regelbesteuerungUidScenario,
  neuerSelbststaendigerScenario,
};

export const MOCK_SCENARIOS: readonly MockScenarioDefinition[] = [
  freiesGewerbeKuScenario,
  zuverlaessigkeitsgewerbeNoIdScenario,
  regelbesteuerungUidScenario,
  neuerSelbststaendigerScenario,
];

export const MOCK_SCENARIOS_BY_ID: Readonly<Record<MockScenarioId, MockScenarioDefinition>> = {
  'freies-gewerbe-ku': freiesGewerbeKuScenario,
  'zuverlaessigkeitsgewerbe-no-id': zuverlaessigkeitsgewerbeNoIdScenario,
  'regelbesteuerung-uid': regelbesteuerungUidScenario,
  'neuer-selbststaendiger': neuerSelbststaendigerScenario,
};

export const MOCK_SCENARIO_SUMMARIES: readonly MockScenarioSummary[] = MOCK_SCENARIOS.map(
  (scenario) => ({
    id: scenario.id,
    badge: scenario.badge,
    title: scenario.title,
    summary: scenario.summary,
    steps: scenario.steps.map((step) => ({
      id: step.id,
      label: step.label,
    })),
  }),
);

export function getMockScenario(id: MockScenarioId): MockScenarioDefinition {
  return MOCK_SCENARIOS_BY_ID[id];
}
