import * as React from 'react';
import { CalendarPlus, FileText, Paperclip, Trash } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, cn } from '@/components/ui';
import type { CompanyDocumentStatus } from '@/contracts';
import { DocumentUploadCard } from '@/features/workflow/DocumentUploadCard';
import { useCompanyStore } from '@/stores';
import { useBonkoStore } from '@/stores/bonkoStore';
import { useFoundingStore } from '@/stores/foundingStore';

function getDocumentStatusVariant(status: CompanyDocumentStatus) {
  switch (status) {
    case 'verified':
      return 'allowed' as const;
    case 'draft':
      return 'accent' as const;
    case 'pending':
      return 'async' as const;
  }
}

export interface CompanyDocumentsPanelProps {
  readonly onExportIcs?: () => void;
  readonly className?: string;
}

/**
 * Unified Company Documents Vault showing persisted records, uploaded notices,
 * live backend agent drafts (when connected), and .ics calendar export.
 */
export function CompanyDocumentsPanel({
  onExportIcs,
  className,
}: CompanyDocumentsPanelProps) {
  const { t } = useTranslation(['workspace', 'common']);
  const companies = useCompanyStore((s) => s.companies);
  const activeCompanyId = useCompanyStore((s) => s.activeCompanyId);
  const addDocument = useCompanyStore((s) => s.addDocument);
  const removeDocument = useCompanyStore((s) => s.removeDocument);
  const activeCompany = companies.find((c) => c.companyId === activeCompanyId);

  const foundingSession = useFoundingStore((s) => s.session);
  const foundingEmail = useFoundingStore((s) => s.email);
  const serverReachable = useBonkoStore((s) => s.serverReachable);

  const handleUploadFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    let summary = t('documents.uploadHint');
    if (file.type.startsWith('text/') || /\.(json|txt|csv)$/i.test(file.name)) {
      try {
        const excerpt = (await file.text()).slice(0, 140).trim();
        if (excerpt) {
          summary = excerpt;
        }
      } catch {
        // Keep metadata summary if text decoding fails.
      }
    }

    addDocument({
      title: file.name,
      category: 'bookkeeping',
      status: 'verified',
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      sizeBytes: file.size,
      summary,
      source: 'uploaded',
    });

    const bonko = useBonkoStore.getState();
    if (bonko.authStatus === 'authenticated') {
      void bonko.uploadPendingDocument(file).catch(() => {});
    }

    event.target.value = '';
  };

  const documents = activeCompany?.documents ?? [];
  const liveDocs = foundingSession?.documents ?? [];

  return (
    <section
      data-testid="company-documents-panel"
      aria-label={t('documents.sectionTitle')}
      className={cn('flex flex-col gap-3.5 text-text-primary', className)}
    >
      {serverReachable ? (
        <DocumentUploadCard
          requestedDocuments={foundingSession?.current?.requested_documents}
        />
      ) : null}
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-text-primary">
            {t('documents.sectionTitle')}
          </h3>
          <p className="mt-0.5 text-xs leading-relaxed text-text-secondary">
            {t('documents.sectionSubtitle')}
          </p>
        </div>

        <label
          htmlFor="company-document-upload"
          className="inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-canvas px-2.5 py-1.5 text-xs font-medium text-text-primary transition-colors duration-150 hover:border-border-control"
        >
          <Paperclip size={14} weight="regular" aria-hidden="true" />
          <span>{t('documents.uploadLabel')}</span>
          <input
            id="company-document-upload"
            data-testid="upload-document-input"
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.txt,.csv,.json"
            onChange={handleUploadFile}
            className="sr-only"
          />
        </label>
      </div>

      {liveDocs.length > 0 || foundingEmail ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-semibold text-accent-primary">
            {t('documents.liveDraftsTitle')}
          </p>

          {foundingEmail?.type === 'draft' ? (
            <article className="rounded-xl border border-accent-primary/35 bg-surface-canvas p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-text-primary">{foundingEmail.subject}</span>
                <Badge variant="accent">{t('documents.statuses.draft')}</Badge>
              </div>
              <p className="mt-1 font-mono text-[11px] text-text-secondary">{foundingEmail.to}</p>
              <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap leading-relaxed text-text-secondary">
                {foundingEmail.body}
              </p>
            </article>
          ) : null}

          {liveDocs.map((doc) => (
            <article
              key={doc.id}
              className="rounded-xl border border-border-subtle bg-surface-canvas p-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-text-primary">{doc.title}</span>
                <Badge variant="accent">{t('documents.statuses.draft')}</Badge>
              </div>
              <p className="mt-1.5 whitespace-pre-wrap leading-relaxed text-text-secondary">
                {doc.summary}
              </p>
            </article>
          ))}
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <p className="text-xs font-semibold text-text-secondary">
          {t('documents.companyFilesTitle', { count: documents.length })}
        </p>

        {documents.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border-subtle px-3 py-4 text-xs leading-relaxed text-text-secondary">
            {t('documents.emptyState')}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {documents.map((doc) => (
              <li
                key={doc.id}
                data-testid={`company-doc-${doc.id}`}
                className="flex flex-col gap-1.5 rounded-xl border border-border-subtle bg-surface-canvas p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2">
                    <FileText
                      size={15}
                      weight="regular"
                      className="mt-0.5 shrink-0 text-text-secondary"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-text-primary">
                        {doc.title}
                      </p>
                      <p className="font-mono text-[11px] text-text-secondary">
                        {t(`documents.sources.${doc.source}`)}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Badge variant={getDocumentStatusVariant(doc.status)}>
                      {t(`documents.statuses.${doc.status}`)}
                    </Badge>
                    {doc.source === 'uploaded' ? (
                      <button
                        type="button"
                        data-testid={`remove-doc-${doc.id}`}
                        aria-label={`${t('common:actions.close')}: ${doc.title}`}
                        onClick={() => removeDocument(doc.id)}
                        className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-md text-text-secondary hover:bg-status-blocked-bg hover:text-status-blocked-fg"
                      >
                        <Trash size={13} weight="regular" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </div>

                <p className="text-xs leading-relaxed text-text-secondary de-compound-wrap">
                  {doc.summary}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>

      {onExportIcs ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="documents-ics-export-btn"
          onClick={onExportIcs}
          className="justify-center border-border-subtle bg-surface-canvas"
        >
          <CalendarPlus size={14} weight="regular" aria-hidden="true" />
          <span>{t('caseProfile.exportCalendarIcs')}</span>
        </Button>
      ) : null}
    </section>
  );
}
