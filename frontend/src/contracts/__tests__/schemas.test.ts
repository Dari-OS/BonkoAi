import { describe, expect, it } from 'vitest';
import {
  ApiErrorEnvelopeSchema,
  CreateSessionResponseSchema,
  ExtendSessionResponseSchema,
  PROTOCOL_VERSION,
  RefreshTokenResponseSchema,
  ServerControlEventSchema,
  TranscriptWireEventSchema,
  WORKFLOW_STEP_ID_VALUES,
  WorkflowWireEventSchema,
  type CreateSessionResponse,
  type ServerControlEvent,
  type TranscriptWireEvent,
  type WorkflowSnapshotPayload,
  type WorkflowStepRuntimeState,
  type WorkflowWireEvent,
} from '@/contracts';
import type { WorkflowStepId } from '@/domain/einzelunternehmen/types';

function makeWorkflowSnapshot(): WorkflowSnapshotPayload {
  const steps = Object.fromEntries(
    WORKFLOW_STEP_ID_VALUES.map((stepId) => [
      stepId,
      {
        stepId,
        status: stepId === 'activity_classification' ? 'active' : 'action_required',
        updatedAt: '2026-04-01T10:00:00.000Z',
        updatedBy: 'system',
      } satisfies WorkflowStepRuntimeState,
    ]),
  ) as Record<WorkflowStepId, WorkflowStepRuntimeState>;

  return {
    version: 1,
    updatedAt: '2026-04-01T10:00:00.000Z',
    facts: {
      rulesYear: 2026,
      businessStartDate: '2026-05-01',
      citizenshipGroup: 'at',
      idAustriaStatus: 'full',
      isFirstTimeFounder: true,
      useUspEgruendungBundle: true,
      activityDescription: 'IT-Beratung',
      tradeCategory: 'freies_gewerbe',
      qualificationProof: 'not_applicable',
      expectedAnnualGrossRevenueEur: 42000,
      expectedAnnualProfitEur: 32000,
      isAlsoEmployedAsvg: false,
      vatRegime: 'kleinunternehmer',
      hasEuCrossBorderServices: false,
      finanzamtRequestedClarification: false,
      plansEmployees: false,
      wantsFantasyName: false,
    },
    userLockedFacts: ['expectedAnnualGrossRevenueEur'],
    steps,
    legalStatus: {
      canWork: 'not_yet',
      canIssueInvoices: 'not_yet',
      canWorkReasonKey: 'capabilities.work.notYetGisaPending',
      canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
      activeDeadlines: [
        {
          id: 'svs_1m',
          dueDate: '2026-06-01',
          labelKey: 'deadlines.svs1m',
        },
      ],
      warningKeys: ['warnings.neufoe2TimingBeforeFiling'],
    },
    activeStepId: 'gewerbeanmeldung_gisa',
    lastMutationId: 'mut-1',
  };
}

