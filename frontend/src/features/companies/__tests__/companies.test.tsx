import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { useCompanyStore, useUiStore, useWorkflowStore } from '@/stores';
import { useBonkoStore } from '@/stores/bonkoStore';
import {
  CompanyDocumentsPanel,
  CompanySwitcher,
  FinancialAuditCard,
  ImportCompanySheet,
} from '../index';

const originalSyncPatch = useBonkoStore.getState().syncCompanyPatch;
const originalUploadPending = useBonkoStore.getState().uploadPendingDocument;

describe('companies feature UI', () => {
  beforeEach(async () => {
    useWorkflowStore.getState().resetWorkflow({ clearStorage: true });
    useCompanyStore.getState().resetCompaniesForTest();
    useBonkoStore.setState({
      authStatus: 'unknown',
      syncCompanyPatch: originalSyncPatch,
      uploadPendingDocument: originalUploadPending,
    });
    useUiStore.setState({ locale: 'de-AT' });
    await i18n.changeLanguage('de-AT');
    useCompanyStore.getState().hydrate();
  });

  afterEach(() => {
    useBonkoStore.setState({
      authStatus: 'unknown',
      syncCompanyPatch: originalSyncPatch,
      uploadPendingDocument: originalUploadPending,
    });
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

  it('syncs imported company facts and uploaded vault documents to bonko-server when authenticated', async () => {
    const syncCompanyPatch = vi.fn(async () => {});
    const uploadPendingDocument = vi.fn(async (file: File) => ({
      id: `doc_${file.name}`,
      name: file.name,
      format: 'text' as const,
      bytes: file.size,
    }));
    useBonkoStore.setState({
      authStatus: 'authenticated',
      syncCompanyPatch,
      uploadPendingDocument,
    });

    const onOpenChange = vi.fn();
    render(
      <div>
        <ImportCompanySheet open onOpenChange={onOpenChange} />
        <CompanyDocumentsPanel />
      </div>,
    );

    fireEvent.click(screen.getByTestId('import-sample-btn'));
    const importFile = new File(['hello company'], 'gewerbe.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId('import-company-file'), {
      target: { files: [importFile] },
    });
    await waitFor(() => {
      expect(screen.getByTestId('import-company-sheet')).toHaveTextContent('gewerbe.txt');
    });

    fireEvent.click(screen.getByTestId('import-submit-btn'));
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    expect(syncCompanyPatch).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Atelier Donau e.U.',
        stage: 'active',
        legal_form: 'Einzelunternehmen',
        gisa_number: '34981204',
        tax_number: '09-123/4567',
      }),
    );
    expect(uploadPendingDocument).toHaveBeenCalledWith(importFile);

    const vaultFile = new File(['vault receipt'], 'beleg.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId('upload-document-input'), {
      target: { files: [vaultFile] },
    });
    await waitFor(() => {
      expect(uploadPendingDocument).toHaveBeenCalledWith(vaultFile);
    });
  });
});
