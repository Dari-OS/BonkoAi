import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowSnapshotPayloadSchema } from '@/contracts/schemas';
import type { WorkflowSnapshotPayload } from '@/contracts/workflow';
import {
  DEFAULT_EINZELUNTERNEHMEN_FACTS,
  gruendungEinzelunternehmen,
} from '@/domain/einzelunternehmen';
import {
  WORKFLOW_DRAFT_STORAGE_KEY,
  hasPendingAuthoritiesReturnDelta,
  useWorkflowStore,
} from '@/stores/workflowStore';

function buildServerSnapshot(
  version: number,
  factOverrides: Partial<typeof DEFAULT_EINZELUNTERNEHMEN_FACTS> = {},
  userLockedFacts: (keyof typeof DEFAULT_EINZELUNTERNEHMEN_FACTS)[] = [],
): WorkflowSnapshotPayload {
  const facts = { ...DEFAULT_EINZELUNTERNEHMEN_FACTS, ...factOverrides };
  const resolved = gruendungEinzelunternehmen(facts, {}, { nowIso: '2026-04-01T10:00:00.000Z' });
  return {
    version,
    updatedAt: '2026-04-01T10:00:00.000Z',
    facts,
    userLockedFacts,
    steps: resolved.steps,
    legalStatus: resolved.legalStatus,
    activeStepId: resolved.activeStepId,
  };
}

