import { z } from 'zod';
import type {
  DerivedLegalStatus,
  EinzelunternehmenFacts,
  StepWaitMetadata,
  StatutoryDeadline,
} from '@/domain/einzelunternehmen/types';
import { PROTOCOL_VERSION, SUPPORTED_LOCALES } from './protocol';
import type {
  ApiErrorEnvelope,
  CreateSessionResponse,
  ExtendSessionResponse,
  RefreshTokenResponse,
} from './session-api';
import type {
  ToolCallBadge,
  TranscriptAttachmentAddedPayload,
  TranscriptItem,
  TranscriptItemDeltaPayload,
  TranscriptItemInterruptedPayload,
  TranscriptItemUpsertPayload,
  TranscriptSnapshotPayload,
  TranscriptToolCallUpsertPayload,
  TranscriptWireEvent,
  VisualAttachmentRef,
} from './transcript';
import type {
  WorkflowFactProposalPayload,
  WorkflowMutationRejectedPayload,
  WorkflowPatchPayload,
  WorkflowSnapshotPayload,
  WorkflowStepRuntimeState,
  WorkflowWireEvent,
} from './workflow';
import type { ServerControlEvent } from './control';

export const ProtocolVersionSchema = z.literal(PROTOCOL_VERSION);
export const AppLocaleSchema = z.enum(SUPPORTED_LOCALES);

export const TradeCategorySchema = z.enum([
  'unknown',
  'freies_gewerbe',
  'reglementiertes_gewerbe_standard',
  'zuverlaessigkeitsgewerbe_95',
  'neuer_selbststaendiger',
  'freier_beruf',
]);

export const CitizenshipGroupSchema = z.enum(['unknown', 'at', 'non_at']);
export const IdAustriaStatusSchema = z.enum(['unknown', 'full', 'basic', 'none']);
export const VatRegimeSchema = z.enum(['unknown', 'kleinunternehmer', 'regelbesteuerung']);
export const QualificationProofStatusSchema = z.enum([
  'unknown',
  'available',
  'missing',
  'not_applicable',
]);

export const WORKFLOW_STEP_ID_VALUES = [
  'id_austria_setup',
  'neufog_neufoe2',
  'activity_classification',
  'qualification_proof',
  'gewerbeanmeldung_gisa',
  'svs_registration',
  'finanzonline_databox_setup',
  'finanzamt_verf24',
  'uid_and_ezustellung',
  'finanzamt_clarification',
  'oegk_elda_employees',
  'firmenbuch_eu',
] as const;

export const WorkflowStepIdSchema = z.enum(WORKFLOW_STEP_ID_VALUES);

export const WorkflowStepStatusSchema = z.enum([
  'action_required',
  'active',
  'completed',
  'async_waiting',
  'blocked_waiting',
  'skipped_by_branch',
  'optional_inactive',
]);

export const AustrianAuthoritySchema = z.enum([
  'ID_AUSTRIA_LPD_BH',
  'WKO',
  'GISA_BH',
  'SVS',
  'FINANZAMT',
  'USP',
  'OEGK_ELDA',
  'FIRMENBUCH',
]);

export const WorkCapabilitySchema = z.enum(['not_yet', 'blocked_section_95', 'allowed']);
export const InvoiceCapabilitySchema = z.enum(['not_yet', 'limited_up_to_400', 'full']);

export const FactKeySchema = z.enum([
  'rulesYear',
  'businessStartDate',
  'citizenshipGroup',
  'idAustriaStatus',
  'isFirstTimeFounder',
  'useUspEgruendungBundle',
  'activityDescription',
  'tradeCategory',
  'qualificationProof',
  'expectedAnnualGrossRevenueEur',
  'expectedAnnualProfitEur',
  'isAlsoEmployedAsvg',
  'vatRegime',
  'hasEuCrossBorderServices',
  'finanzamtRequestedClarification',
  'plansEmployees',
  'wantsFantasyName',
]);

