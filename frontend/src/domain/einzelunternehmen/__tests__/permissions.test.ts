import { describe, expect, it } from 'vitest';
import {
  AT_EINZELUNTERNEHMEN_2026_RULES,
  DEFAULT_EINZELUNTERNEHMEN_FACTS,
  addDaysToIsoDate,
  calculateLegalStatus,
  evaluateSvsExemption,
  gruendungEinzelunternehmen,
  parseIsoCalendarDate,
  type EinzelunternehmenFacts,
  type StepOverridesMap,
} from '@/domain/einzelunternehmen';

function makeFacts(overrides: Partial<EinzelunternehmenFacts> = {}): EinzelunternehmenFacts {
  return {
    ...DEFAULT_EINZELUNTERNEHMEN_FACTS,
    ...overrides,
  };
}

function resolveStatus(
  factOverrides: Partial<EinzelunternehmenFacts>,
  stepOverrides: StepOverridesMap = {},
) {
  const facts = makeFacts(factOverrides);
  const resolved = gruendungEinzelunternehmen(facts, stepOverrides, {
    rules: AT_EINZELUNTERNEHMEN_2026_RULES,
    nowIso: '2026-04-01T10:00:00.000Z',
  });
  return {
    facts,
    steps: resolved.steps,
    legalStatus: calculateLegalStatus(facts, resolved.steps, AT_EINZELUNTERNEHMEN_2026_RULES),
  };
}

