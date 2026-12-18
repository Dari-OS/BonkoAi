import { beforeEach, describe, expect, it } from 'vitest';
import { workflowFactsToCompanyPatch } from '@/adapters/bonko';
import { useWorkflowStore } from '../workflowStore';
import { COMPANIES_STORAGE_KEY, useCompanyStore } from '../companyStore';

describe('useCompanyStore', () => {
  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow({ clearStorage: true });
    useCompanyStore.getState().resetCompaniesForTest();
  });

  it('hydrates an initial company and persists newly imported companies across reloads', async () => {
    useCompanyStore.getState().hydrate();
    const firstState = useCompanyStore.getState();
    expect(firstState.companies).toHaveLength(1);
    expect(firstState.activeCompanyId).toBe(firstState.companies[0].companyId);

    const imported = await useCompanyStore.getState().importCompany({
      name: 'Atelier Donau e.U.',
      gisaNumber: '34981204',
      taxNumber: '09-123/4567',
      tradeCategory: 'freies_gewerbe',
      vatRegime: 'kleinunternehmer',
      expectedAnnualGrossRevenueEur: 42000,
    });

    expect(imported.company.origin).toBe('imported');
    expect(imported.importedCompletedStepIds).toContain('gewerbeanmeldung_gisa');
    expect(imported.importedCompletedStepIds).toContain('finanzamt_verf24');
    expect(useWorkflowStore.getState().facts.expectedAnnualGrossRevenueEur).toBe(42000);

    const patch = workflowFactsToCompanyPatch(imported.company.facts);
    expect(patch.small_business).toBe(true);
    expect(patch.trade_kind).toBe('Freies Gewerbe');

    // Simulate page reload reading back from localStorage
    expect(globalThis.localStorage.getItem(COMPANIES_STORAGE_KEY)).toBeTruthy();
    useCompanyStore.setState({ companies: [], activeCompanyId: null, hydrated: false });
    useCompanyStore.getState().hydrate();

    const reloaded = useCompanyStore.getState();
    expect(reloaded.companies).toHaveLength(2);
    expect(reloaded.activeCompanyId).toBe(imported.company.companyId);
  });

  it('switches between persisted companies, adds documents, and deletes companies safely', async () => {
    useCompanyStore.getState().hydrate();
    const initialId = useCompanyStore.getState().companies[0].companyId;

    const imported = await useCompanyStore.getState().importCompany({
      name: 'Studio Alsergrund',
      uidNumber: 'ATU12345678',
      vatRegime: 'regelbesteuerung',
      expectedAnnualGrossRevenueEur: 74000,
    });

    const addedDoc = useCompanyStore.getState().addDocument({
      title: 'Mietvertrag Atelier',
      category: 'bookkeeping',
      summary: 'Geschäftsadresse Vertrag',
    });
    expect(addedDoc?.title).toBe('Mietvertrag Atelier');

    // Switch back to initial company and verify workflow facts swap cleanly
    useCompanyStore.getState().selectCompany(initialId);
    expect(useCompanyStore.getState().activeCompanyId).toBe(initialId);
    expect(useWorkflowStore.getState().facts.expectedAnnualGrossRevenueEur).toBeNull();

    // Delete imported company and verify active remains valid
    useCompanyStore.getState().deleteCompany(imported.company.companyId);
    expect(useCompanyStore.getState().companies).toHaveLength(1);
    expect(useCompanyStore.getState().activeCompanyId).toBe(initialId);
  });
});