export const EinzelunternehmenFactsSchema = z.object({
  rulesYear: z.number().int().positive(),
  businessStartDate: z.string().nullable(),
  citizenshipGroup: CitizenshipGroupSchema,
  idAustriaStatus: IdAustriaStatusSchema,
  isFirstTimeFounder: z.boolean().nullable(),
  useUspEgruendungBundle: z.boolean().nullable(),
  activityDescription: z.string().nullable(),
  tradeCategory: TradeCategorySchema,
  qualificationProof: QualificationProofStatusSchema,
  expectedAnnualGrossRevenueEur: z.number().nonnegative().nullable(),
  expectedAnnualProfitEur: z.number().nullable(),
  isAlsoEmployedAsvg: z.boolean().nullable(),
  vatRegime: VatRegimeSchema,
  hasEuCrossBorderServices: z.boolean().nullable(),
  finanzamtRequestedClarification: z.boolean().nullable(),
  plansEmployees: z.boolean().nullable(),
  wantsFantasyName: z.boolean().nullable(),
}) satisfies z.ZodType<EinzelunternehmenFacts>;

export const StepWaitMetadataSchema = z.object({
  startedAt: z.string().min(1),
  expectedMinDays: z.number().int().nonnegative(),
  expectedMaxDays: z.number().int().nonnegative(),
  blocking: z.boolean(),
  authority: AustrianAuthoritySchema,
  documentExpectedKey: z.string().min(1),
  blocksScopeKey: z.string().min(1).optional(),
  referenceNumber: z.string().optional(),
}) satisfies z.ZodType<StepWaitMetadata>;

export const StatutoryDeadlineSchema = z.object({
  id: z.enum(['svs_1m', 'finanzamt_verf24_1m']),
  dueDate: z.string().min(1),
  labelKey: z.string().min(1),
}) satisfies z.ZodType<StatutoryDeadline>;

export const DerivedLegalStatusSchema = z.object({
  canWork: WorkCapabilitySchema,
  canIssueInvoices: InvoiceCapabilitySchema,
  canWorkReasonKey: z.string().min(1),
  canIssueInvoicesReasonKey: z.string().min(1),
  activeDeadlines: z.array(StatutoryDeadlineSchema),
  warningKeys: z.array(z.string()),
}) satisfies z.ZodType<DerivedLegalStatus>;

export const WorkflowStepRuntimeStateSchema = z.object({
  stepId: WorkflowStepIdSchema,
  status: WorkflowStepStatusSchema,
  waitMetadata: StepWaitMetadataSchema.optional(),
  skipReasonKey: z.string().optional(),
  aiNote: z.string().optional(),
  updatedAt: z.string().min(1),
  updatedBy: z.enum(['agent', 'user', 'system']),
}) satisfies z.ZodType<WorkflowStepRuntimeState>;

export const WorkflowSnapshotPayloadSchema = z.object({
  version: z.number().int().nonnegative(),
  updatedAt: z.string().min(1),
  facts: EinzelunternehmenFactsSchema,
  userLockedFacts: z.array(FactKeySchema),
  steps: z.record(WorkflowStepIdSchema, WorkflowStepRuntimeStateSchema),
  legalStatus: DerivedLegalStatusSchema,
  activeStepId: WorkflowStepIdSchema.nullable(),
  lastMutationId: z.string().optional(),
}) satisfies z.ZodType<WorkflowSnapshotPayload>;

export const WorkflowPatchPayloadSchema = z.object({
  baseVersion: z.number().int().nonnegative(),
  newVersion: z.number().int().nonnegative(),
  updatedAt: z.string().min(1),
  lastMutationId: z.string().optional(),
  factChanges: EinzelunternehmenFactsSchema.partial().optional(),
  stepChanges: z.array(WorkflowStepRuntimeStateSchema).optional(),
  activeStepId: WorkflowStepIdSchema.nullable().optional(),
  legalStatus: DerivedLegalStatusSchema.optional(),
  triggeredByToolCallId: z.string().optional(),
}) satisfies z.ZodType<WorkflowPatchPayload>;

