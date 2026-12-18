import type {
  AuditFinding,
  CompanyAuditSummary,
  CompanyIdentifiers,
} from '@/contracts/company';
import type { WorkflowStepRuntimeState } from '@/contracts/workflow';
import { getEinzelunternehmenRules } from './rules';
import type { EinzelunternehmenFacts, WorkflowStepId } from './types';

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Computes a deterministic Austrian 2026 financial and statutory compliance audit summary
 * from a company's facts, workflow step states, and registered authority identifiers.
 */
export function computeCompanyAuditSummary(
  facts: EinzelunternehmenFacts,
  steps: Readonly<Record<WorkflowStepId, WorkflowStepRuntimeState>>,
  identifiers: CompanyIdentifiers = {},
  nowIso = new Date().toISOString(),
): CompanyAuditSummary {
  const rules = getEinzelunternehmenRules(facts.rulesYear);
  const vatLimit = rules.thresholds.ustKleinunternehmerGrossEur;
  const vatTolerance = rules.thresholds.ustToleranceUpperGrossEur;
  const svsProfitCap = rules.thresholds.svsKleinunternehmerProfitAnnualEur;
  const revenue = facts.expectedAnnualGrossRevenueEur;
  const profit = facts.expectedAnnualProfitEur;

  const findings: AuditFinding[] = [];
  let score = 100;

  // 1. Activity & qualification check
  if (facts.tradeCategory === 'unknown') {
    findings.push({
      id: 'finding-trade-missing',
      code: 'trade_missing',
      severity: 'critical',
      category: 'trade',
      title: 'Tätigkeit noch nicht eingestuft',
      detail: 'GewO-Einstufung oder Selbstständigkeit klären.',
      citation: '§ 339 / § 340 GewO',
    });
    score -= 22;
  } else if (
    (facts.tradeCategory === 'reglementiertes_gewerbe_standard' ||
      facts.tradeCategory === 'zuverlaessigkeitsgewerbe_95') &&
    facts.qualificationProof !== 'available'
  ) {
    findings.push({
      id: 'finding-trade-proof',
      code: 'trade_proof_needed',
      severity: facts.tradeCategory === 'zuverlaessigkeitsgewerbe_95' ? 'critical' : 'attention',
      category: 'trade',
      title: 'Befähigungsnachweis erforderlich',
      detail: 'Qualifikationsnachweis vorlegen.',
      citation: '§ 16 / § 95 GewO',
    });
    score -= 16;
  } else {
    findings.push({
      id: 'finding-trade-ok',
      code: 'trade_verified',
      severity: 'ok',
      category: 'trade',
      title: 'Tätigkeitsstatus & Gewerbe geklärt',
      detail: 'Tätigkeitskategorie ist dokumentiert.',
      citation: '§ 340 GewO',
    });
  }

  // 2. ID Austria access
  if (facts.idAustriaStatus === 'full') {
    findings.push({
      id: 'finding-id-ok',
      code: 'id_austria_ok',
      severity: 'ok',
      category: 'bookkeeping',
      title: 'ID Austria Vollfunktion aktiv',
      detail: 'Direkte digitale Signaturen über USP & FinanzOnline freigeschaltet.',
      citation: 'USP / E-GovG',
    });
  } else {
    findings.push({
      id: 'finding-id-pending',
      code: 'id_austria_pending',
      severity: 'attention',
      category: 'bookkeeping',
      title: 'ID Austria Vollfunktion noch offen',
      detail: 'Vollfunktion aktivieren oder Behördentermin wahrnehmen.',
      citation: 'USP / E-GovG',
    });
    score -= 8;
  }

  // 3. VAT & Kleinunternehmer threshold check
  if (facts.vatRegime === 'kleinunternehmer') {
    if (revenue !== null && revenue > vatTolerance) {
      findings.push({
        id: 'finding-vat-exceeded',
        code: 'vat_ku_exceeded',
        severity: 'critical',
        category: 'tax',
        title: 'Kleinunternehmergrenze überschritten',
        detail: 'Umsatz über Toleranzgrenze; Regelbesteuerung & UID erforderlich.',
        citation: '§ 6 Abs. 1 Z 27 UStG',
      });
      score -= 22;
    } else if (revenue !== null && revenue > vatLimit) {
      findings.push({
        id: 'finding-vat-tolerance',
        code: 'vat_ku_tolerance',
        severity: 'attention',
        category: 'tax',
        title: 'Im 10 %-Toleranzbereich',
        detail: 'Umsatz zwischen € 55.000 und € 60.500 brutto.',
        citation: '§ 6 Abs. 1 Z 27 UStG',
      });
      score -= 6;
    } else {
      findings.push({
        id: 'finding-vat-ku-ok',
        code: 'vat_ku_ok',
        severity: 'ok',
        category: 'tax',
        title: 'Kleinunternehmerregelung im Rahmen',
        detail: 'Umsatz innerhalb der Grenze € 55.000 brutto.',
        citation: '§ 6 Abs. 1 Z 27 UStG',
      });
    }
  } else if (facts.vatRegime === 'regelbesteuerung') {
    const hasUid = Boolean(identifiers.uidNumber?.trim());
    findings.push({
      id: hasUid ? 'finding-vat-regel-ok' : 'finding-vat-regel-uid',
      code: hasUid ? 'vat_regel_ok' : 'vat_regel_needs_uid',
      severity: hasUid ? 'ok' : 'attention',
      category: 'tax',
      title: hasUid ? 'Regelbesteuerung mit UID erfasst' : 'UID-Nummer für Regelbesteuerung offen',
      detail: hasUid
        ? 'USt-Abzug und Meldung hinterlegt.'
        : 'Für Rechnungen über € 400 brutto ist eine UID nötig.',
      citation: '§ 11 / Art. 28 UStG',
    });
    if (!hasUid) {
      score -= 8;
    }
  } else {
    findings.push({
      id: 'finding-vat-unknown',
      code: 'vat_unknown',
      severity: 'attention',
      category: 'tax',
      title: 'Umsatzsteuer-Regime noch offen',
      detail: 'Kleinunternehmerregelung oder Regelbesteuerung klären.',
      citation: '§ 6 Abs. 1 Z 27 UStG',
    });
    score -= 10;
  }

  // 4. SVS social insurance check
  const svsStatus = steps.svs_registration?.status;
  if (
    facts.vatRegime === 'kleinunternehmer' &&
    (revenue === null || revenue <= rules.thresholds.svsKleinunternehmerTurnoverGrossEur) &&
    profit !== null &&
    profit <= svsProfitCap
  ) {
    findings.push({
      id: 'finding-svs-exemption',
      code: 'svs_exemption',
      severity: 'ok',
      category: 'svs',
      title: 'SVS Kleinunternehmer-Ausnahme möglich',
      detail: 'Nur Unfallversicherung ab € 12,95 pro Monat.',
      citation: '§ 4 Abs. 1 Z 7 GSVG',
    });
  } else if (svsStatus === 'completed' || svsStatus === 'async_waiting' || Boolean(identifiers.svsAccountNumber)) {
    findings.push({
      id: 'finding-svs-filed',
      code: 'svs_filed',
      severity: 'ok',
      category: 'svs',
      title: 'SVS Meldung erfasst',
      detail: 'SVS-Verfahren bereits angestoßen oder abgeschlossen.',
      citation: '§ 2 / § 194 GSVG',
    });
  } else {
    findings.push({
      id: 'finding-svs-open',
      code: 'svs_filing_open',
      severity: 'attention',
      category: 'svs',
      title: 'SVS Versicherungserklärung binnen 1 Monat',
      detail: 'Fristwahrende Meldung bei der SVS einreichen.',
      citation: '§ 2 / § 194 GSVG',
    });
    score -= 8;
  }

  // 5. Optional UID / EU U 15 & NeuFö 2
  if (facts.isFirstTimeFounder === true) {
    findings.push({
      id: 'finding-neufog-active',
      code: 'neufog_active',
      severity: 'ok',
      category: 'bookkeeping',
      title: 'NeuFö 2 Abgabenbefreiung anwendbar',
      detail: 'Erstgründung spart Gründungsgebühren.',
      citation: '§ 1 NeuFöG',
    });
  }

  if (facts.hasEuCrossBorderServices === true && !identifiers.uidNumber?.trim()) {
    findings.push({
      id: 'finding-eu-u15',
      code: 'eu_uid_u15',
      severity: 'attention',
      category: 'tax',
      title: 'UID über Formular U 15 nötig',
      detail: 'B2B-EU-Leistungen erfordern eine UID trotz Kleinunternehmerregelung.',
      citation: 'Art. 28 UStG / U 15',
    });
    score -= 6;
  }

  if (identifiers.uidNumber?.trim()) {
    const validAtu = /^ATU\d{8}$/i.test(identifiers.uidNumber.trim());
    findings.push({
      id: validAtu ? 'finding-uid-valid' : 'finding-uid-invalid',
      code: validAtu ? 'uid_valid' : 'uid_invalid',
      severity: validAtu ? 'ok' : 'attention',
      category: 'tax',
      title: validAtu ? 'Österreichische UID hinterlegt' : 'UID-Format prüfen',
      detail: validAtu
        ? `UID ${identifiers.uidNumber.trim().toUpperCase()} erfasst.`
        : 'Format ATU + 8 Ziffern überprüfen.',
      citation: 'Art. 28 UStG',
    });
    if (!validAtu) {
      score -= 6;
    }
  }

  const openObligationsCount = Object.values(steps).filter(
    (s) =>
      s.status === 'action_required' ||
      s.status === 'active' ||
      s.status === 'async_waiting' ||
      s.status === 'blocked_waiting',
  ).length;

  const vatThresholdRatio =
    revenue !== null && vatLimit > 0 ? Math.max(0, revenue / vatLimit) : 0;

  return {
    readinessScore: clampScore(score),
    openObligationsCount,
    estimatedAnnualRevenueEur: revenue,
    estimatedAnnualProfitEur: profit,
    vatThresholdLimitEur: vatLimit,
    vatThresholdRatio,
    findings,
    lastAuditedAt: nowIso,
  };
}