describe('calendar date helpers', () => {
  it('parses valid ISO calendar dates and adds days across leap-year and month boundaries', () => {
    expect(parseIsoCalendarDate('2026-04-01')).toEqual({ year: 2026, month: 4, day: 1 });
    expect(parseIsoCalendarDate('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 });
    expect(parseIsoCalendarDate('2026-02-30')).toBeNull();
    expect(parseIsoCalendarDate('2026-13-01')).toBeNull();
    expect(parseIsoCalendarDate('invalid')).toBeNull();

    expect(addDaysToIsoDate('2026-04-01', 30)).toBe('2026-05-01');
    expect(addDaysToIsoDate('2024-02-28', 2)).toBe('2024-03-01');
    expect(addDaysToIsoDate('2026-12-15', 30)).toBe('2027-01-14');
    expect(addDaysToIsoDate('bad-date', 30)).toBeNull();
  });
});

describe('calculateLegalStatus work and 3-state invoicing capabilities', () => {
  it('enforces § 340 GewO (allowed upon valid filing) vs § 95 GewO (blocked until Bescheid)', () => {
    // Unknown activity -> not_yet
    const unknown = resolveStatus({ tradeCategory: 'unknown' });
    expect(unknown.legalStatus.canWork).toBe('not_yet');
    expect(unknown.legalStatus.canWorkReasonKey).toBe('capabilities.work.notYetClassificationMissing');
    expect(unknown.legalStatus.canIssueInvoices).toBe('not_yet');

    // Freies Gewerbe before filing -> not_yet
    const freeBefore = resolveStatus({ tradeCategory: 'freies_gewerbe' });
    expect(freeBefore.legalStatus.canWork).toBe('not_yet');
    expect(freeBefore.legalStatus.canWorkReasonKey).toBe('capabilities.work.notYetGisaPending');
    expect(freeBefore.legalStatus.canIssueInvoices).toBe('not_yet');

    // Freies Gewerbe submitted (async_waiting) -> allowed immediately (§ 340 Abs. 1 GewO)
    const freeFiled = resolveStatus(
      { tradeCategory: 'freies_gewerbe', vatRegime: 'kleinunternehmer' },
      { gewerbeanmeldung_gisa: { status: 'async_waiting', updatedBy: 'user' } },
    );
    expect(freeFiled.legalStatus.canWork).toBe('allowed');
    expect(freeFiled.legalStatus.canWorkReasonKey).toBe('capabilities.work.allowedFreeOrStandard340');
    expect(freeFiled.legalStatus.canIssueInvoices).toBe('full');
    expect(freeFiled.legalStatus.canIssueInvoicesReasonKey).toBe(
      'capabilities.invoices.fullKleinunternehmer',
    );

    // Regulated trade with proof available + submitted -> allowed immediately (§ 340 Abs. 1 GewO)
    const regAllowed = resolveStatus(
      {
        tradeCategory: 'reglementiertes_gewerbe_standard',
        qualificationProof: 'available',
        vatRegime: 'kleinunternehmer',
      },
      {
        gewerbeanmeldung_gisa: { status: 'async_waiting', updatedBy: 'user' },
        finanzamt_verf24: { status: 'completed', updatedBy: 'user' },
      },
    );
    expect(regAllowed.legalStatus.canWork).toBe('allowed');
    expect(regAllowed.legalStatus.canIssueInvoices).toBe('full');
    expect(regAllowed.legalStatus.canIssueInvoicesReasonKey).toBe(
      'capabilities.invoices.fullWithSteuernummer',
    );

    // Regulated trade before filing with missing proof -> not_yet with missing proof reason
    const regMissingBefore = resolveStatus({
      tradeCategory: 'reglementiertes_gewerbe_standard',
      qualificationProof: 'missing',
    });
    expect(regMissingBefore.legalStatus.canWork).toBe('not_yet');
    expect(regMissingBefore.legalStatus.canWorkReasonKey).toBe(
      'capabilities.work.blockedMissingQualification',
    );

    // Regulated trade submitted with missing proof -> blocked_section_95
    const regMissingFiled = resolveStatus(
      {
        tradeCategory: 'reglementiertes_gewerbe_standard',
        qualificationProof: 'missing',
      },
      { gewerbeanmeldung_gisa: { status: 'async_waiting', updatedBy: 'user' } },
    );
    expect(regMissingFiled.legalStatus.canWork).toBe('blocked_section_95');
    expect(regMissingFiled.legalStatus.canWorkReasonKey).toBe(
      'capabilities.work.blockedMissingQualification',
    );
    expect(regMissingFiled.legalStatus.canIssueInvoices).toBe('not_yet');

    // § 95 Zuverlässigkeitsgewerbe before filing -> not_yet
    const sec95Before = resolveStatus({
      tradeCategory: 'zuverlaessigkeitsgewerbe_95',
      qualificationProof: 'available',
    });
    expect(sec95Before.legalStatus.canWork).toBe('not_yet');

    // § 95 submitted -> blocked_section_95 until completed
    const sec95Waiting = resolveStatus(
      {
        tradeCategory: 'zuverlaessigkeitsgewerbe_95',
        qualificationProof: 'available',
      },
      { gewerbeanmeldung_gisa: { status: 'blocked_waiting', updatedBy: 'user' } },
    );
    expect(sec95Waiting.legalStatus.canWork).toBe('blocked_section_95');
    expect(sec95Waiting.legalStatus.canWorkReasonKey).toBe('capabilities.work.blockedSection95');
    expect(sec95Waiting.legalStatus.warningKeys).toContain('warnings.section95WaitBeforeWork');

    // § 95 completed -> allowed
    const sec95Approved = resolveStatus(
      {
        tradeCategory: 'zuverlaessigkeitsgewerbe_95',
        qualificationProof: 'available',
        vatRegime: 'unknown',
      },
      { gewerbeanmeldung_gisa: { status: 'completed', updatedBy: 'user' } },
    );
    expect(sec95Approved.legalStatus.canWork).toBe('allowed');
    expect(sec95Approved.legalStatus.canWorkReasonKey).toBe(
      'capabilities.work.allowedSection95Approved',
    );
    expect(sec95Approved.legalStatus.canIssueInvoices).toBe('limited_up_to_400');

    // Neuer Selbstständiger & Freier Beruf allowed without GISA
    const neuer = resolveStatus({ tradeCategory: 'neuer_selbststaendiger' });
    expect(neuer.legalStatus.canWork).toBe('allowed');
    expect(neuer.legalStatus.canWorkReasonKey).toBe(
      'capabilities.work.allowedNeuerSelbststaendiger',
    );

    const freier = resolveStatus({ tradeCategory: 'freier_beruf' });
    expect(freier.legalStatus.canWork).toBe('allowed');
    expect(freier.legalStatus.canWorkReasonKey).toBe('capabilities.work.allowedFreierBeruf');
  });

  it('enforces 3-state invoicing under Regelbesteuerung until UID is issued', () => {
    const waitingUid = resolveStatus(
      {
        tradeCategory: 'freies_gewerbe',
        vatRegime: 'regelbesteuerung',
      },
      {
        gewerbeanmeldung_gisa: { status: 'async_waiting', updatedBy: 'user' },
        uid_and_ezustellung: { status: 'blocked_waiting', updatedBy: 'user' },
      },
    );
    expect(waitingUid.legalStatus.canWork).toBe('allowed');
    expect(waitingUid.legalStatus.canIssueInvoices).toBe('limited_up_to_400');
    expect(waitingUid.legalStatus.canIssueInvoicesReasonKey).toBe(
      'capabilities.invoices.limitedUpTo400NoUid',
    );
    expect(waitingUid.legalStatus.warningKeys).toContain('warnings.b2bRecipientUidThreshold');

    const withUid = resolveStatus(
      {
        tradeCategory: 'freies_gewerbe',
        vatRegime: 'regelbesteuerung',
      },
      {
        gewerbeanmeldung_gisa: { status: 'completed', updatedBy: 'user' },
        uid_and_ezustellung: { status: 'completed', updatedBy: 'user' },
      },
    );
    expect(withUid.legalStatus.canIssueInvoices).toBe('full');
    expect(withUid.legalStatus.canIssueInvoicesReasonKey).toBe(
      'capabilities.invoices.fullRegelbesteuerungWithUid',
    );
  });

  it('computes and clears 30-day statutory deadlines from businessStartDate', () => {
    const noDate = resolveStatus({ businessStartDate: null });
    expect(noDate.legalStatus.activeDeadlines).toEqual([]);

    const invalidDate = resolveStatus({ businessStartDate: '2026-02-30' });
    expect(invalidDate.legalStatus.activeDeadlines).toEqual([]);

    const bothOpen = resolveStatus({ businessStartDate: '2026-04-01' });
    expect(bothOpen.legalStatus.activeDeadlines).toEqual([
      { id: 'svs_1m', dueDate: '2026-05-01', labelKey: 'deadlines.svs1m' },
      { id: 'finanzamt_verf24_1m', dueDate: '2026-05-01', labelKey: 'deadlines.finanzamtVerf241m' },
    ]);
    expect(bothOpen.legalStatus.warningKeys).toContain('warnings.icsExportReminder');

    const svsDone = resolveStatus(
      { businessStartDate: '2026-04-01' },
      { svs_registration: { status: 'completed', updatedBy: 'user' } },
    );
    expect(svsDone.legalStatus.activeDeadlines).toEqual([
      { id: 'finanzamt_verf24_1m', dueDate: '2026-05-01', labelKey: 'deadlines.finanzamtVerf241m' },
    ]);

    const bothDone = resolveStatus(
      { businessStartDate: '2026-04-01' },
      {
        svs_registration: { status: 'completed', updatedBy: 'user' },
        finanzamt_verf24: { status: 'completed', updatedBy: 'user' },
      },
    );
    expect(bothDone.legalStatus.activeDeadlines).toEqual([]);
    expect(bothDone.legalStatus.warningKeys).not.toContain('warnings.icsExportReminder');
  });

  it('evaluates exact 2026 thresholds for USt €55k/€60.5k, SVS €6,613.20/€12.95, EU €11k, ELDA, and Firmenbuch €700k', () => {
    // SVS exact boundary: €55,000 gross & €6,613.20 profit -> eligible
    const svsBoundaryIn = evaluateSvsExemption(
      makeFacts({
        expectedAnnualGrossRevenueEur: 55000,
        expectedAnnualProfitEur: 6613.2,
        isAlsoEmployedAsvg: true,
      }),
      AT_EINZELUNTERNEHMEN_2026_RULES,
    );
    expect(svsBoundaryIn.eligibleForKleinunternehmerExemption).toBe(true);
    expect(svsBoundaryIn.isNearProfitCap).toBe(true);
    expect(svsBoundaryIn.asvgMehrfachversicherungCheck).toBe(true);
    expect(svsBoundaryIn.mandatoryAccidentMonthlyEur).toBe(12.95);
    expect(svsBoundaryIn.mandatoryAccidentQuarterlyEur).toBe(38.85);

    // SVS profit €6,613.21 -> ineligible
    const svsProfitOver = evaluateSvsExemption(
      makeFacts({
        expectedAnnualGrossRevenueEur: 40000,
        expectedAnnualProfitEur: 6613.21,
      }),
    );
    expect(svsProfitOver.eligibleForKleinunternehmerExemption).toBe(false);

    // SVS turnover €55,001 -> ineligible even with low profit
    const svsTurnoverOver = evaluateSvsExemption(
      makeFacts({
        expectedAnnualGrossRevenueEur: 55001,
        expectedAnnualProfitEur: 5000,
      }),
    );
    expect(svsTurnoverOver.eligibleForKleinunternehmerExemption).toBe(false);

    // Unknown SVS numbers -> null
    expect(evaluateSvsExemption(makeFacts()).eligibleForKleinunternehmerExemption).toBeNull();

    // USt €55,000 exact -> no tolerance warning
    const ustAt55k = resolveStatus({
      vatRegime: 'kleinunternehmer',
      expectedAnnualGrossRevenueEur: 55000,
      expectedAnnualProfitEur: 6613.2,
    });
    expect(ustAt55k.legalStatus.warningKeys).not.toContain('warnings.ustToleranceBand');
    expect(ustAt55k.legalStatus.warningKeys).not.toContain('warnings.ustToleranceExceeded');
    expect(ustAt55k.legalStatus.warningKeys).toContain('warnings.svsKleinunternehmerExemption');

    // USt €55,001 and €60,500 -> tolerance band warning
    const ustAt55001 = resolveStatus({
      vatRegime: 'kleinunternehmer',
      expectedAnnualGrossRevenueEur: 55001,
    });
    expect(ustAt55001.legalStatus.warningKeys).toContain('warnings.ustToleranceBand');

    const ustAt60500 = resolveStatus({
      vatRegime: 'kleinunternehmer',
      expectedAnnualGrossRevenueEur: 60500,
    });
    expect(ustAt60500.legalStatus.warningKeys).toContain('warnings.ustToleranceBand');

    // USt €60,501 under kleinunternehmer -> exceeded warning
    const ustAt60501 = resolveStatus({
      vatRegime: 'kleinunternehmer',
      expectedAnnualGrossRevenueEur: 60501,
    });
    expect(ustAt60501.legalStatus.warningKeys).toContain('warnings.ustToleranceExceeded');

    // Regelbesteuerung over €60,500 does not warn about Kleinunternehmer tolerance exceeded
    const regelOver60500 = resolveStatus({
      vatRegime: 'regelbesteuerung',
      expectedAnnualGrossRevenueEur: 700001,
      hasEuCrossBorderServices: true,
      plansEmployees: true,
      isAlsoEmployedAsvg: true,
      citizenshipGroup: 'non_at',
      idAustriaStatus: 'none',
    });
    expect(regelOver60500.legalStatus.warningKeys).not.toContain('warnings.ustToleranceExceeded');
    expect(regelOver60500.legalStatus.warningKeys).toContain('warnings.idAustriaRebrandedJune2025');
    expect(regelOver60500.legalStatus.warningKeys).toContain('warnings.idAustriaNonAtLpdFinanzamt');
    expect(regelOver60500.legalStatus.warningKeys).toContain('warnings.svsAsvgMehrfachversicherung');
    expect(regelOver60500.legalStatus.warningKeys).toContain('warnings.euAcquisitionThreshold');
    expect(regelOver60500.legalStatus.warningKeys).toContain(
      'warnings.firmenbuchMandatoryThresholds',
    );
    expect(regelOver60500.legalStatus.warningKeys).toContain('warnings.eldaBeforeFirstWorkday');
  });
});
