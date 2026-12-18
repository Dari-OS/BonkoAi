import rawRules2026 from '@/config/rules/at-einzelunternehmen-2026.json';
import type {
  EinzelunternehmenFacts,
  EinzelunternehmenRules2026,
} from './types';

function loadRules2026(): EinzelunternehmenRules2026 {
  if (
    rawRules2026.jurisdiction !== 'AT' ||
    rawRules2026.legalForm !== 'Einzelunternehmen'
  ) {
    throw new Error(
      `Invalid rules config: expected AT/Einzelunternehmen, got ${rawRules2026.jurisdiction}/${rawRules2026.legalForm}`,
    );
  }

  return {
    ...rawRules2026,
    jurisdiction: 'AT',
    legalForm: 'Einzelunternehmen',
  };
}

export const AT_EINZELUNTERNEHMEN_2026_RULES: EinzelunternehmenRules2026 = loadRules2026();

export function getEinzelunternehmenRules(
  rulesYear: number = AT_EINZELUNTERNEHMEN_2026_RULES.effectiveYear,
): EinzelunternehmenRules2026 {
  if (rulesYear === AT_EINZELUNTERNEHMEN_2026_RULES.effectiveYear) {
    return AT_EINZELUNTERNEHMEN_2026_RULES;
  }
  // Fall back to the verified 2026 ruleset when an unknown/legacy year is requested.
  return AT_EINZELUNTERNEHMEN_2026_RULES;
}

export const DEFAULT_EINZELUNTERNEHMEN_FACTS: EinzelunternehmenFacts = {
  rulesYear: AT_EINZELUNTERNEHMEN_2026_RULES.effectiveYear,
  businessStartDate: null,
  citizenshipGroup: 'unknown',
  idAustriaStatus: 'unknown',
  isFirstTimeFounder: null,
  useUspEgruendungBundle: null,
  activityDescription: null,
  tradeCategory: 'unknown',
  qualificationProof: 'unknown',
  expectedAnnualGrossRevenueEur: null,
  expectedAnnualProfitEur: null,
  isAlsoEmployedAsvg: null,
  vatRegime: 'unknown',
  hasEuCrossBorderServices: null,
  finanzamtRequestedClarification: null,
  plansEmployees: null,
  wantsFantasyName: null,
};
