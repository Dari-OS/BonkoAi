import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UploadedDocument } from '@/adapters/bonko';
import { DocumentUploadCard } from '../DocumentUploadCard';

afterEach(() => {
  cleanup();
});

describe('DocumentUploadCard', () => {
  it('renders requested document badges, uploads a file, shows chips, and removes uploaded files', async () => {
    const uploaded: UploadedDocument = {
      id: 'doc_abc',
      name: 'gewerbeschein.pdf',
      format: 'pdf',
      bytes: 12480,
    };
    const onUploadFile = vi.fn(async () => uploaded);
    const onRemoveUpload = vi.fn(async () => {});

    const { rerender } = render(
      <DocumentUploadCard
        requestedDocuments={['Gewerbeschein (PDF oder Foto)', 'Meldezettel']}
        uploads={[]}
        onUploadFile={onUploadFile}
        onRemoveUpload={onRemoveUpload}
      />,
    );

    expect(screen.getByTestId('requested-documents-list')).toHaveTextContent(
      'Gewerbeschein (PDF oder Foto)',
    );
    expect(screen.getByTestId('requested-documents-list')).toHaveTextContent('Meldezettel');

    const input = screen.getByTestId('document-upload-input') as HTMLInputElement;
    const file = new File(['%PDF-1.4 demo'], 'gewerbeschein.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(onUploadFile).toHaveBeenCalledWith(file);
    });

    rerender(
      <DocumentUploadCard
        requestedDocuments={['Gewerbeschein (PDF oder Foto)']}
        uploads={[uploaded]}
        onUploadFile={onUploadFile}
        onRemoveUpload={onRemoveUpload}
      />,
    );

    expect(screen.getByTestId('uploaded-doc-doc_abc')).toHaveTextContent('gewerbeschein.pdf');
    expect(screen.getByTestId('uploaded-doc-doc_abc')).toHaveTextContent('12.2 KB');

    fireEvent.click(screen.getByTestId('remove-doc-doc_abc'));
    await waitFor(() => {
      expect(onRemoveUpload).toHaveBeenCalledWith('doc_abc');
    });
  });

  it('displays upload refusal errors clearly', () => {
    render(
      <DocumentUploadCard
        uploads={[]}
        error="this PDF has no readable text layer"
      />,
    );

    expect(screen.getByTestId('document-upload-error')).toHaveTextContent(
      'this PDF has no readable text layer',
    );
  });
});
