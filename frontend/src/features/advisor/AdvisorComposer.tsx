import * as React from 'react';
import {
  ArrowUp,
  CircleNotch,
  FileText,
  Microphone,
  Paperclip,
  Plus,
  Stop,
  Waveform,
  X,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/components/ui';
import { useBonkoStore } from '@/stores/bonkoStore';
import {
  imagePreviewFor,
  rememberImagePreview,
  sendAdvisorMessage,
  stopAdvisorRun,
  useAdvisorPhase,
  useRequestedDocuments,
} from './advisor-state';
import { useDictation } from './useDictation';

const ACCEPT =
  '.pdf,.csv,.txt,.md,.json,.png,.jpg,.jpeg,application/pdf,text/plain,text/csv,image/png,image/jpeg';
const MAX_TEXTAREA_PX = 220;

function RoundIconButton({
  label,
  onClick,
  disabled,
  active,
  children,
  testId,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly active?: boolean;
  readonly children: React.ReactNode;
  readonly testId?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'inline-flex h-9 w-9 items-center justify-center rounded-full text-text-secondary transition-colors duration-150 hover:bg-surface-rail hover:text-text-primary disabled:opacity-40',
        active && 'bg-accent-primary/10 text-accent-primary hover:bg-accent-primary/15 hover:text-accent-primary',
      )}
    >
      {children}
    </button>
  );
}

export interface AdvisorComposerProps {
  readonly voiceOpen?: boolean;
  readonly onToggleVoice?: () => void;
}