export const WorkflowFactProposalPayloadSchema = z.object({
  proposalId: z.string().min(1),
  factKey: FactKeySchema,
  proposedValue: z.unknown(),
  rationale: z.string(),
}) satisfies z.ZodType<WorkflowFactProposalPayload>;

export const WorkflowMutationRejectedPayloadSchema = z.object({
  mutationId: z.string().min(1),
  reason: z.enum(['VERSION_CONFLICT', 'VALIDATION_ERROR', 'STEP_LOCKED']),
  authoritativeSnapshot: WorkflowSnapshotPayloadSchema,
}) satisfies z.ZodType<WorkflowMutationRejectedPayload>;

const IceServerConfigSchema = z.object({
  urls: z.union([z.string().min(1), z.array(z.string().min(1))]),
  username: z.string().optional(),
  credential: z.string().optional(),
});

export const CreateSessionResponseSchema = z.object({
  protocolVersion: ProtocolVersionSchema,
  sessionId: z.string().min(1),
  createdAt: z.string().min(1),
  locale: AppLocaleSchema,
  transport: z.object({
    provider: z.enum(['livekit', 'pipecat', 'mock']),
    wsUrl: z.string().min(1),
    roomName: z.string().min(1),
    participantIdentity: z.string().min(1),
    token: z.string().min(1),
    tokenExpiresAt: z.string().min(1),
    iceServers: z.array(IceServerConfigSchema).optional(),
  }),
  timing: z.object({
    idleWarningAfterSec: z.number().positive(),
    idleTimeoutAfterSec: z.number().positive(),
    maxDurationSec: z.number().positive(),
    heartbeatIntervalSec: z.number().positive(),
  }),
  capabilities: z.object({
    voiceEnabled: z.boolean(),
    cameraEnabled: z.boolean(),
    screenShareEnabled: z.boolean(),
    serverVadEnabled: z.boolean(),
    bargeInEnabled: z.boolean(),
    videoIngestionMode: z.enum(['webrtc_track', 'byte_stream_snapshots']),
    maxVideoFps: z.union([z.literal(1), z.literal(2)]),
    maxFrameDimensionPx: z.number().int().positive(),
  }),
  initialWorkflow: WorkflowSnapshotPayloadSchema,
  latestSeq: z.number().int().nonnegative(),
}) satisfies z.ZodType<CreateSessionResponse>;

export const RefreshTokenResponseSchema = z.object({
  protocolVersion: ProtocolVersionSchema,
  sessionId: z.string().min(1),
  token: z.string().min(1),
  tokenExpiresAt: z.string().min(1),
  wsUrl: z.string().min(1),
  requiresFullResync: z.boolean(),
}) satisfies z.ZodType<RefreshTokenResponse>;

export const ExtendSessionResponseSchema = z.object({
  sessionId: z.string().min(1),
  newIdleTimeoutAt: z.string().min(1),
}) satisfies z.ZodType<ExtendSessionResponse>;

export const ApiErrorCodeSchema = z.enum([
  'UNAUTHORIZED',
  'TOKEN_EXPIRED',
  'SESSION_NOT_FOUND',
  'SESSION_EXPIRED',
  'RATE_LIMITED',
  'CAPABILITY_UNAVAILABLE',
  'INVALID_REQUEST',
  'INTERNAL_ERROR',
]);

export const ApiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: ApiErrorCodeSchema,
    retryable: z.boolean(),
    retryAfterMs: z.number().nonnegative().optional(),
    requestId: z.string().min(1),
    diagnosticMessage: z.string(),
  }),
}) satisfies z.ZodType<ApiErrorEnvelope>;

const InterruptionReasonSchema = z.enum([
  'user_barge_in',
  'manual_stop',
  'text_override',
  'connection_lost',
]);