describe('useWorkflowStore', () => {
  beforeEach(() => {
    localStorage.clear();
    useWorkflowStore.getState().resetWorkflow({
      nowIso: '2026-04-01T10:00:00.000Z',
      clearStorage: true,
    });
  });

  it('applies authoritative snapshots and validates against WorkflowSnapshotPayloadSchema', () => {
    const snapshot = buildServerSnapshot(
      3,
      {
        tradeCategory: 'freies_gewerbe',
        vatRegime: 'kleinunternehmer',
        businessStartDate: '2026-05-01',
      },
      ['vatRegime'],
    );

    useWorkflowStore.getState().applySnapshot(snapshot);
    const state = useWorkflowStore.getState();

    expect(state.version).toBe(3);
    expect(state.facts.tradeCategory).toBe('freies_gewerbe');
    expect(state.userLockedFacts).toEqual(['vatRegime']);
    expect(state.legalStatus.activeDeadlines).toHaveLength(2);
    expect(
      WorkflowSnapshotPayloadSchema.safeParse({
        version: state.version,
        updatedAt: state.updatedAt,
        facts: state.facts,
        userLockedFacts: state.userLockedFacts,
        steps: state.steps,
        legalStatus: state.legalStatus,
        activeStepId: state.activeStepId,
      }).success,
    ).toBe(true);
  });

  it('detects version gaps on applyPatch and ignores stale patches', () => {
    const store = useWorkflowStore.getState();
    store.applySnapshot(buildServerSnapshot(2, { tradeCategory: 'freies_gewerbe' }));

    // Stale patch (newVersion <= 2)
    const staleRes = store.applyPatch({
      baseVersion: 1,
      newVersion: 2,
      updatedAt: '2026-04-01T10:01:00.000Z',
      factChanges: { plansEmployees: true },
    });
    expect(staleRes).toEqual({ applied: false, versionGap: false, stale: true });
    expect(useWorkflowStore.getState().facts.plansEmployees).toBeNull();

    // Version gap (baseVersion 4 > current 2)
    const onVersionGap = vi.fn();
    const gapRes = store.applyPatch(
      {
        baseVersion: 4,
        newVersion: 5,
        updatedAt: '2026-04-01T10:02:00.000Z',
        factChanges: { plansEmployees: true },
      },
      { onVersionGap },
    );
    expect(gapRes).toEqual({ applied: false, versionGap: true, stale: false });
    expect(onVersionGap).toHaveBeenCalledWith({
      expectedVersion: 2,
      receivedBaseVersion: 4,
      receivedNewVersion: 5,
    });
    expect(useWorkflowStore.getState().versionGapDetected).toBe(true);
    expect(useWorkflowStore.getState().expectedNextVersion).toBe(2);
    expect(useWorkflowStore.getState().facts.plansEmployees).toBeNull();

    // Contiguous patch (baseVersion === 2 -> 3) clears gap and recalculates steps
    const okRes = store.applyPatch({
      baseVersion: 2,
      newVersion: 3,
      updatedAt: '2026-04-01T10:03:00.000Z',
      factChanges: { plansEmployees: true },
      lastMutationId: 'ai-patch-1',
    });
    expect(okRes).toEqual({ applied: true, versionGap: false, stale: false });
    expect(useWorkflowStore.getState().version).toBe(3);
    expect(useWorkflowStore.getState().versionGapDetected).toBe(false);
    expect(useWorkflowStore.getState().steps.oegk_elda_employees.status).toBe('action_required');
  });

  it('protects userLockedFacts against silent AI overwrites and handles fact proposals', () => {
    const store = useWorkflowStore.getState();
    store.applySnapshot(
      buildServerSnapshot(
        1,
        { expectedAnnualGrossRevenueEur: 40000, vatRegime: 'kleinunternehmer' },
        ['expectedAnnualGrossRevenueEur'],
      ),
    );

    // Non-own AI patch tries to overwrite locked revenue -> converted to factProposal instead!
    const patchResult = store.applyPatch({
      baseVersion: 1,
      newVersion: 2,
      updatedAt: '2026-04-01T10:05:00.000Z',
      triggeredByToolCallId: 'tc-42',
      factChanges: {
        expectedAnnualGrossRevenueEur: 62000,
        plansEmployees: true, // unlocked -> applied!
      },
    });
    expect(patchResult.applied).toBe(true);
    expect(useWorkflowStore.getState().facts.expectedAnnualGrossRevenueEur).toBe(40000);
    expect(useWorkflowStore.getState().facts.plansEmployees).toBe(true);
    expect(useWorkflowStore.getState().factProposals).toHaveLength(1);

    const autoProposal = useWorkflowStore.getState().factProposals[0];
    // Rejecting keeps locked value intact
    const rejectResult = useWorkflowStore
      .getState()
      .resolveFactProposal(autoProposal.proposalId, 'reject');
    expect(rejectResult?.decision).toBe('reject');
    expect(useWorkflowStore.getState().facts.expectedAnnualGrossRevenueEur).toBe(40000);
    expect(useWorkflowStore.getState().factProposals).toHaveLength(0);

    // Explicit fact proposal accepted updates fact & keeps lock
    useWorkflowStore.getState().applyFactProposal({
      proposalId: 'prop-rev-2',
      factKey: 'expectedAnnualGrossRevenueEur',
      proposedValue: 58000,
      rationale: 'Founder estimated 58k EUR in follow-up.',
    });
    const acceptResult = useWorkflowStore
      .getState()
      .resolveFactProposal('prop-rev-2', 'accept', {
        mutationId: 'mut-prop-accept',
        nowIso: '2026-04-01T10:06:00.000Z',
      });
    expect(acceptResult?.decision).toBe('accept');
    expect(acceptResult?.overrideIntent).toEqual({
      mutationId: 'mut-prop-accept',
      baseVersion: 2,
      changes: { expectedAnnualGrossRevenueEur: 58000 },
      lockFacts: true,
    });
    expect(useWorkflowStore.getState().facts.expectedAnnualGrossRevenueEur).toBe(58000);
    expect(useWorkflowStore.getState().legalStatus.warningKeys).toContain(
      'warnings.ustToleranceBand',
    );
    expect(
      useWorkflowStore.getState().resolveFactProposal('non-existent', 'accept'),
    ).toBeNull();
  });

  it('computes pure previewFactOverrideDiff without mutating store state', () => {
    const store = useWorkflowStore.getState();
    store.applySnapshot(
      buildServerSnapshot(1, {
        idAustriaStatus: 'full',
        tradeCategory: 'freies_gewerbe',
        vatRegime: 'kleinunternehmer',
      }),
    );

    const beforeFacts = useWorkflowStore.getState().facts;
    const beforeSteps = useWorkflowStore.getState().steps;

    const preview = useWorkflowStore.getState().previewFactOverrideDiff({
      tradeCategory: 'neuer_selbststaendiger',
      businessStartDate: '2026-05-01',
      plansEmployees: true,
      vatRegime: 'regelbesteuerung',
    });

    // Store state MUST remain untouched
    expect(useWorkflowStore.getState().facts).toBe(beforeFacts);
    expect(useWorkflowStore.getState().steps).toBe(beforeSteps);
    expect(useWorkflowStore.getState().facts.tradeCategory).toBe('freies_gewerbe');

    expect(preview.changedFacts).toEqual([
      'tradeCategory',
      'businessStartDate',
      'plansEmployees',
      'vatRegime',
    ]);
    expect(preview.canWorkChanged).toBe(true);
    expect(preview.previousLegalStatus.canWork).toBe('not_yet');
    expect(preview.nextLegalStatus.canWork).toBe('allowed');
    expect(preview.canIssueInvoicesChanged).toBe(true);
    expect(preview.nextLegalStatus.canIssueInvoices).toBe('limited_up_to_400');
    expect(preview.addedDeadlines).toHaveLength(2);
    expect(preview.removedDeadlines).toHaveLength(0);
    expect(preview.stepChanges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stepId: 'gewerbeanmeldung_gisa',
          toStatus: 'skipped_by_branch',
        }),
        expect.objectContaining({
          stepId: 'oegk_elda_employees',
          toStatus: 'action_required',
        }),
      ]),
    );
  });

  it('supports optimistic mutations, OCC VERSION_CONFLICT rollback, and revertByMutationId', () => {
    const authSnapshot = buildServerSnapshot(5, {
      idAustriaStatus: 'full',
      tradeCategory: 'freies_gewerbe',
      vatRegime: 'kleinunternehmer',
    });
    useWorkflowStore.getState().applySnapshot(authSnapshot);

    // 1. Optimistic fact override
    const factIntent = useWorkflowStore.getState().applyOptimisticFactOverride({
      changes: { wantsFantasyName: true },
      lockFacts: true,
      mutationId: 'mut-opt-1',
      nowIso: '2026-04-01T11:00:00.000Z',
    });
    expect(factIntent.baseVersion).toBe(5);
    expect(useWorkflowStore.getState().facts.wantsFantasyName).toBe(true);
    expect(useWorkflowStore.getState().userLockedFacts).toContain('wantsFantasyName');
    expect(useWorkflowStore.getState().steps.firmenbuch_eu.status).toBe('action_required');
    expect(useWorkflowStore.getState().pendingMutations).toHaveLength(1);

    // 2. Optimistic step acknowledge (submit GISA)
    const stepIntent = useWorkflowStore.getState().applyOptimisticStepAcknowledge({
      stepId: 'gewerbeanmeldung_gisa',
      targetStatus: 'async_waiting',
      referenceNumber: 'GISA-2026-77',
      mutationId: 'mut-opt-2',
      nowIso: '2026-04-01T11:01:00.000Z',
    });
    expect(stepIntent.baseVersion).toBe(5);
    expect(useWorkflowStore.getState().steps.gewerbeanmeldung_gisa.status).toBe('async_waiting');
    expect(
      useWorkflowStore.getState().steps.gewerbeanmeldung_gisa.waitMetadata?.referenceNumber,
    ).toBe('GISA-2026-77');
    expect(useWorkflowStore.getState().legalStatus.canWork).toBe('allowed');
    expect(useWorkflowStore.getState().pendingMutations).toHaveLength(2);

    // 3. Revert second pending mutation cleanly
    expect(useWorkflowStore.getState().revertByMutationId('mut-opt-2')).toBe(true);
    expect(useWorkflowStore.getState().pendingMutations).toHaveLength(1);
    expect(useWorkflowStore.getState().steps.gewerbeanmeldung_gisa.status).toBe('action_required');
    expect(useWorkflowStore.getState().facts.wantsFantasyName).toBe(true);

    // 4. OCC rejection rolls back remaining optimistic state to authoritative snapshot
    useWorkflowStore.getState().applyMutationRejected({
      mutationId: 'mut-opt-1',
      reason: 'VERSION_CONFLICT',
      authoritativeSnapshot: buildServerSnapshot(6, {
        idAustriaStatus: 'full',
        tradeCategory: 'freies_gewerbe',
        vatRegime: 'kleinunternehmer',
        wantsFantasyName: false,
      }),
    });

    const rolledBack = useWorkflowStore.getState();
    expect(rolledBack.version).toBe(6);
    expect(rolledBack.facts.wantsFantasyName).toBe(false);
    expect(rolledBack.userLockedFacts).toEqual([]);
    expect(rolledBack.pendingMutations).toHaveLength(0);
    expect(rolledBack.lastConflictReason).toBe('VERSION_CONFLICT');

    rolledBack.clearConflictReason();
    expect(useWorkflowStore.getState().lastConflictReason).toBeNull();

    // 5. Server AI patch undo via revertByMutationId preserves authoritative server version (7)
    useWorkflowStore.getState().applyPatch({
      baseVersion: 6,
      newVersion: 7,
      updatedAt: '2026-04-01T11:10:00.000Z',
      lastMutationId: 'ai-mut-7',
      factChanges: { plansEmployees: true },
    });
    expect(useWorkflowStore.getState().facts.plansEmployees).toBe(true);
    expect(useWorkflowStore.getState().revertByMutationId('ai-mut-7')).toBe(true);
    expect(useWorkflowStore.getState().version).toBe(7);
    expect(useWorkflowStore.getState().facts.plansEmployees).toBeNull();
    expect(useWorkflowStore.getState().revertByMutationId('unknown-mut')).toBe(false);
  });

  it('persists localStorage draft and captures previousVisitAt for multi-week return delta', () => {
    const store = useWorkflowStore.getState();
    store.applyOptimisticFactOverride({
      changes: {
        idAustriaStatus: 'full',
        tradeCategory: 'freies_gewerbe',
        vatRegime: 'kleinunternehmer',
      },
      nowIso: '2026-04-01T08:00:00.000Z',
    });
    store.applyOptimisticStepAcknowledge({
      stepId: 'gewerbeanmeldung_gisa',
      targetStatus: 'async_waiting',
      nowIso: '2026-04-01T08:05:00.000Z',
    });

    const rawDraft = localStorage.getItem(WORKFLOW_DRAFT_STORAGE_KEY);
    expect(rawDraft).not.toBeNull();

    // Simulate returning 14 days later
    const hydrated = useWorkflowStore.getState().hydrateDraft('2026-04-15T09:00:00.000Z');
    expect(hydrated).toBe(true);

    const afterReturn = useWorkflowStore.getState();
    expect(afterReturn.previousVisitAt).toBe('2026-04-01T08:05:00.000Z');
    expect(afterReturn.lastVisitedAt).toBe('2026-04-15T09:00:00.000Z');
    expect(afterReturn.facts.tradeCategory).toBe('freies_gewerbe');
    expect(afterReturn.steps.gewerbeanmeldung_gisa.status).toBe('async_waiting');
    expect(hasPendingAuthoritiesReturnDelta(afterReturn)).toBe(true);

    // Returning only 2 hours later does not trigger >= 24h delta banner
    useWorkflowStore.getState().hydrateDraft('2026-04-15T11:00:00.000Z');
    expect(hasPendingAuthoritiesReturnDelta(useWorkflowStore.getState())).toBe(false);

    // Toggle lock manually & clear draft
    useWorkflowStore.getState().setFactLocked('vatRegime', false);
    expect(useWorkflowStore.getState().userLockedFacts).not.toContain('vatRegime');
    useWorkflowStore.getState().setFactLocked('vatRegime', true);
    expect(useWorkflowStore.getState().userLockedFacts).toContain('vatRegime');
    useWorkflowStore.getState().persistDraft('2026-04-16T09:00:00.000Z');
    expect(useWorkflowStore.getState().lastVisitedAt).toBe('2026-04-16T09:00:00.000Z');

    expect(
      hasPendingAuthoritiesReturnDelta({
        previousVisitAt: null,
        lastVisitedAt: '2026-04-16T09:00:00.000Z',
        steps: useWorkflowStore.getState().steps,
      }),
    ).toBe(false);

    useWorkflowStore.getState().clearDraft();
    expect(localStorage.getItem(WORKFLOW_DRAFT_STORAGE_KEY)).toBeNull();
    expect(useWorkflowStore.getState().hydrateDraft()).toBe(false);
  });

  it('reconciles own optimistic mutations on server ack patch and preserves step aiNote', () => {
    useWorkflowStore.getState().applySnapshot(
      buildServerSnapshot(1, {
        idAustriaStatus: 'full',
        isFirstTimeFounder: false,
        tradeCategory: 'freies_gewerbe',
      }),
    );

    const intent = useWorkflowStore.getState().applyOptimisticFactOverride({
      changes: { expectedAnnualGrossRevenueEur: 48000 },
      lockFacts: true,
      mutationId: 'mut-own-1',
      nowIso: '2026-04-01T12:00:00.000Z',
    });
    expect(useWorkflowStore.getState().pendingMutations).toHaveLength(1);

    const ackRes = useWorkflowStore.getState().applyPatch({
      baseVersion: 1,
      newVersion: 2,
      updatedAt: '2026-04-01T12:00:05.000Z',
      lastMutationId: intent.mutationId,
      factChanges: { expectedAnnualGrossRevenueEur: 48000 },
      stepChanges: [
        {
          stepId: 'svs_registration',
          status: 'active',
          aiNote: 'Kleinunternehmerbefreiung möglich',
          updatedAt: '2026-04-01T12:00:05.000Z',
          updatedBy: 'agent',
        },
      ],
    });
    expect(ackRes).toEqual({ applied: true, versionGap: false, stale: false });
    expect(useWorkflowStore.getState().pendingMutations).toHaveLength(0);
    expect(useWorkflowStore.getState().steps.svs_registration.status).toBe('active');
    expect(useWorkflowStore.getState().steps.svs_registration.aiNote).toBe(
      'Kleinunternehmerbefreiung möglich',
    );

    // Also reverts confirmed optimistic override cleanly while keeping server version 2
    expect(useWorkflowStore.getState().revertByMutationId('mut-own-1')).toBe(true);
    expect(useWorkflowStore.getState().version).toBe(2);
    expect(useWorkflowStore.getState().facts.expectedAnnualGrossRevenueEur).toBeNull();
    expect(useWorkflowStore.getState().userLockedFacts).not.toContain(
      'expectedAnnualGrossRevenueEur',
    );
  });
});