export function AdvisorComposer({ voiceOpen = false, onToggleVoice }: AdvisorComposerProps) {
  const { t, i18n } = useTranslation('workspace');
  const phase = useAdvisorPhase();
  const requestedDocuments = useRequestedDocuments();
  const pendingUploads = useBonkoStore((s) => s.pendingUploads);
  const uploading = useBonkoStore((s) => s.uploadingDocument);
  const uploadError = useBonkoStore((s) => s.uploadError);
  const uploadPendingDocument = useBonkoStore((s) => s.uploadPendingDocument);
  const removePendingDocument = useBonkoStore((s) => s.removePendingDocument);

  const [text, setText] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [dragActive, setDragActive] = React.useState(false);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const dictationBaseRef = React.useRef('');

  const dictation = useDictation(i18n.language, (spoken) => {
    const base = dictationBaseRef.current;
    setText(base ? `${base} ${spoken}` : spoken);
  });

  const disabled = phase === 'signin' || phase === 'offline';
  const working = phase === 'working' || phase === 'starting';
  const canSend =
    !disabled &&
    !working &&
    !sending &&
    !uploading &&
    (text.trim().length > 0 || pendingUploads.length > 0);

  const placeholder = working
    ? t('advisor.composer.placeholderBusy')
    : phase === 'approval'
      ? t('advisor.composer.placeholderChange')
      : pendingUploads.length > 0
        ? t('advisor.composer.placeholderFiles')
        : phase === 'done'
          ? t('advisor.composer.placeholderDone')
          : t('advisor.composer.placeholder');

  const resize = React.useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_PX)}px`;
  }, []);
  React.useEffect(resize, [text, resize]);

  // When the agent hands the turn back, put the cursor where the answer goes.
  React.useEffect(() => {
    if (phase === 'waiting' || phase === 'done') {
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [phase]);

  const submit = async () => {
    if (!canSend) return;
    if (dictation.listening) dictation.stop();
    setSending(true);
    setError(null);
    try {
      await sendAdvisorMessage(text);
      setText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const addFiles = async (files: FileList | readonly File[] | null) => {
    if (!files || disabled) return;
    for (const file of Array.from(files)) {
      const uploaded = await uploadPendingDocument(file);
      if (uploaded) rememberImagePreview(file, uploaded.id);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const toggleDictation = () => {
    if (dictation.listening) {
      dictation.stop();
      return;
    }
    dictationBaseRef.current = text.trim();
    dictation.start();
  };

  const shownError = error ?? uploadError;
  const showTray = requestedDocuments.length > 0 || pendingUploads.length > 0 || uploading;

  return (
    <div className="shrink-0 px-3 pb-3 sm:px-6 sm:pb-4">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragActive(false);
          void addFiles(event.dataTransfer.files);
        }}
        className={cn(
          'relative mx-auto w-full max-w-[48rem] rounded-[26px] border bg-surface-card shadow-[var(--shadow-composer)] transition-[border-color,box-shadow] duration-150',
          dragActive
            ? 'border-accent-primary ring-4 ring-accent-primary/15'
            : 'border-border-subtle focus-within:border-border-control/60',
          disabled && 'opacity-60',
        )}
      >
        {dragActive ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-[26px] bg-surface-card/90 text-sm font-medium text-accent-primary">
            {t('advisor.composer.dropHint')}
          </div>
        ) : null}

        {showTray ? (
          <div className="flex flex-wrap items-center gap-2 px-3 pt-3">
            {requestedDocuments.length > 0 && pendingUploads.length === 0 ? (
              <button
                type="button"
                data-testid="requested-documents-list"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-full bg-status-async-wait-bg px-3 py-1.5 text-xs font-medium text-status-async-wait-fg transition-opacity hover:opacity-90"
              >
                <Paperclip size={13} weight="bold" aria-hidden="true" />
                {t('advisor.composer.requested', { docs: requestedDocuments.join(', ') })}
              </button>
            ) : null}
            {pendingUploads.map((doc) => {
              const preview = doc.format === 'image' ? imagePreviewFor({ id: doc.id }) : null;
              const remove = (
                <button
                  type="button"
                  aria-label={t('advisor.composer.removeFile', { name: doc.name })}
                  onClick={() => void removePendingDocument(doc.id)}
                  className="absolute -right-1.5 -top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-text-primary text-surface-canvas shadow-sm"
                >
                  <X size={11} weight="bold" aria-hidden="true" />
                </button>
              );
              return preview ? (
                <span key={doc.id} data-testid={`uploaded-doc-${doc.id}`} className="relative">
                  <img
                    src={preview}
                    alt={doc.name}
                    className="h-16 w-16 rounded-xl border border-border-subtle object-cover"
                  />
                  {remove}
                </span>
              ) : (
                <span
                  key={doc.id}
                  data-testid={`uploaded-doc-${doc.id}`}
                  className="relative inline-flex h-16 max-w-56 items-center gap-2.5 rounded-xl border border-border-subtle bg-surface-rail px-3"
                >
                  <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-primary text-accent-cta-fg">
                    <FileText size={18} weight="bold" aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-text-primary">{doc.name}</span>
                    <span className="block text-xs uppercase text-text-secondary">{doc.format}</span>
                  </span>
                  {remove}
                </span>
              );
            })}
            {uploading ? (
              <span className="inline-flex h-16 items-center gap-1.5 px-2 text-xs text-text-secondary">
                <CircleNotch size={14} weight="bold" className="animate-spin" aria-hidden="true" />
                {t('advisor.composer.uploading')}
              </span>
            ) : null}
          </div>
        ) : null}

        <label htmlFor="advisor-composer-input" className="sr-only">
          {t('advisor.composer.label')}
        </label>
        <textarea
          id="advisor-composer-input"
          ref={textareaRef}
          data-testid="bonko-answer-input"
          rows={1}
          value={text}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(event) => setText(event.target.value)}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files);
            if (files.length > 0) {
              event.preventDefault();
              void addFiles(files);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
          className="block w-full resize-none bg-transparent px-5 pb-1.5 pt-4 text-[15px] leading-6 text-text-primary placeholder:text-text-secondary/70 focus:outline-none focus-visible:outline-none"
        />

        <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5">
          <div className="flex items-center gap-0.5">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPT}
              className="sr-only"
              tabIndex={-1}
              data-testid="document-upload-input"
              aria-label={t('advisor.composer.attach')}
              onChange={(event) => void addFiles(event.target.files)}
            />
            <RoundIconButton
              label={t('advisor.composer.attach')}
              testId="toggle-attach-doc-btn"
              disabled={disabled || uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              <Plus size={19} weight="bold" aria-hidden="true" />
            </RoundIconButton>
          </div>

          <div className="flex items-center gap-1">
            {dictation.supported ? (
              <RoundIconButton
                label={dictation.listening ? t('advisor.composer.dictateStop') : t('advisor.composer.dictate')}
                testId="advisor-dictate-btn"
                active={dictation.listening}
                disabled={disabled}
                onClick={toggleDictation}
              >
                <Microphone size={18} weight={dictation.listening ? 'fill' : 'regular'} aria-hidden="true" />
              </RoundIconButton>
            ) : null}
            {onToggleVoice ? (
              <RoundIconButton
                label={t('advisor.composer.voiceMode')}
                testId="advisor-voice-toggle"
                active={voiceOpen}
                disabled={disabled}
                onClick={onToggleVoice}
              >
                <Waveform size={18} weight="bold" aria-hidden="true" />
              </RoundIconButton>
            ) : null}

            {working ? (
              <button
                type="button"
                data-testid="bonko-cancel-run-btn"
                onClick={stopAdvisorRun}
                disabled={phase === 'starting'}
                aria-label={t('advisor.composer.stop')}
                title={t('advisor.composer.stop')}
                className="ml-1 inline-flex h-9 w-9 items-center justify-center rounded-full bg-text-primary text-surface-canvas transition-opacity duration-150 hover:opacity-85 disabled:opacity-30"
              >
                <Stop size={14} weight="fill" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="submit"
                data-testid="bonko-answer-submit"
                disabled={!canSend}
                aria-label={t('advisor.composer.send')}
                title={t('advisor.composer.send')}
                className="ml-1 inline-flex h-9 w-9 items-center justify-center rounded-full bg-text-primary text-surface-canvas transition-opacity duration-150 hover:opacity-85 disabled:bg-border-subtle disabled:text-text-secondary disabled:opacity-100"
              >
                {sending ? (
                  <CircleNotch size={17} weight="bold" className="animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowUp size={17} weight="bold" aria-hidden="true" />
                )}
              </button>
            )}
          </div>
        </div>
      </form>
      {shownError ? (
        <p role="alert" className="mx-auto mt-2 w-full max-w-[48rem] px-2 text-sm text-status-blocked-fg">
          {shownError}
        </p>
      ) : (
        <p className="mx-auto mt-2 w-full max-w-[48rem] px-2 text-center text-xs text-text-secondary/80">
          {t('advisor.composer.footer')}
        </p>
      )}
    </div>
  );
}
