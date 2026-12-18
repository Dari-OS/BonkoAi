import type {
  DerivedLegalStatus,
  EinzelunternehmenFacts,
  WorkflowStepId,
  WorkflowStepStatus,
} from '@/domain/einzelunternehmen/types';
import type { ServerWireEnvelope } from './protocol';

export interface WorkflowStepRuntimeState {
  readonly stepId: WorkflowStepId;
  readonly status: WorkflowStepStatus;
  readonly waitMetadata?: import('@/domain/einzelunternehmen/types').StepWaitMetadata;
  readonly skipReasonKey?: string;
  readonly aiNote?: string;
  readonly updatedAt: string;
  readonly updatedBy: 'agent' | 'user' | 'system';
}

export interface WorkflowSnapshotPayload {
  readonly version: number;
  readonly updatedAt: string;
  readonly facts: EinzelunternehmenFacts;
  readonly userLockedFacts: readonly (keyof EinzelunternehmenFacts)[];
  readonly steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>;
  readonly legalStatus: DerivedLegalStatus;
  readonly activeStepId: WorkflowStepId | null;
  readonly lastMutationId?: string;
}

export interface WorkflowPatchPayload {
  readonly baseVersion: number;
  readonly newVersion: number;
  readonly updatedAt: string;
  readonly lastMutationId?: string;
  readonly factChanges?: Partial<EinzelunternehmenFacts>;
  readonly stepChanges?: ReadonlyArray<WorkflowStepRuntimeState>;
  readonly activeStepId?: WorkflowStepId | null;
  readonly legalStatus?: DerivedLegalStatus;
  readonly triggeredByToolCallId?: string;
}

export interface WorkflowFactProposalPayload {
  readonly proposalId: string;
  readonly factKey: keyof EinzelunternehmenFacts;
  readonly proposedValue: unknown;
  readonly rationale: string;
}

export interface WorkflowMutationRejectedPayload {
  readonly mutationId: string;
  readonly reason: 'VERSION_CONFLICT' | 'VALIDATION_ERROR' | 'STEP_LOCKED';
  readonly authoritativeSnapshot: WorkflowSnapshotPayload;
}

export type WorkflowWireEvent =
  | ServerWireEnvelope<'workflow.snapshot', WorkflowSnapshotPayload>
  | ServerWireEnvelope<'workflow.patch', WorkflowPatchPayload>
  | ServerWireEnvelope<'workflow.fact_proposal', WorkflowFactProposalPayload>
  | ServerWireEnvelope<'workflow.mutation_rejected', WorkflowMutationRejectedPayload>;
