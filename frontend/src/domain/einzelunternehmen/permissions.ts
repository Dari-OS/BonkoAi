import type { WorkflowStepRuntimeState } from '@/contracts/workflow';
import type { WorkflowI18nKey } from '../../i18n/keys';
import { AT_EINZELUNTERNEHMEN_2026_RULES } from './rules';
import type {
  DerivedLegalStatus,
  EinzelunternehmenFacts,
  EinzelunternehmenRules2026,
  InvoiceCapability,
  StatutoryDeadline,
  WorkCapability,
  WorkflowStepId,
} from './types';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface CalendarDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export function parseIsoCalendarDate(isoDate: string): CalendarDateParts | null {
  const match = ISO_DATE_RE.exec(isoDate.trim());
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));

  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  return { year, month, day };
}

export function addDaysToIsoDate(isoDate: string, days: number): string | null {
  const parts = parseIsoCalendarDate(isoDate);
  if (!parts) {
    return null;
  }

  const target = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  const y = String(target.getUTCFullYear()).padStart(4, '0');
  const m = String(target.getUTCMonth() + 1).padStart(2, '0');
  const d = String(target.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export interface SvsEvaluation {
  readonly eligibleForKleinunternehmerExemption: boolean | null;
  readonly isNearProfitCap: boolean;
  readonly asvgMehrfachversicherungCheck: boolean;
  readonly mandatoryAccidentMonthlyEur: number;
  readonly mandatoryAccidentQuarterlyEur: number;
  readonly profitCapAnnualEur: number;
  readonly turnoverCapGrossEur: number;
}

export function evaluateSvsExemption(
  facts: EinzelunternehmenFacts,
  rules: EinzelunternehmenRules2026 = AT_EINZELUNTERNEHMEN_2026_RULES,
): SvsEvaluation {
  const turnoverCap = rules.thresholds.svsKleinunternehmerTurnoverGrossEur;
  const profitCap = rules.thresholds.svsKleinunternehmerProfitAnnualEur;
  const revenue = facts.expectedAnnualGrossRevenueEur;
  const profit = facts.expectedAnnualProfitEur;

  let eligible: boolean | null = null;
  if (revenue !== null && revenue > turnoverCap) {
    eligible = false;
  } else if (profit !== null && profit > profitCap) {
    eligible = false;
  } else if (revenue !== null && profit !== null) {
    eligible = revenue <= turnoverCap && profit <= profitCap;
  }

  const isNearProfitCap =
    profit !== null && profit >= profitCap * 0.85 && profit <= profitCap * 1.15;

  return {
    eligibleForKleinunternehmerExemption: eligible,
    isNearProfitCap,
    asvgMehrfachversicherungCheck: facts.isAlsoEmployedAsvg === true,
    mandatoryAccidentMonthlyEur: rules.thresholds.svsAccidentMonthlyEur,
    mandatoryAccidentQuarterlyEur: rules.thresholds.svsAccidentQuarterlyEur,
    profitCapAnnualEur: profitCap,
    turnoverCapGrossEur: turnoverCap,
  };
}

function resolveWorkCapability(
  facts: EinzelunternehmenFacts,
  steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>,
): { readonly canWork: WorkCapability; readonly canWorkReasonKey: WorkflowI18nKey } {
  const gisaStatus = steps.gewerbeanmeldung_gisa.status;

  switch (facts.tradeCategory) {
    case 'unknown':
      return {
        canWork: 'not_yet',
        canWorkReasonKey: 'capabilities.work.notYetClassificationMissing',
      };

    case 'neuer_selbststaendiger':
      return {
        canWork: 'allowed',
        canWorkReasonKey: 'capabilities.work.allowedNeuerSelbststaendiger',
      };

    case 'freier_beruf':
      return {
        canWork: 'allowed',
        canWorkReasonKey: 'capabilities.work.allowedFreierBeruf',
      };

    case 'freies_gewerbe':
      if (gisaStatus === 'async_waiting' || gisaStatus === 'completed') {
        return {
          canWork: 'allowed',
          canWorkReasonKey: 'capabilities.work.allowedFreeOrStandard340',
        };
      }
      return {
        canWork: 'not_yet',
        canWorkReasonKey: 'capabilities.work.notYetGisaPending',
      };

    case 'reglementiertes_gewerbe_standard':
      if (gisaStatus === 'completed') {
        return {
          canWork: 'allowed',
          canWorkReasonKey: 'capabilities.work.allowedFreeOrStandard340',
        };
      }
      if (gisaStatus === 'blocked_waiting') {
        return {
          canWork: 'blocked_section_95',
          canWorkReasonKey: 'capabilities.work.blockedMissingQualification',
        };
      }
      if (gisaStatus === 'async_waiting') {
        if (facts.qualificationProof === 'available' || facts.qualificationProof === 'not_applicable') {
          return {
            canWork: 'allowed',
            canWorkReasonKey: 'capabilities.work.allowedFreeOrStandard340',
          };
        }
        return {
          canWork: 'blocked_section_95',
          canWorkReasonKey: 'capabilities.work.blockedMissingQualification',
        };
      }
      return {
        canWork: 'not_yet',
        canWorkReasonKey:
          facts.qualificationProof === 'missing'
            ? 'capabilities.work.blockedMissingQualification'
            : 'capabilities.work.notYetGisaPending',
      };

    case 'zuverlaessigkeitsgewerbe_95':
      if (gisaStatus === 'completed') {
        return {
          canWork: 'allowed',
          canWorkReasonKey: 'capabilities.work.allowedSection95Approved',
        };
      }
      if (gisaStatus === 'blocked_waiting' || gisaStatus === 'async_waiting') {
        return {
          canWork: 'blocked_section_95',
          canWorkReasonKey: 'capabilities.work.blockedSection95',
        };
      }
      return {
        canWork: 'not_yet',
        canWorkReasonKey: 'capabilities.work.notYetGisaPending',
      };
  }
}

function resolveInvoiceCapability(
  canWork: WorkCapability,
  facts: EinzelunternehmenFacts,
  steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>,
): { readonly canIssueInvoices: InvoiceCapability; readonly canIssueInvoicesReasonKey: WorkflowI18nKey } {
  if (canWork !== 'allowed') {
    return {
      canIssueInvoices: 'not_yet',
      canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
    };
  }

  if (facts.vatRegime === 'regelbesteuerung') {
    if (steps.uid_and_ezustellung.status === 'completed') {
      return {
        canIssueInvoices: 'full',
        canIssueInvoicesReasonKey: 'capabilities.invoices.fullRegelbesteuerungWithUid',
      };
    }
    return {
      canIssueInvoices: 'limited_up_to_400',
      canIssueInvoicesReasonKey: 'capabilities.invoices.limitedUpTo400NoUid',
    };
  }

  if (facts.vatRegime === 'kleinunternehmer') {
    if (steps.finanzamt_verf24.status === 'completed') {
      return {
        canIssueInvoices: 'full',
        canIssueInvoicesReasonKey: 'capabilities.invoices.fullWithSteuernummer',
      };
    }
    return {
      canIssueInvoices: 'full',
      canIssueInvoicesReasonKey: 'capabilities.invoices.fullKleinunternehmer',
    };
  }

  return {
    canIssueInvoices: 'limited_up_to_400',
    canIssueInvoicesReasonKey: 'capabilities.invoices.limitedUpTo400NoUid',
  };
}

function computeActiveDeadlines(
  facts: EinzelunternehmenFacts,
  steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>,
  rules: EinzelunternehmenRules2026,
): StatutoryDeadline[] {
  if (!facts.businessStartDate) {
    return [];
  }

  const deadlines: StatutoryDeadline[] = [];

  const svsStatus = steps.svs_registration.status;
  if (svsStatus !== 'completed' && svsStatus !== 'skipped_by_branch') {
    const svsDue = addDaysToIsoDate(
      facts.businessStartDate,
      rules.deadlinesDays.svsRegistrationDays,
    );
    if (svsDue) {
      deadlines.push({
        id: 'svs_1m',
        dueDate: svsDue,
        labelKey: 'deadlines.svs1m',
      });
    }
  }

  const verf24Status = steps.finanzamt_verf24.status;
  if (verf24Status !== 'completed' && verf24Status !== 'skipped_by_branch') {
    const verf24Due = addDaysToIsoDate(
      facts.businessStartDate,
      rules.deadlinesDays.finanzamtVerf24Days,
    );
    if (verf24Due) {
      deadlines.push({
        id: 'finanzamt_verf24_1m',
        dueDate: verf24Due,
        labelKey: 'deadlines.finanzamtVerf241m',
      });
    }
  }

  return deadlines;
}

function collectWarningKeys(
  facts: EinzelunternehmenFacts,
  steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>,
  activeDeadlines: readonly StatutoryDeadline[],
  rules: EinzelunternehmenRules2026,
): WorkflowI18nKey[] {
  const warnings: WorkflowI18nKey[] = [];
  const { thresholds } = rules;

  if (
    facts.idAustriaStatus !== 'full' &&
    steps.id_austria_setup.status !== 'completed' &&
    steps.id_austria_setup.status !== 'skipped_by_branch'
  ) {
    warnings.push('warnings.idAustriaRebrandedJune2025');
    if (facts.citizenshipGroup === 'non_at') {
      warnings.push('warnings.idAustriaNonAtLpdFinanzamt');
    }
  }

  if (
    facts.isFirstTimeFounder !== false &&
    steps.neufog_neufoe2.status !== 'completed' &&
    steps.neufog_neufoe2.status !== 'skipped_by_branch' &&
    steps.neufog_neufoe2.status !== 'optional_inactive'
  ) {
    warnings.push('warnings.neufoe2TimingBeforeFiling');
  }

  if (
    facts.tradeCategory === 'zuverlaessigkeitsgewerbe_95' &&
    steps.gewerbeanmeldung_gisa.status !== 'completed'
  ) {
    warnings.push('warnings.section95WaitBeforeWork');
  }

  const revenue = facts.expectedAnnualGrossRevenueEur;
  if (revenue !== null) {
    if (
      revenue > thresholds.ustKleinunternehmerGrossEur &&
      revenue <= thresholds.ustToleranceUpperGrossEur
    ) {
      warnings.push('warnings.ustToleranceBand');
    } else if (
      revenue > thresholds.ustToleranceUpperGrossEur &&
      facts.vatRegime !== 'regelbesteuerung'
    ) {
      warnings.push('warnings.ustToleranceExceeded');
    }
  }

  const svsEval = evaluateSvsExemption(facts, rules);
  if (
    svsEval.eligibleForKleinunternehmerExemption === true ||
    (revenue === null &&
      facts.expectedAnnualProfitEur !== null &&
      facts.expectedAnnualProfitEur <= thresholds.svsKleinunternehmerProfitAnnualEur)
  ) {
    warnings.push('warnings.svsKleinunternehmerExemption');
  }

  if (svsEval.asvgMehrfachversicherungCheck) {
    warnings.push('warnings.svsAsvgMehrfachversicherung');
  }

  if (facts.vatRegime === 'regelbesteuerung') {
    warnings.push('warnings.b2bRecipientUidThreshold');
  }

  if (facts.hasEuCrossBorderServices === true) {
    warnings.push('warnings.euAcquisitionThreshold');
  }

  if (
    facts.wantsFantasyName === true ||
    (revenue !== null && revenue > thresholds.firmenbuchConsecutive2YrEur)
  ) {
    warnings.push('warnings.firmenbuchMandatoryThresholds');
  }

  if (facts.plansEmployees === true) {
    warnings.push('warnings.eldaBeforeFirstWorkday');
  }

  if (activeDeadlines.length > 0) {
    warnings.push('warnings.icsExportReminder');
  }

  return warnings;
}

export function calculateLegalStatus(
  facts: EinzelunternehmenFacts,
  steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>,
  rules: EinzelunternehmenRules2026 = AT_EINZELUNTERNEHMEN_2026_RULES,
): DerivedLegalStatus {
  const { canWork, canWorkReasonKey } = resolveWorkCapability(facts, steps);
  const { canIssueInvoices, canIssueInvoicesReasonKey } = resolveInvoiceCapability(
    canWork,
    facts,
    steps,
  );
  const activeDeadlines = computeActiveDeadlines(facts, steps, rules);
  const warningKeys = collectWarningKeys(facts, steps, activeDeadlines, rules);

  return {
    canWork,
    canIssueInvoices,
    canWorkReasonKey,
    canIssueInvoicesReasonKey,
    activeDeadlines,
    warningKeys,
  };
}
