import { describe, expect, it } from 'vitest';
import { WorkflowSnapshotPayloadSchema } from '@/contracts/schemas';
import {
  AT_EINZELUNTERNEHMEN_2026_RULES,
  DEFAULT_EINZELUNTERNEHMEN_FACTS,
  WORKFLOW_PHASES,
  WORKFLOW_STEPS,
  WORKFLOW_STEP_IDS,
  getEinzelunternehmenRules,
  getIdAustriaDetailKey,
  getStepsForPhase,
  gruendungEinzelunternehmen,
  validateWorkflowDag,
  type EinzelunternehmenFacts,
  type StepOverridesMap,
  type WorkflowStepStatus,
} from '@/domain/einzelunternehmen';

function makeFacts(overrides: Partial<EinzelunternehmenFacts> = {}): EinzelunternehmenFacts {
  return {
    ...DEFAULT_EINZELUNTERNEHMEN_FACTS,
    ...overrides,
  };
}

describe('at-einzelunternehmen-2026 rules and DAG', () => {
  it('loads verified 2026 Austrian legal constants and validates acyclic 5-phase DAG', () => {
    expect(AT_EINZELUNTERNEHMEN_2026_RULES.jurisdiction).toBe('AT');
    expect(AT_EINZELUNTERNEHMEN_2026_RULES.legalForm).toBe('Einzelunternehmen');
    expect(AT_EINZELUNTERNEHMEN_2026_RULES.effectiveYear).toBe(2026);
    expect(AT_EINZELUNTERNEHMEN_2026_RULES.thresholds.ustKleinunternehmerGrossEur).toBe(55000);
    expect(AT_EINZELUNTERNEHMEN_2026_RULES.thresholds.ustToleranceUpperGrossEur).toBe(60500);
    expect(AT_EINZELUNTERNEHMEN_2026_RULES.thresholds.svsKleinunternehmerProfitAnnualEur).toBe(6613.2);
    expect(AT_EINZELUNTERNEHMEN_2026_RULES.thresholds.svsAccidentMonthlyEur).toBe(12.95);
    expect(AT_EINZELUNTERNEHMEN_2026_RULES.thresholds.kleinbetragsrechnungGrossEur).toBe(400);
    expect(AT_EINZELUNTERNEHMEN_2026_RULES.thresholds.firmenbuchConsecutive2YrEur).toBe(700000);

    expect(getEinzelunternehmenRules(2026)).toBe(AT_EINZELUNTERNEHMEN_2026_RULES);
    expect(getEinzelunternehmenRules(2025)).toBe(AT_EINZELUNTERNEHMEN_2026_RULES);

    expect(() => validateWorkflowDag()).not.toThrow();
    expect(WORKFLOW_PHASES).toHaveLength(5);
    expect(WORKFLOW_STEPS).toHaveLength(WORKFLOW_STEP_IDS.length);
    expect(getStepsForPhase(0).map((s) => s.id)).toEqual(['id_austria_setup', 'neufog_neufoe2']);
    expect(getStepsForPhase(4).map((s) => s.id)).toEqual([
      'oegk_elda_employees',
      'firmenbuch_eu',
    ]);

    for (const step of WORKFLOW_STEPS) {
      expect(step.getPortalUrl(AT_EINZELUNTERNEHMEN_2026_RULES)).toMatch(/^https:\/\//);
    }

    expect(getIdAustriaDetailKey('at')).toBe('steps.id_austria_setup.detailAt');
    expect(getIdAustriaDetailKey('non_at')).toBe('steps.id_austria_setup.detailNonAt');
    expect(getIdAustriaDetailKey('unknown')).toBe('steps.id_austria_setup.detailAt');
  });
});

describe('gruendungEinzelunternehmen DAG resolver', () => {
  it('resolves fresh default facts deterministically and passes WorkflowSnapshotPayloadSchema', () => {
    const nowIso = '2026-04-01T10:00:00.000Z';
    const result = gruendungEinzelunternehmen(DEFAULT_EINZELUNTERNEHMEN_FACTS, {}, { nowIso });

    expect(result.activeStepId).toBe('id_austria_setup');
    expect(result.steps.id_austria_setup.status).toBe('action_required' === result.steps.id_austria_setup.status ? 'action_required' : 'active');
    expect(result.steps.id_austria_setup.status).toBe('active');
    expect(result.steps.neufog_neufoe2.status).toBe('action_required');
    expect(result.steps.activity_classification.status).toBe('action_required');
    expect(result.steps.finanzamt_clarification.status).toBe('optional_inactive');
    expect(result.steps.oegk_elda_employees.status).toBe('optional_inactive');
    expect(result.steps.firmenbuch_eu.status).toBe('optional_inactive');

    const snapshotCheck = WorkflowSnapshotPayloadSchema.safeParse({
      version: 1,
      updatedAt: nowIso,
      facts: DEFAULT_EINZELUNTERNEHMEN_FACTS,
      userLockedFacts: [],
      steps: result.steps,
      legalStatus: result.legalStatus,
      activeStepId: result.activeStepId,
    });
    expect(snapshotCheck.success).toBe(true);
  });

  it('produces all 7 WorkflowStepStatus values across branches and wait states', () => {
    const facts = makeFacts({
      idAustriaStatus: 'full', // skipped_by_branch
      isFirstTimeFounder: true,
      tradeCategory: 'zuverlaessigkeitsgewerbe_95',
      qualificationProof: 'available', // completed
      vatRegime: 'kleinunternehmer',
      hasEuCrossBorderServices: false, // uid_and_ezustellung -> skipped_by_branch
      finanzamtRequestedClarification: null, // optional_inactive
      plansEmployees: false, // optional_inactive
      wantsFantasyName: false,
      expectedAnnualGrossRevenueEur: 40000,
    });

    const overrides: StepOverridesMap = {
      neufog_neufoe2: { status: 'completed', updatedBy: 'user' }, // completed
      gewerbeanmeldung_gisa: {
        status: 'async_waiting', // promoted to blocked_waiting for § 95!
        referenceNumber: 'GISA-95-001',
        updatedBy: 'user',
      },
      svs_registration: {
        status: 'async_waiting', // async_waiting
        updatedBy: 'user',
      },
      finanzonline_databox_setup: {
        status: 'active', // active
        updatedBy: 'user',
      },
      // finanzamt_verf24 remains action_required!
    };

    const result = gruendungEinzelunternehmen(facts, overrides, {
      nowIso: '2026-04-02T09:00:00.000Z',
    });

    const statuses = new Set<WorkflowStepStatus>(
      Object.values(result.steps).map((step) => step.status),
    );
    expect(statuses).toEqual(
      new Set<WorkflowStepStatus>([
        'action_required',
        'active',
        'completed',
        'async_waiting',
        'blocked_waiting',
        'skipped_by_branch',
        'optional_inactive',
      ]),
    );
  });

  it('handles Phase 0 branches: id_austria_setup (full, waiting, non_at) and neufog_neufoe2', () => {
    const withFullIdAndRepeatFounder = gruendungEinzelunternehmen(
      makeFacts({
        idAustriaStatus: 'full',
        citizenshipGroup: 'non_at',
        isFirstTimeFounder: false,
      }),
    );

    expect(withFullIdAndRepeatFounder.steps.id_austria_setup.status).toBe('skipped_by_branch');
    expect(withFullIdAndRepeatFounder.steps.id_austria_setup.skipReasonKey).toBe(
      'skipReasons.idAustriaAlreadyFull',
    );
    expect(withFullIdAndRepeatFounder.steps.neufog_neufoe2.status).toBe('skipped_by_branch');
    expect(withFullIdAndRepeatFounder.steps.neufog_neufoe2.skipReasonKey).toBe(
      'skipReasons.notFirstTimeFounder',
    );

    const withIdCompletedOverride = gruendungEinzelunternehmen(
      makeFacts({ idAustriaStatus: 'full' }),
      { id_austria_setup: { status: 'completed', updatedBy: 'user' } },
    );
    expect(withIdCompletedOverride.steps.id_austria_setup.status).toBe('completed');

    const withIdAsyncWait = gruendungEinzelunternehmen(
      makeFacts({ idAustriaStatus: 'none', citizenshipGroup: 'non_at' }),
      { id_austria_setup: { status: 'async_waiting', updatedBy: 'user', referenceNumber: 'LPD-1' } },
    );
    expect(withIdAsyncWait.steps.id_austria_setup.status).toBe('async_waiting');
    expect(withIdAsyncWait.steps.id_austria_setup.waitMetadata?.authority).toBe('ID_AUSTRIA_LPD_BH');
    expect(withIdAsyncWait.steps.id_austria_setup.waitMetadata?.blocking).toBe(false);
    expect(withIdAsyncWait.steps.id_austria_setup.waitMetadata?.referenceNumber).toBe('LPD-1');

    // Neuer Selbstständiger without employees/fantasy name makes NeuFö 2 optional_inactive
    const neuerSolo = gruendungEinzelunternehmen(
      makeFacts({
        tradeCategory: 'neuer_selbststaendiger',
        isFirstTimeFounder: true,
        plansEmployees: false,
        wantsFantasyName: false,
      }),
    );
    expect(neuerSolo.steps.neufog_neufoe2.status).toBe('optional_inactive');

    // Neuer Selbstständiger WITH employees keeps NeuFö 2 active/required for DB/DZ/WBF waiver
    const neuerWithEmployees = gruendungEinzelunternehmen(
      makeFacts({
        idAustriaStatus: 'full',
        tradeCategory: 'neuer_selbststaendiger',
        isFirstTimeFounder: true,
        plansEmployees: true,
      }),
    );
    expect(neuerWithEmployees.steps.neufog_neufoe2.status).toBe('active');
  });

  it('handles Phase 1 branches: freies_gewerbe, reglementiertes_gewerbe_standard, zuverlaessigkeitsgewerbe_95, neuer_selbststaendiger, freier_beruf', () => {
    // 1. Freies Gewerbe submitted -> async_waiting (non-blocking), qualification_proof skipped
    const freeSubmitted = gruendungEinzelunternehmen(
      makeFacts({
        idAustriaStatus: 'full',
        isFirstTimeFounder: false,
        tradeCategory: 'freies_gewerbe',
      }),
      {
        gewerbeanmeldung_gisa: {
          status: 'async_waiting',
          updatedBy: 'user',
          submittedAt: '2026-04-01T12:00:00.000Z',
        },
      },
    );
    expect(freeSubmitted.steps.activity_classification.status).toBe('completed');
    expect(freeSubmitted.steps.qualification_proof.status).toBe('skipped_by_branch');
    expect(freeSubmitted.steps.qualification_proof.skipReasonKey).toBe(
      'skipReasons.noQualificationNeededForFreeTrade',
    );
    expect(freeSubmitted.steps.gewerbeanmeldung_gisa.status).toBe('async_waiting');
    expect(freeSubmitted.steps.gewerbeanmeldung_gisa.waitMetadata?.blocking).toBe(false);
    expect(freeSubmitted.steps.gewerbeanmeldung_gisa.waitMetadata?.documentExpectedKey).toBe(
      'waitDocuments.gisaExtract',
    );

    // 2. Standard regulated trade WITH qualification proof available -> async_waiting (non-blocking § 340 GewO)
    const regComplete = gruendungEinzelunternehmen(
      makeFacts({
        idAustriaStatus: 'full',
        isFirstTimeFounder: false,
        tradeCategory: 'reglementiertes_gewerbe_standard',
        qualificationProof: 'available',
      }),
      {
        gewerbeanmeldung_gisa: { status: 'async_waiting', updatedBy: 'user' },
      },
    );
    expect(regComplete.steps.qualification_proof.status).toBe('completed');
    expect(regComplete.steps.gewerbeanmeldung_gisa.status).toBe('async_waiting');
    expect(regComplete.steps.gewerbeanmeldung_gisa.waitMetadata?.blocking).toBe(false);

    // 3. Standard regulated trade with MISSING qualification proof -> blocked_waiting
    const regMissingProof = gruendungEinzelunternehmen(
      makeFacts({
        idAustriaStatus: 'full',
        isFirstTimeFounder: false,
        tradeCategory: 'reglementiertes_gewerbe_standard',
        qualificationProof: 'missing',
      }),
      {
        qualification_proof: { status: 'blocked_waiting', updatedBy: 'user' },
        gewerbeanmeldung_gisa: { status: 'async_waiting', updatedBy: 'user' },
      },
    );
    expect(regMissingProof.steps.qualification_proof.status).toBe('blocked_waiting');
    expect(regMissingProof.steps.gewerbeanmeldung_gisa.status).toBe('blocked_waiting');
    expect(regMissingProof.steps.gewerbeanmeldung_gisa.waitMetadata?.blocking).toBe(true);
    expect(regMissingProof.steps.gewerbeanmeldung_gisa.waitMetadata?.blocksScopeKey).toBe(
      'waitBlocks.blocksWorkUntilQualificationApproved',
    );

    // 4. § 95 Zuverlässigkeitsgewerbe submitted -> ALWAYS blocked_waiting until completed
    const sec95Submitted = gruendungEinzelunternehmen(
      makeFacts({
        idAustriaStatus: 'full',
        isFirstTimeFounder: false,
        tradeCategory: 'zuverlaessigkeitsgewerbe_95',
        qualificationProof: 'available',
      }),
      {
        gewerbeanmeldung_gisa: { status: 'async_waiting', updatedBy: 'user' },
      },
    );
    expect(sec95Submitted.steps.gewerbeanmeldung_gisa.status).toBe('blocked_waiting');
    expect(sec95Submitted.steps.gewerbeanmeldung_gisa.waitMetadata?.blocking).toBe(true);
    expect(sec95Submitted.steps.gewerbeanmeldung_gisa.waitMetadata?.documentExpectedKey).toBe(
      'waitDocuments.section95Bescheid',
    );
    expect(sec95Submitted.steps.gewerbeanmeldung_gisa.waitMetadata?.blocksScopeKey).toBe(
      'waitBlocks.blocksWorkUntilSection95Rechtskraft',
    );

    // § 95 completed -> completed
    const sec95Completed = gruendungEinzelunternehmen(
      makeFacts({
        tradeCategory: 'zuverlaessigkeitsgewerbe_95',
        qualificationProof: 'available',
      }),
      { gewerbeanmeldung_gisa: { status: 'completed', updatedBy: 'user' } },
    );
    expect(sec95Completed.steps.gewerbeanmeldung_gisa.status).toBe('completed');

    // 5. Neuer Selbstständiger & Freier Beruf skip qualification_proof AND gewerbeanmeldung_gisa
    const neuer = gruendungEinzelunternehmen(
      makeFacts({ tradeCategory: 'neuer_selbststaendiger' }),
    );
    expect(neuer.steps.qualification_proof.status).toBe('skipped_by_branch');
    expect(neuer.steps.qualification_proof.skipReasonKey).toBe(
      'skipReasons.noGisaForNeuerSelbststaendiger',
    );
    expect(neuer.steps.gewerbeanmeldung_gisa.status).toBe('skipped_by_branch');
    expect(neuer.steps.gewerbeanmeldung_gisa.skipReasonKey).toBe(
      'skipReasons.noGisaForNeuerSelbststaendiger',
    );

    const freierBeruf = gruendungEinzelunternehmen(
      makeFacts({ tradeCategory: 'freier_beruf' }),
    );
    expect(freierBeruf.steps.qualification_proof.status).toBe('skipped_by_branch');
    expect(freierBeruf.steps.qualification_proof.skipReasonKey).toBe(
      'skipReasons.noGisaForFreierBeruf',
    );
    expect(freierBeruf.steps.gewerbeanmeldung_gisa.status).toBe('skipped_by_branch');
    expect(freierBeruf.steps.gewerbeanmeldung_gisa.skipReasonKey).toBe(
      'skipReasons.noGisaForFreierBeruf',
    );
  });

  it('handles Phase 2, Phase 3 (UID, Verf 24, Ergänzungsersuchen), and Phase 4 optional thresholds', () => {
    // Domestic Kleinunternehmer skips UID
    const kuDomestic = gruendungEinzelunternehmen(
      makeFacts({
        vatRegime: 'kleinunternehmer',
        hasEuCrossBorderServices: false,
        finanzamtRequestedClarification: false,
        plansEmployees: false,
        wantsFantasyName: false,
        expectedAnnualGrossRevenueEur: 700000, // exact 700k does not trigger > 700k
      }),
    );
    expect(kuDomestic.steps.uid_and_ezustellung.status).toBe('skipped_by_branch');
    expect(kuDomestic.steps.uid_and_ezustellung.skipReasonKey).toBe(
      'skipReasons.noUidRequiredForDomesticKleinunternehmer',
    );
    expect(kuDomestic.steps.finanzamt_clarification.status).toBe('skipped_by_branch');
    expect(kuDomestic.steps.finanzamt_clarification.skipReasonKey).toBe(
      'skipReasons.noClarificationRequested',
    );
    expect(kuDomestic.steps.oegk_elda_employees.status).toBe('optional_inactive');
    expect(kuDomestic.steps.firmenbuch_eu.status).toBe('optional_inactive');

    // Kleinunternehmer WITH EU cross-border services needs UID (non-blocking async_waiting when submitted)
    const kuEu = gruendungEinzelunternehmen(
      makeFacts({
        vatRegime: 'kleinunternehmer',
        hasEuCrossBorderServices: true,
        finanzamtRequestedClarification: true,
        plansEmployees: true,
        expectedAnnualGrossRevenueEur: 700001, // > 700k triggers mandatory Firmenbuch
      }),
      {
        svs_registration: { status: 'async_waiting', updatedBy: 'user' },
        finanzamt_verf24: { status: 'async_waiting', updatedBy: 'user' },
        uid_and_ezustellung: { status: 'async_waiting', updatedBy: 'user' },
        finanzamt_clarification: { status: 'async_waiting', updatedBy: 'user' },
        oegk_elda_employees: { status: 'blocked_waiting', updatedBy: 'user' },
        firmenbuch_eu: { status: 'async_waiting', updatedBy: 'user' },
      },
    );
    expect(kuEu.steps.svs_registration.status).toBe('async_waiting');
    expect(kuEu.steps.finanzamt_verf24.status).toBe('async_waiting');
    expect(kuEu.steps.uid_and_ezustellung.status).toBe('async_waiting');
    expect(kuEu.steps.uid_and_ezustellung.waitMetadata?.blocking).toBe(false);
    expect(kuEu.steps.finanzamt_clarification.status).toBe('async_waiting');
    expect(kuEu.steps.oegk_elda_employees.status).toBe('blocked_waiting');
    expect(kuEu.steps.firmenbuch_eu.status).toBe('async_waiting');

    // Regelbesteuerung UID waiting -> blocked_waiting (> 400 EUR VAT invoices blocked)
    const regelUidWait = gruendungEinzelunternehmen(
      makeFacts({
        vatRegime: 'regelbesteuerung',
        wantsFantasyName: true,
      }),
      {
        uid_and_ezustellung: { status: 'async_waiting', updatedBy: 'user' },
      },
    );
    expect(regelUidWait.steps.uid_and_ezustellung.status).toBe('blocked_waiting');
    expect(regelUidWait.steps.uid_and_ezustellung.waitMetadata?.blocking).toBe(true);
    expect(regelUidWait.steps.uid_and_ezustellung.waitMetadata?.blocksScopeKey).toBe(
      'waitBlocks.blocksInvoicesOver400UntilUid',
    );
    expect(regelUidWait.steps.firmenbuch_eu.status).toBe('action_required');
  });

  it('computes activeStepId fallback and null when all steps are finished', () => {
    const allDoneOverrides: StepOverridesMap = {
      neufog_neufoe2: { status: 'completed', updatedBy: 'user' },
      svs_registration: { status: 'completed', updatedBy: 'user' },
      finanzonline_databox_setup: { status: 'completed', updatedBy: 'user' },
      finanzamt_verf24: { status: 'completed', updatedBy: 'user' },
    };
    const completedRun = gruendungEinzelunternehmen(
      makeFacts({
        idAustriaStatus: 'full',
        tradeCategory: 'neuer_selbststaendiger',
        vatRegime: 'kleinunternehmer',
        hasEuCrossBorderServices: false,
        finanzamtRequestedClarification: false,
        plansEmployees: false,
        wantsFantasyName: false,
      }),
      allDoneOverrides,
    );

    expect(completedRun.activeStepId).toBeNull();
    expect(completedRun.phaseProgress[2]).toEqual({ completed: 1, total: 1 });
    expect(completedRun.phaseProgress[4]).toEqual({ completed: 0, total: 0 });
  });

  it('honors explicit active/completed overrides and selects blocked/waiting activeStepId fallbacks', () => {
    const activeOverrides = gruendungEinzelunternehmen(
      makeFacts({
        idAustriaStatus: 'none',
        isFirstTimeFounder: true,
        tradeCategory: 'reglementiertes_gewerbe_standard',
        qualificationProof: 'missing',
        vatRegime: 'regelbesteuerung',
        finanzamtRequestedClarification: true,
        plansEmployees: true,
        wantsFantasyName: true,
      }),
      {
        id_austria_setup: { status: 'active', updatedBy: 'user' },
        neufog_neufoe2: { status: 'active', updatedBy: 'user' },
        activity_classification: { status: 'active', updatedBy: 'user' },
        qualification_proof: { status: 'active', updatedBy: 'user' },
        gewerbeanmeldung_gisa: { status: 'active', updatedBy: 'user' },
        svs_registration: { status: 'active', updatedBy: 'user' },
        finanzonline_databox_setup: { status: 'completed', updatedBy: 'user' },
        finanzamt_verf24: { status: 'active', updatedBy: 'user' },
        uid_and_ezustellung: { status: 'active', updatedBy: 'user' },
        finanzamt_clarification: { status: 'completed', updatedBy: 'user' },
        oegk_elda_employees: { status: 'completed', updatedBy: 'user' },
        firmenbuch_eu: { status: 'completed', updatedBy: 'user' },
      },
    );

    expect(activeOverrides.activeStepId).toBe('id_austria_setup');
    expect(activeOverrides.steps.finanzonline_databox_setup.status).toBe('completed');
    expect(activeOverrides.steps.finanzamt_clarification.status).toBe('completed');
    expect(activeOverrides.steps.oegk_elda_employees.status).toBe('completed');
    expect(activeOverrides.steps.firmenbuch_eu.status).toBe('completed');

    // Blocked fallback when only blocked step remains actionable
    const blockedFallback = gruendungEinzelunternehmen(
      makeFacts({
        idAustriaStatus: 'full',
        isFirstTimeFounder: false,
        tradeCategory: 'zuverlaessigkeitsgewerbe_95',
        qualificationProof: 'available',
        vatRegime: 'kleinunternehmer',
        hasEuCrossBorderServices: false,
        finanzamtRequestedClarification: false,
      }),
      {
        gewerbeanmeldung_gisa: { status: 'blocked_waiting', updatedBy: 'user' },
        svs_registration: { status: 'completed', updatedBy: 'user' },
        finanzonline_databox_setup: { status: 'completed', updatedBy: 'user' },
        finanzamt_verf24: { status: 'completed', updatedBy: 'user' },
      },
    );
    expect(blockedFallback.activeStepId).toBe('gewerbeanmeldung_gisa');

    // Async waiting fallback when only async_waiting step remains
    const asyncFallback = gruendungEinzelunternehmen(
      makeFacts({
        idAustriaStatus: 'full',
        isFirstTimeFounder: false,
        tradeCategory: 'freies_gewerbe',
        vatRegime: 'kleinunternehmer',
        hasEuCrossBorderServices: false,
        finanzamtRequestedClarification: false,
      }),
      {
        gewerbeanmeldung_gisa: { status: 'async_waiting', updatedBy: 'user' },
        svs_registration: { status: 'completed', updatedBy: 'user' },
        finanzonline_databox_setup: { status: 'completed', updatedBy: 'user' },
        finanzamt_verf24: { status: 'completed', updatedBy: 'user' },
      },
    );
    expect(asyncFallback.activeStepId).toBe('gewerbeanmeldung_gisa');
  });
});