export const ToolCallBadgeSchema = z.object({
  toolCallId: z.string().min(1),
  toolName: z.string().min(1),
  status: z.enum(['running', 'succeeded', 'failed']),
  startedAtMs: z.number().nonnegative(),
  finishedAtMs: z.number().nonnegative().optional(),
  affectedStepIds: z.array(WorkflowStepIdSchema).optional(),
  summaryParams: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  undoMutationId: z.string().optional(),
  errorCode: z.string().optional(),
}) satisfies z.ZodType<ToolCallBadge>;

export const VisualAttachmentRefSchema = z.object({
  attachmentId: z.string().min(1),
  source: z.enum(['camera', 'screen', 'document']),
  capturedAtMs: z.number().nonnegative(),
  frameSeq: z.number().int().nonnegative().optional(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  thumbnailUrl: z.string().optional(),
  caption: z.string().optional(),
}) satisfies z.ZodType<VisualAttachmentRef>;

export const TranscriptItemSchema = z.object({
  itemId: z.string().min(1),
  turnId: z.string().min(1),
  clientTempId: z.string().optional(),
  seq: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  timestampMs: z.number().nonnegative(),
  role: z.enum(['user', 'assistant', 'system']),
  modality: z.enum(['text', 'voice', 'multimodal']),
  status: z.enum(['optimistic', 'interim', 'streaming', 'final', 'interrupted', 'failed']),
  text: z.string(),
  interruptedAtChar: z.number().int().nonnegative().optional(),
  interruptedAtAudioMs: z.number().nonnegative().optional(),
  interruptionReason: InterruptionReasonSchema.optional(),
  toolCalls: z.array(ToolCallBadgeSchema),
  attachments: z.array(VisualAttachmentRefSchema),
  sttConfidence: z.number().min(0).max(1).optional(),
}) satisfies z.ZodType<TranscriptItem>;

const TranscriptSnapshotPayloadSchema = z.object({
  items: z.array(TranscriptItemSchema),
  snapshotAtSeq: z.number().int().nonnegative(),
}) satisfies z.ZodType<TranscriptSnapshotPayload>;

const TranscriptItemUpsertPayloadSchema = z.object({
  itemId: z.string().min(1),
  turnId: z.string().min(1),
  clientTempId: z.string().optional(),
  revision: z.number().int().nonnegative(),
  timestampMs: z.number().nonnegative(),
  role: z.enum(['user', 'assistant', 'system']),
  modality: z.enum(['text', 'voice', 'multimodal']),
  status: z.enum(['interim', 'streaming', 'final', 'interrupted', 'failed']),
  text: z.string(),
  sttConfidence: z.number().min(0).max(1).optional(),
}) satisfies z.ZodType<TranscriptItemUpsertPayload>;

const TranscriptItemDeltaPayloadSchema = z.object({
  itemId: z.string().min(1),
  turnId: z.string().min(1),
  revision: z.number().int().nonnegative(),
  offsetChar: z.number().int().nonnegative(),
  deltaText: z.string(),
  audioEndMs: z.number().nonnegative().optional(),
}) satisfies z.ZodType<TranscriptItemDeltaPayload>;

const TranscriptItemInterruptedPayloadSchema = z.object({
  itemId: z.string().min(1),
  turnId: z.string().min(1),
  revision: z.number().int().nonnegative(),
  interruptedAtChar: z.number().int().nonnegative(),
  interruptedAtAudioMs: z.number().nonnegative().optional(),
  reason: InterruptionReasonSchema,
  truncatedText: z.string().optional(),
}) satisfies z.ZodType<TranscriptItemInterruptedPayload>;

const TranscriptToolCallUpsertPayloadSchema = z.object({
  itemId: z.string().min(1),
  turnId: z.string().min(1),
  toolCall: ToolCallBadgeSchema,
}) satisfies z.ZodType<TranscriptToolCallUpsertPayload>;

const TranscriptAttachmentAddedPayloadSchema = z.object({
  itemId: z.string().min(1),
  turnId: z.string().min(1),
  attachment: VisualAttachmentRefSchema,
}) satisfies z.ZodType<TranscriptAttachmentAddedPayload>;

function serverEnvelopeSchema<TType extends string, TPayload extends z.ZodType>(
  type: TType,
  payload: TPayload,
) {
  return z.object({
    protocolVersion: ProtocolVersionSchema,
    sessionId: z.string().min(1),
    eventId: z.string().min(1),
    seq: z.number().int().nonnegative(),
    sentAtMs: z.number().nonnegative(),
    type: z.literal(type),
    payload,
  });
}

export const TranscriptWireEventSchema = z.discriminatedUnion('type', [
  serverEnvelopeSchema('transcript.snapshot', TranscriptSnapshotPayloadSchema),
  serverEnvelopeSchema('transcript.item.upsert', TranscriptItemUpsertPayloadSchema),
  serverEnvelopeSchema('transcript.item.delta', TranscriptItemDeltaPayloadSchema),
  serverEnvelopeSchema('transcript.item.interrupted', TranscriptItemInterruptedPayloadSchema),
  serverEnvelopeSchema('transcript.tool_call.upsert', TranscriptToolCallUpsertPayloadSchema),
  serverEnvelopeSchema('transcript.attachment.added', TranscriptAttachmentAddedPayloadSchema),
]) satisfies z.ZodType<TranscriptWireEvent>;

export const WorkflowWireEventSchema = z.discriminatedUnion('type', [
  serverEnvelopeSchema('workflow.snapshot', WorkflowSnapshotPayloadSchema),
  serverEnvelopeSchema('workflow.patch', WorkflowPatchPayloadSchema),
  serverEnvelopeSchema('workflow.fact_proposal', WorkflowFactProposalPayloadSchema),
  serverEnvelopeSchema('workflow.mutation_rejected', WorkflowMutationRejectedPayloadSchema),
]) satisfies z.ZodType<WorkflowWireEvent>;

export const ServerControlEventSchema = z.discriminatedUnion('type', [
  serverEnvelopeSchema(
    'vad.speech_started',
    z.object({ turnId: z.string().min(1) }),
  ),
  serverEnvelopeSchema(
    'vad.speech_ended',
    z.object({ turnId: z.string().min(1), hasTranscript: z.boolean() }),
  ),
  serverEnvelopeSchema(
    'agent.turn_state',
    z.object({
      turnId: z.string().min(1),
      state: z.enum(['idle', 'thinking', 'speaking']),
      activeItemId: z.string().optional(),
    }),
  ),
  serverEnvelopeSchema(
    'agent.video_attention',
    z.object({
      observing: z.boolean(),
      source: z.enum(['camera', 'screen', 'none']),
      lastProcessedFrameSeq: z.number().int().nonnegative().optional(),
    }),
  ),
  serverEnvelopeSchema(
    'session.idle_warning',
    z.object({
      secondsRemaining: z.number().nonnegative(),
      expiresAt: z.string().min(1),
    }),
  ),
  serverEnvelopeSchema(
    'session.ended',
    z.object({
      reason: z.enum(['idle_timeout', 'max_duration', 'server_shutdown', 'user_ended']),
    }),
  ),
]) satisfies z.ZodType<ServerControlEvent>;

export function parseCreateSessionResponse(raw: unknown): CreateSessionResponse {
  return CreateSessionResponseSchema.parse(raw);
}

export function parseRefreshTokenResponse(raw: unknown): RefreshTokenResponse {
  return RefreshTokenResponseSchema.parse(raw);
}

export function parseExtendSessionResponse(raw: unknown): ExtendSessionResponse {
  return ExtendSessionResponseSchema.parse(raw);
}

export function parseTranscriptWireEvent(raw: unknown): TranscriptWireEvent {
  return TranscriptWireEventSchema.parse(raw);
}

export function parseWorkflowWireEvent(raw: unknown): WorkflowWireEvent {
  return WorkflowWireEventSchema.parse(raw);
}

export function parseServerControlEvent(raw: unknown): ServerControlEvent {
  return ServerControlEventSchema.parse(raw);
}
