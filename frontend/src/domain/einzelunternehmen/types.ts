export type WorkflowPhaseId = 0 | 1 | 2 | 3 | 4;

export const WORKFLOW_PHASE_IDS: readonly WorkflowPhaseId[] = [0, 1, 2, 3, 4] as const;

export type TradeCategory =
  | 'unknown'
  | 'freies_gewerbe'
  | 'reglementiertes_gewerbe_standard'
  | 'zuverlaessigkeitsgewerbe_95'
  | 'neuer_selbststaendiger'
  | 'freier_beruf';

export type CitizenshipGroup = 'unknown' | 'at' | 'non_at';
export type IdAustriaStatus = 'unknown' | 'full' | 'basic' | 'none';
export type VatRegime = 'unknown' | 'kleinunternehmer' | 'regelbesteuerung';
export type QualificationProofStatus = 'unknown' | 'available' | 'missing' | 'not_applicable';

export interface EinzelunternehmenFacts {
  readonly rulesYear: number;
  readonly businessStartDate: string | null;
  readonly citizenshipGroup: CitizenshipGroup;
  readonly idAustriaStatus: IdAustriaStatus;
  readonly isFirstTimeFounder: boolean | null;
  readonly useUspEgruendungBundle: boolean | null;
  readonly activityDescription: string | null;
  readonly tradeCategory: TradeCategory;
  readonly qualificationProof: QualificationProofStatus;
  readonly expectedAnnualGrossRevenueEur: number | null;
  readonly expectedAnnualProfitEur: number | null;
  readonly isAlsoEmployedAsvg: boolean | null;
  readonly vatRegime: VatRegime;
  readonly hasEuCrossBorderServices: boolean | null;
  readonly finanzamtRequestedClarification: boolean | null;
  readonly plansEmployees: boolean | null;
  readonly wantsFantasyName: boolean | null;
}

export type WorkflowStepId =
  // Phase 0: Dependencies & Preparation
  | 'id_austria_setup'
  | 'neufog_neufoe2'
  // Phase 1: Activity Classification & Gewerbeanmeldung
  | 'activity_classification'
  | 'qualification_proof'
  | 'gewerbeanmeldung_gisa'
  // Phase 2: Social Insurance (SVS - 1 month deadline)
  | 'svs_registration'
  // Phase 3: Tax Office (Finanzamt - 1 month deadline)
  | 'finanzonline_databox_setup'
  | 'finanzamt_verf24'
  | 'uid_and_ezustellung'
  | 'finanzamt_clarification'
  // Phase 4: Optional Modules
  | 'oegk_elda_employees'
  | 'firmenbuch_eu';

export const WORKFLOW_STEP_IDS: readonly WorkflowStepId[] = [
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

export type WorkflowStepStatus =
  | 'action_required'
  | 'active'
  | 'completed'
  | 'async_waiting'
  | 'blocked_waiting'
  | 'skipped_by_branch'
  | 'optional_inactive';

export type AustrianAuthority =
  | 'ID_AUSTRIA_LPD_BH'
  | 'WKO'
  | 'GISA_BH'
  | 'SVS'
  | 'FINANZAMT'
  | 'USP'
  | 'OEGK_ELDA'
  | 'FIRMENBUCH';

export interface StepWaitMetadata {
  readonly startedAt: string;
  readonly expectedMinDays: number;
  readonly expectedMaxDays: number;
  readonly blocking: boolean;
  readonly authority: AustrianAuthority;
  readonly documentExpectedKey: string;
  readonly blocksScopeKey?: string;
  readonly referenceNumber?: string;
}

export type WorkCapability = 'not_yet' | 'blocked_section_95' | 'allowed';
export type InvoiceCapability = 'not_yet' | 'limited_up_to_400' | 'full';

export interface StatutoryDeadline {
  readonly id: 'svs_1m' | 'finanzamt_verf24_1m';
  readonly dueDate: string;
  readonly labelKey: string;
}

export interface DerivedLegalStatus {
  readonly canWork: WorkCapability;
  readonly canIssueInvoices: InvoiceCapability;
  readonly canWorkReasonKey: string;
  readonly canIssueInvoicesReasonKey: string;
  readonly activeDeadlines: readonly StatutoryDeadline[];
  readonly warningKeys: readonly string[];
}

export interface EinzelunternehmenRules2026 {
  readonly jurisdiction: 'AT';
  readonly legalForm: 'Einzelunternehmen';
  readonly effectiveYear: number;
  readonly lastVerifiedDate: string;
  readonly thresholds: {
    readonly ustKleinunternehmerGrossEur: number;
    readonly ustToleranceUpperGrossEur: number;
    readonly ustTolerancePercent: number;
    readonly svsKleinunternehmerTurnoverGrossEur: number;
    readonly svsGeringfuegigkeitMonthlyEur: number;
    readonly svsKleinunternehmerProfitAnnualEur: number;
    readonly svsAccidentMonthlyEur: number;
    readonly svsAccidentQuarterlyEur: number;
    readonly kleinbetragsrechnungGrossEur: number;
    readonly b2bRecipientUidThresholdGrossEur: number;
    readonly euAcquisitionThresholdEur: number;
    readonly firmenbuchConsecutive2YrEur: number;
    readonly firmenbuchSingleYrEur: number;
  };
  readonly deadlinesDays: {
    readonly svsRegistrationDays: number;
    readonly finanzamtVerf24Days: number;
    readonly gewoAuthorityMaxDays: number;
    readonly eldaEmergencyVollmeldungDays: number;
    readonly idAustriaActivationValidityDays: number;
  };
  readonly appsAndPortals: {
    readonly eidApp: string;
    readonly uspUrl: string;
    readonly finanzOnlineUrl: string;
    readonly svsUrl: string;
    readonly wkoGruenderserviceUrl: string;
    readonly eldaUrl: string;
  };
}
