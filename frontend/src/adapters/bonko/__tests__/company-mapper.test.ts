import { describe, expect, it } from 'vitest';
import {
  companyProfileToWorkflowFacts,
  detectDocumentRequestFromQuestion,
  graphSectionsFromSpec,
  projectGraphPathToPhases,
  projectStepToPhase,
  workflowFactsToCompanyPatch,
  type CompanyProfile,
} from '../index';

const EMPTY_COMPANY: CompanyProfile = {
  name: null,
  owner: null,
  legal_form: null,
  stage: null,
  activity: null,
  trade: null,
  trade_kind: null,
  industry: null,
  founded_on: null,
  address: null,
  state: null,
  insurance: null,
  tax_number: null,
  vat_id: null,
  small_business: null,
  register_number: null,
  gisa_number: null,
  employees: null,
  notes: null,
};

describe('company-mapper', () => {
  it('maps CompanyProfile to EinzelunternehmenFacts and back', () => {
    const facts = companyProfileToWorkflowFacts({
      ...EMPTY_COMPANY,
      name: 'Alpha Webdesign e.U.',
      legal_form: 'e.U.',
      activity: 'Webdesign',
      trade_kind: 'Freies Gewerbe',
      founded_on: '2026-04-01',
      small_business: true,
      employees: 0,
    });

    expect(facts).toEqual({
      activityDescription: 'Webdesign',
      tradeCategory: 'freies_gewerbe',
      businessStartDate: '2026-04-01',
      vatRegime: 'kleinunternehmer',
      plansEmployees: false,
      wantsFantasyName: true,
    });

    const patch = workflowFactsToCompanyPatch({
      activityDescription: 'IT-Beratung',
      tradeCategory: 'reglementiertes_gewerbe_standard',
      vatRegime: 'regelbesteuerung',
      plansEmployees: false,
      businessStartDate: '2026-05-01',
    });

    expect(patch).toEqual({
      activity: 'IT-Beratung',
      trade_kind: 'Reglementiertes Gewerbe',
      small_business: false,
      employees: 0,
      founded_on: '2026-05-01',
    });
  });

  it('projects graph step IDs into 5 phases without exposing raw step IDs', () => {
    expect(projectStepToPhase('s0_id_austria')).toBe(0);
    expect(projectStepToPhase('s1_anmeldung')).toBe(1);
    expect(projectStepToPhase('s2_svs')).toBe(2);
    expect(projectStepToPhase('s3_regelbesteuerung')).toBe(3);
    expect(projectStepToPhase('s4_fertig')).toBe(4);

    const projected = projectGraphPathToPhases(
      ['s0_start', 's0_id_austria', 's1_start', 's1_anmeldung'],
      's1_anmeldung',
      'Gewerbe anmelden',
      false,
    );

    expect(projected.activePhase).toBe(1);
    expect(projected.nodes.map((n) => n.id)).toEqual([
      'phase-0',
      'phase-1',
      'phase-2',
      'phase-3',
      'phase-4',
    ]);
    expect(projected.nodes[0]?.status).toBe('answered');
    expect(projected.nodes[1]?.status).toBe('current');
    expect(projected.nodes[1]?.value).toBe('Gewerbe anmelden');
    expect(projected.nodes[2]?.status).toBe('pending');
  });

  it('detects explicit or keyword-based document upload requests', () => {
    expect(
      detectDocumentRequestFromQuestion('Anything', ['  Gewerbeschein ', 'Meldezettel']),
    ).toEqual(['Gewerbeschein', 'Meldezettel']);

    expect(
      detectDocumentRequestFromQuestion(
        'Bitte lade deinen Gewerbeschein und den Kontoauszug als CSV hoch.',
      ),
    ).toEqual(['Gewerbeschein / GISA-Auszug', 'Kontoauszug (CSV/PDF)']);

    expect(detectDocumentRequestFromQuestion('Wie hoch ist dein erwarteter Umsatz?')).toEqual([]);
  });

  it('takes the phases from the graph spec, including sections past s4', () => {
    const sections = graphSectionsFromSpec({
      steps: {
        s0_start: { title: 'Ausgangslage erfassen: Grund und Eckdaten' },
        s0_weiter: { title: 'Weiter' },
        s1_start: { title: 'Mitarbeiter erfassen' },
        s5_start: { title: 'Zeitplan: Fristen' },
        s5_fertig: { title: 'Fertig' },
      },
    });
    expect(sections.map((s) => [s.index, s.title])).toEqual([
      [0, 'Ausgangslage erfassen'],
      [1, 'Mitarbeiter erfassen'],
      [5, 'Zeitplan'],
    ]);

    const projected = projectGraphPathToPhases(
      ['s0_start', 's1_start', 's5_start'],
      's5_start',
      'Zeitplan: Fristen',
      false,
      sections,
    );
    expect(projected.activePhase).toBe(5);
    expect(projected.nodes.map((n) => n.status)).toEqual(['answered', 'answered', 'current']);
    expect(graphSectionsFromSpec(null)).toHaveLength(5);
  });
});
