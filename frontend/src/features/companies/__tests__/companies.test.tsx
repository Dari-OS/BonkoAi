import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { useCompanyStore, useUiStore, useWorkflowStore } from '@/stores';
import {
  CompanyDocumentsPanel,
  CompanySwitcher,
  FinancialAuditCard,
  ImportCompanySheet,
} from '../index';

describe('companies feature UI', () => {
  beforeEach(async () => {
    useWorkflowStore.getState().resetWorkflow({ clearStorage: true });
    useCompanyStore.getState().resetCompaniesForTest();
    useUiStore.setState({ locale: 'de-AT' });
    await i18n.changeLanguage('de-AT');
    useCompanyStore.getState().hydrate();
  });

  it('imports an existing company from sample data and renders audit + documents views', async () => {
    const onOpenChange = vi.fn();

    render(
      <div>
        <CompanySwitcher onOpenImport={() => {}} />
        <ImportCompanySheet open onOpenChange={onOpenChange} />
        <FinancialAuditCard />
        <CompanyDocumentsPanel />
      </div>,
    );

    expect(screen.getByTestId('company-switcher')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('import-sample-btn'));
    fireEvent.click(screen.getByTestId('import-submit-btn'));

    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    const state = useCompanyStore.getState();
    expect(state.companies).toHaveLength(2);
    expect(state.companies[0].name).toBe('Atelier Donau e.U.');
    expect(screen.getByTestId('company-switcher')).toHaveTextContent('Atelier Donau e.U.');
    expect(screen.getByTestId('financial-audit-card')).toHaveTextContent('92/100');
    expect(screen.getByTestId('financial-audit-card')).toHaveTextContent('€ 42.000');
    expect(screen.getByTestId('company-documents-panel')).toHaveTextContent('34981204');
  });
});