describe('contracts Zod runtime schemas', () => {
  it('validates CreateSessionResponse, RefreshTokenResponse, ExtendSessionResponse, and ApiErrorEnvelope', () => {
    const createResponse: CreateSessionResponse = {
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-01',
      createdAt: '2026-04-01T10:00:00.000Z',
      locale: 'de-AT',
      transport: {
        provider: 'livekit',
        wsUrl: 'wss://rtc.example.at',
        roomName: 'bonko-sess-01',
        participantIdentity: 'founder-01',
        token: 'jwt-token',
        tokenExpiresAt: '2026-04-01T10:15:00.000Z',
      },
      timing: {
        idleWarningAfterSec: 240,
        idleTimeoutAfterSec: 300,
        maxDurationSec: 3600,
        heartbeatIntervalSec: 15,
      },
      capabilities: {
        voiceEnabled: true,
        cameraEnabled: true,
        screenShareEnabled: true,
        serverVadEnabled: true,
        bargeInEnabled: true,
        videoIngestionMode: 'webrtc_track',
        maxVideoFps: 2,
        maxFrameDimensionPx: 1280,
      },
      initialWorkflow: makeWorkflowSnapshot(),
      latestSeq: 0,
    };

    expect(CreateSessionResponseSchema.parse(createResponse)).toEqual(createResponse);

    expect(
      RefreshTokenResponseSchema.safeParse({
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-01',
        token: 'jwt-token-2',
        tokenExpiresAt: '2026-04-01T10:30:00.000Z',
        wsUrl: 'wss://rtc.example.at',
        requiresFullResync: false,
      }).success,
    ).toBe(true);

    expect(
      ExtendSessionResponseSchema.safeParse({
        sessionId: 'sess-01',
        newIdleTimeoutAt: '2026-04-01T10:25:00.000Z',
      }).success,
    ).toBe(true);

    expect(
      ApiErrorEnvelopeSchema.safeParse({
        error: {
          code: 'RATE_LIMITED',
          retryable: true,
          retryAfterMs: 1500,
          requestId: 'req-123',
          diagnosticMessage: 'Too many session calls',
        },
      }).success,
    ).toBe(true);
  });

  it('validates all TranscriptWireEvent variants', () => {
    const base = {
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-01',
      sentAtMs: 1775037600000,
    };

    const events: TranscriptWireEvent[] = [
      {
        ...base,
        eventId: 'evt-1',
        seq: 1,
        type: 'transcript.snapshot',
        payload: { items: [], snapshotAtSeq: 1 },
      },
      {
        ...base,
        eventId: 'evt-2',
        seq: 2,
        type: 'transcript.item.upsert',
        payload: {
          itemId: 'item-1',
          turnId: 'turn-1',
          revision: 1,
          timestampMs: 1775037601000,
          role: 'assistant',
          modality: 'voice',
          status: 'streaming',
          text: 'Hallo',
        },
      },
      {
        ...base,
        eventId: 'evt-3',
        seq: 3,
        type: 'transcript.item.delta',
        payload: {
          itemId: 'item-1',
          turnId: 'turn-1',
          revision: 2,
          offsetChar: 5,
          deltaText: ', wie kann ich helfen?',
        },
      },
      {
        ...base,
        eventId: 'evt-4',
        seq: 4,
        type: 'transcript.item.interrupted',
        payload: {
          itemId: 'item-1',
          turnId: 'turn-1',
          revision: 3,
          interruptedAtChar: 12,
          reason: 'user_barge_in',
          truncatedText: 'Hallo, wie',
        },
      },
      {
        ...base,
        eventId: 'evt-5',
        seq: 5,
        type: 'transcript.tool_call.upsert',
        payload: {
          itemId: 'item-1',
          turnId: 'turn-1',
          toolCall: {
            toolCallId: 'tc-1',
            toolName: 'update_workflow_facts',
            status: 'succeeded',
            startedAtMs: 1775037601000,
            finishedAtMs: 1775037601200,
            affectedStepIds: ['gewerbeanmeldung_gisa'],
          },
        },
      },
      {
        ...base,
        eventId: 'evt-6',
        seq: 6,
        type: 'transcript.attachment.added',
        payload: {
          itemId: 'item-1',
          turnId: 'turn-1',
          attachment: {
            attachmentId: 'att-1',
            source: 'screen',
            capturedAtMs: 1775037602000,
            width: 1280,
            height: 720,
          },
        },
      },
    ];

    for (const evt of events) {
      expect(TranscriptWireEventSchema.parse(evt)).toEqual(evt);
    }
  });

  it('validates all WorkflowWireEvent and ServerControlEvent variants', () => {
    const base = {
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-01',
      sentAtMs: 1775037600000,
    };

    const snapshot = makeWorkflowSnapshot();
    const workflowEvents: WorkflowWireEvent[] = [
      { ...base, eventId: 'wf-1', seq: 7, type: 'workflow.snapshot', payload: snapshot },
      {
        ...base,
        eventId: 'wf-2',
        seq: 8,
        type: 'workflow.patch',
        payload: {
          baseVersion: 1,
          newVersion: 2,
          updatedAt: '2026-04-01T10:02:00.000Z',
          factChanges: { plansEmployees: true },
        },
      },
      {
        ...base,
        eventId: 'wf-3',
        seq: 9,
        type: 'workflow.fact_proposal',
        payload: {
          proposalId: 'prop-1',
          factKey: 'expectedAnnualGrossRevenueEur',
          proposedValue: 62000,
          rationale: 'User mentioned exceeding 55,000 EUR in voice.',
        },
      },
      {
        ...base,
        eventId: 'wf-4',
        seq: 10,
        type: 'workflow.mutation_rejected',
        payload: {
          mutationId: 'mut-2',
          reason: 'VERSION_CONFLICT',
          authoritativeSnapshot: snapshot,
        },
      },
    ];

    for (const evt of workflowEvents) {
      expect(WorkflowWireEventSchema.parse(evt)).toEqual(evt);
    }

    const controlEvents: ServerControlEvent[] = [
      { ...base, eventId: 'c-1', seq: 11, type: 'vad.speech_started', payload: { turnId: 't-1' } },
      {
        ...base,
        eventId: 'c-2',
        seq: 12,
        type: 'vad.speech_ended',
        payload: { turnId: 't-1', hasTranscript: true },
      },
      {
        ...base,
        eventId: 'c-3',
        seq: 13,
        type: 'agent.turn_state',
        payload: { turnId: 't-2', state: 'speaking', activeItemId: 'item-2' },
      },
      {
        ...base,
        eventId: 'c-4',
        seq: 14,
        type: 'agent.video_attention',
        payload: { observing: true, source: 'screen', lastProcessedFrameSeq: 4 },
      },
      {
        ...base,
        eventId: 'c-5',
        seq: 15,
        type: 'session.idle_warning',
        payload: { secondsRemaining: 45, expiresAt: '2026-04-01T10:05:00.000Z' },
      },
      {
        ...base,
        eventId: 'c-6',
        seq: 16,
        type: 'session.ended',
        payload: { reason: 'user_ended' },
      },
    ];

    for (const evt of controlEvents) {
      expect(ServerControlEventSchema.parse(evt)).toEqual(evt);
    }
  });

  it('rejects malformed envelopes and invalid domain values', () => {
    expect(
      TranscriptWireEventSchema.safeParse({
        protocolVersion: '2.0',
        sessionId: 'sess-01',
        eventId: 'evt-bad',
        seq: 1,
        sentAtMs: 1775037600000,
        type: 'transcript.snapshot',
        payload: { items: [], snapshotAtSeq: 1 },
      }).success,
    ).toBe(false);

    expect(
      ServerControlEventSchema.safeParse({
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-01',
        eventId: 'evt-bad-seq',
        seq: -1,
        sentAtMs: 1775037600000,
        type: 'vad.speech_started',
        payload: { turnId: 't-1' },
      }).success,
    ).toBe(false);

    const brokenSnapshot = makeWorkflowSnapshot();
    const { gewerbeanmeldung_gisa: _omitted, ...incompleteSteps } = brokenSnapshot.steps;
    expect(
      WorkflowWireEventSchema.safeParse({
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-01',
        eventId: 'wf-bad-steps',
        seq: 20,
        sentAtMs: 1775037600000,
        type: 'workflow.snapshot',
        payload: {
          ...brokenSnapshot,
          steps: incompleteSteps,
        },
      }).success,
    ).toBe(false);
  });
});
