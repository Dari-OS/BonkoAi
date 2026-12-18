import * as React from 'react';
import {
  FileArrowUp,
  FileImage,
  FilePdf,
  FileText,
  UploadSimple,
  X,
} from '@phosphor-icons/react';
import { Alert, AlertDescription, Badge, Button, cn } from '@/components/ui';
import type { UploadedDocument, UploadedDocumentFormat } from '@/adapters/bonko';
import { useBonkoStore } from '@/stores/bonkoStore';

export interface DocumentUploadCardProps {
  readonly requestedDocuments?: readonly string[];
  readonly uploads?: readonly UploadedDocument[];
  readonly uploading?: boolean;
  readonly error?: string | null;
  readonly disabled?: boolean;
  readonly onUploadFile?: (file: File) => Promise<UploadedDocument | null>;
  readonly onRemoveUpload?: (id: string) => Promise<void>;
  readonly className?: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function FormatIcon({ format }: { readonly format: UploadedDocumentFormat }) {
  switch (format) {
    case 'pdf':
      return <FilePdf size={16} weight="duotone" className="text-accent-primary shrink-0" aria-hidden="true" />;
    case 'image':
      return <FileImage size={16} weight="duotone" className="text-accent-primary shrink-0" aria-hidden="true" />;
    case 'text':
      return <FileText size={16} weight="duotone" className="text-accent-primary shrink-0" aria-hidden="true" />;
  }
}

export function DocumentUploadCard({
  requestedDocuments = [],
  uploads: uploadsProp,
  uploading: uploadingProp,
  error: errorProp,
  disabled = false,
  onUploadFile: onUploadFileProp,
  onRemoveUpload: onRemoveUploadProp,
  className,
}: DocumentUploadCardProps) {
  const storeUploads = useBonkoStore((s) => s.pendingUploads);
  const storeUploading = useBonkoStore((s) => s.uploadingDocument);
  const storeError = useBonkoStore((s) => s.uploadError);
  const storeUpload = useBonkoStore((s) => s.uploadPendingDocument);
  const storeRemove = useBonkoStore((s) => s.removePendingDocument);

  const uploads = uploadsProp ?? storeUploads;
  const uploading = uploadingProp ?? storeUploading;
  const error = errorProp !== undefined ? errorProp : storeError;
  const uploadFile = onUploadFileProp ?? storeUpload;
  const removeUpload = onRemoveUploadProp ?? storeRemove;

  const inputRef = React.useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = React.useState(false);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || disabled) return;
    for (const file of Array.from(files)) {
      await uploadFile(file);
    }
    if (inputRef.current) {
      inputRef.current.value = '';
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setDragActive(false);
    if (!disabled) {
      void handleFiles(event.dataTransfer.files);
    }
  };

  return (
    <section
      data-testid="document-upload-card"
      aria-label="Document upload"
      onDragOver={(event) => {
        event.preventDefault();
        if (!disabled) setDragActive(true);
      }}
      onDragLeave={(event) => {
        event.preventDefault();
        setDragActive(false);
      }}
      onDrop={handleDrop}
      className={cn(
        'rounded-xl border p-3.5 transition-colors duration-150 space-y-3',
        dragActive
          ? 'border-accent-primary bg-surface-rail ring-1 ring-accent-primary/25'
          : 'border-border-subtle bg-surface-rail/70',
        className,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5 min-w-0">
          <FileArrowUp
            size={20}
            weight="duotone"
            className="text-accent-primary shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-text-primary">
              {requestedDocuments.length > 0
                ? 'Requested documents'
                : 'Attach documents'}
            </p>
            <p className="text-xs text-text-secondary">
              PDF (with text), UTF-8 CSV/TXT/Markdown, PNG or JPEG — attached directly to your next turn.
            </p>
          </div>
        </div>

        <input
          ref={inputRef}
          type="file"
          multiple
          disabled={disabled || uploading}
          data-testid="document-upload-input"
          aria-label="Choose document to upload"
          accept=".pdf,.csv,.txt,.md,.json,.png,.jpg,.jpeg,application/pdf,text/plain,text/csv,image/png,image/jpeg"
          className="sr-only"
          onChange={(event) => void handleFiles(event.target.files)}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || uploading}
          data-testid="document-upload-trigger"
          onClick={() => inputRef.current?.click()}
        >
          <UploadSimple size={15} weight="bold" aria-hidden="true" />
          <span>{uploading ? 'Uploading…' : 'Choose file'}</span>
        </Button>
      </div>

      {requestedDocuments.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" data-testid="requested-documents-list">
          {requestedDocuments.map((docLabel) => (
            <Badge key={docLabel} variant="accent">
              {docLabel}
            </Badge>
          ))}
        </div>
      ) : null}

      {uploads.length > 0 ? (
        <ul className="space-y-1.5" data-testid="uploaded-documents-list">
          {uploads.map((doc) => (
            <li
              key={doc.id}
              data-testid={`uploaded-doc-${doc.id}`}
              className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-card px-2.5 py-1.5 text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                <FormatIcon format={doc.format} />
                <span className="font-medium text-text-primary truncate">{doc.name}</span>
                <Badge variant="neutral" className="uppercase text-[10px]">
                  {doc.format}
                </Badge>
                <span className="text-text-secondary font-mono tabular-nums shrink-0">
                  {formatBytes(doc.bytes)}
                </span>
              </div>
              <button
                type="button"
                aria-label={`Remove ${doc.name}`}
                data-testid={`remove-doc-${doc.id}`}
                disabled={disabled}
                onClick={() => void removeUpload(doc.id)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-surface-rail hover:text-text-primary disabled:opacity-50"
              >
                <X size={14} weight="bold" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-text-secondary">
          Drop files here or choose a file above to upload before sending.
        </p>
      )}

      {error ? (
        <Alert variant="blocked" role="alert" data-testid="document-upload-error">
          <AlertDescription className="text-xs">{error}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}
