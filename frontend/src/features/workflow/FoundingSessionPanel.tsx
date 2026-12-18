import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle,
  CircleNotch,
  Paperclip,
  Play,
  ShieldCheck,
  SignIn,
  StopCircle,
} from '@phosphor-icons/react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useTranslation } from 'react-i18next';
import { detectDocumentRequestFromQuestion } from '@/adapters/bonko';
import { Alert, AlertDescription, Badge, Button, Input, cn } from '@/components/ui';
import { useBonkoStore } from '@/stores/bonkoStore';
import { useFoundingStore, type FoundingCommand, type FoundingSession } from '@/stores/foundingStore';
import { DocumentUploadCard } from './DocumentUploadCard';

const REMARK_PLUGINS = [remarkGfm];

const MARKDOWN_COMPONENTS: Components = {
  p: ({ node: _node, className, ...props }) => (
    <p className={cn('mb-2 last:mb-0 leading-relaxed de-compound-wrap', className)} {...props} />
  ),
  ul: ({ node: _node, className, ...props }) => (
    <ul className={cn('mb-2 list-disc pl-5 space-y-1 last:mb-0', className)} {...props} />
  ),
  ol: ({ node: _node, className, ...props }) => (
    <ol className={cn('mb-2 list-decimal pl-5 space-y-1 last:mb-0', className)} {...props} />
  ),
  li: ({ node: _node, className, ...props }) => (
    <li className={cn('leading-relaxed de-compound-wrap', className)} {...props} />
  ),
  a: ({ node: _node, className, ...props }) => (
    <a
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        'font-medium text-accent-primary underline underline-offset-2 hover:text-accent-primary-hover',
        className,
      )}
      {...props}
    />
  ),
};

const COMPANY_FIELD_KEYS = [
  'name',
  'owner',
  'legal_form',
  'stage',
  'activity',
  'trade',
  'trade_kind',
  'industry',
  'founded_on',
  'address',
  'state',
  'insurance',
  'tax_number',
  'vat_id',
  'small_business',
  'register_number',
  'gisa_number',
  'employees',
] as const;

/** The graph whose sections match the translated founding phases. */
const FOUNDING_GRAPH_ID = 'gruendung_einzelunternehmen';
const FOUNDING_PHASE_KEYS = ['0', '1', '2', '3', '4'] as const;

type ReviewProps = {
  current: NonNullable<FoundingSession['current']>;
  review: NonNullable<FoundingSession['voice_review']>;
  sendCommand: NonNullable<ReturnType<typeof useFoundingStore.getState>['sendCommand']>;
};

function VoiceAnswerReview({ current, review, sendCommand }: ReviewProps) {
  const [value, setValue] = useState(review.value);
  const [seconds, setSeconds] = useState(5);
  const [phase, setPhase] = useState<'counting' | 'editing' | 'sending'>('counting');
  const [error, setError] = useState('');
  const sending = useRef(false);
  const valid = value.trim() && (!current.options?.length || current.options.some(o => o.id === value));

  const submit = useCallback(async (cancel: boolean) => {
    const store = useFoundingStore.getState();
    if (sending.current || store.session?.voice_review?.id !== review.id ||
        store.sendCommand !== sendCommand || !current.fact || (!cancel && !valid)) return;
    sending.current = true;
    setPhase('sending');
    setError('');
    try {
      await sendCommand(cancel
        ? { type: 'cancel_review', review_id: review.id }
        : { type: 'answer', fact: current.fact, value: value.trim(), review_id: review.id });
    } catch (err) {
      sending.current = false;
      setPhase('editing');
      setError(err instanceof Error ? err.message : 'Could not send your answer. Please retry.');
    }
  }, [current.fact, review.id, sendCommand, valid, value]);

  useEffect(() => {
    if (phase !== 'counting' || !valid) return;
    const countdown = window.setInterval(() => setSeconds(s => Math.max(0, s - 1)), 1000);
    const save = window.setTimeout(() => void submit(false), 5000);
    return () => {
      window.clearInterval(countdown);
      window.clearTimeout(save);
    };
  }, [phase, submit, valid]);

  const pause = () => setPhase('editing');
  const disabled = phase === 'sending';
  return (
    <form className="space-y-3" onSubmit={event => { event.preventDefault(); void submit(false); }}>
      <div className="flex items-center justify-between gap-2 text-sm">
        <strong>Voice answer</strong>
        <span role="status">{disabled ? 'Updating…' : phase === 'counting' && valid
          ? `Saving in ${seconds}s` : 'Review and save when ready'}</span>
      </div>
      {current.options?.length ? (
        <select className="w-full rounded border bg-surface-rail p-2" aria-label={current.title}
          value={value} disabled={disabled} onFocus={pause}
          onChange={event => { pause(); setValue(event.target.value); }}>
          {!valid && <option value={value} disabled>Choose an answer</option>}
          {current.options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      ) : (
        <Input aria-label={current.title} type={current.value_type === 'number' ? 'number' : 'text'}
          value={value} disabled={disabled} onFocus={pause}
          onChange={event => { pause(); setValue(event.target.value); }} />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={disabled || !valid}>Save now</Button>
        <Button type="button" variant="outline" disabled={disabled} onClick={() => void submit(true)}>Cancel</Button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function BonkoGuidedSessionPanel() {
  const { t } = useTranslation('workflow');
  const session = useFoundingStore((s) => s.session)!;
  const email = useFoundingStore((s) => s.email);
  const status = useFoundingStore((s) => s.status);
  const sendCommand = useFoundingStore((s) => s.sendCommand);

  const graphs = useBonkoStore((s) => s.graphs);
  const selectedGraphId = useBonkoStore((s) => s.selectedGraphId);
  const directWsConnected = useBonkoStore((s) => s.directWsConnected);
  const bonkoRunning = useBonkoStore((s) => s.running);
  const activeTool = useBonkoStore((s) => s.activeTool);
  const streamingText = useBonkoStore((s) => s.streamingText);
  const sessionError = useBonkoStore((s) => s.sessionError);
  const turns = useBonkoStore((s) => s.turns);
  const pendingUploads = useBonkoStore((s) => s.pendingUploads);
  const clearPendingUploads = useBonkoStore((s) => s.clearPendingUploads);
  const sendDirectMessage = useBonkoStore((s) => s.sendDirectMessage);
  const cancelDirectRun = useBonkoStore((s) => s.cancelDirectRun);
  const startDirectSession = useBonkoStore((s) => s.startDirectSession);
  const setAuthModalOpen = useBonkoStore((s) => s.setAuthModalOpen);
  const bonkoCompany = useBonkoStore((s) => s.company);

  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const answerInputRef = useRef<HTMLInputElement | null>(null);

  const current = session.current;
  const isRunning = Boolean(session.running || bonkoRunning);
  const currentGraphId = session.graph_id ?? selectedGraphId ?? 'auto';
  const activeGraphTitle =
    currentGraphId === 'auto'
      ? t('advisor.panel.autoGraphTitle')
      : graphs.find((g) => g.id === currentGraphId)?.title ?? t('advisor.panel.defaultGraphTitle');

  const requestedDocuments = current
    ? detectDocumentRequestFromQuestion(current.say, current.requested_documents)
    : [];
  const showUploadCard =
    requestedDocuments.length > 0 || pendingUploads.length > 0 || attachOpen;

  const companyData: Record<string, unknown> =
    (bonkoCompany as Record<string, unknown> | null) ?? session.company ?? session.facts;

  const handleCancel = () => {
    if (directWsConnected) {
      cancelDirectRun();
    } else if (sendCommand) {
      void sendCommand({ type: 'cancel' });
    }
  };

  const handleSwitchWorkflow = async (nextGraphId: string) => {
    if (isRunning || busy || nextGraphId === currentGraphId) return;
    setError(null);
    try {
      if (directWsConnected) {
        await startDirectSession(nextGraphId);
      } else if (sendCommand) {
        await sendCommand({ type: 'start_graph', graph: nextGraphId, speak: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not switch workflow.');
    }
  };

  const submitAdvisorMessage = async (rawText: string, approve = false) => {
    const trimmed = rawText.trim();
    const docIds = pendingUploads.map((d) => d.id);
    if (!trimmed && docIds.length === 0) return;
    const effectiveText = trimmed || 'Hier sind die angeforderten Unterlagen.';

    setBusy(true);
    setError(null);
    try {
      if (directWsConnected || !sendCommand) {
        await sendDirectMessage(effectiveText, docIds, approve ? { approve: true } : undefined);
      } else {
        await sendCommand({
          type: 'message',
          text: effectiveText,
          ...(docIds.length > 0 ? { documents: docIds } : {}),
          ...(approve ? { approve: true } : {}),
        });
        clearPendingUploads();
      }
      setAnswer('');
      setAttachOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('advisor.panel.sendFailed'));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await submitAdvisorMessage(answer, false);
  };

  const handleApprove = async () => {
    await submitAdvisorMessage(answer.trim() || t('advisor.panel.approveMessage'), true);
  };

  const visibleCompanyFacts = COMPANY_FIELD_KEYS.filter((key) => {
    const val = companyData?.[key];
    return val !== null && val !== undefined && val !== '';
  });

  return (
    <section
      className="h-full overflow-y-auto p-5 space-y-5"
      aria-label={t('advisor.panel.sessionLabel')}
      data-testid="bonko-guided-session"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold text-text-primary">{activeGraphTitle}</h2>
          <p className="text-sm text-text-secondary">
            {session.active_step_title || t('advisor.panel.defaultStepSubtitle')}
          </p>
        </div>
        {graphs.length > 0 ? (
          <select
            aria-label="Select workflow topic"
            data-testid="bonko-workflow-select"
            disabled={isRunning || busy}
            value={currentGraphId === 'auto' ? graphs[0]?.id : currentGraphId}
            onChange={(e) => void handleSwitchWorkflow(e.target.value)}
            className="max-w-64 rounded-lg border border-border-control bg-surface-card px-2.5 py-1.5 text-xs text-text-primary"
          >
            {graphs.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title}
              </option>
            ))}
          </select>
        ) : null}
      </header>

      {session.awaiting_auth ? (
        <Alert variant="accent" data-testid="bonko-awaiting-auth">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3 w-full">
            <span>{t('advisor.panel.signInPrompt')}</span>
            <Button size="sm" variant="primary" onClick={() => setAuthModalOpen(true)}>
              <SignIn size={15} weight="bold" aria-hidden="true" />
              {t('advisor.panel.signIn')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {email?.type === 'draft' ? (
        <article className="rounded-xl border border-border-subtle bg-surface-card p-4 space-y-2 break-words">
          <h3 className="font-semibold text-text-primary">{t('advisor.panel.emailDraftTitle')}</h3>
          <p className="text-sm text-text-secondary">{t('advisor.panel.emailTo', { to: email.to })}</p>
          <strong className="block text-sm">{email.subject}</strong>
          <p className="whitespace-pre-wrap text-sm">{email.body}</p>
          <p className="text-xs text-text-secondary">{t('advisor.panel.emailConfirmHint')}</p>
        </article>
      ) : null}
      {email?.type === 'sent' ? <p role="status">{t('advisor.panel.emailSent', { to: email.to })}</p> : null}

      {isRunning ? (
        <div
          role="status"
          data-testid="bonko-running-banner"
          className="rounded-xl border border-accent-primary/40 bg-surface-rail px-4 py-3 space-y-2"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <CircleNotch size={18} weight="bold" className="animate-spin text-accent-primary shrink-0" aria-hidden="true" />
              <span className="text-sm font-medium text-text-primary truncate">
                {session.active_tool ?? activeTool ?? status ?? t('advisor.panel.workingOnStep')}
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleCancel}
              data-testid="bonko-cancel-run-btn"
            >
              <StopCircle size={15} weight="bold" aria-hidden="true" />
              {t('advisor.panel.cancel')}
            </Button>
          </div>
          {streamingText ? (
            <div className="text-xs text-text-secondary border-t border-border-subtle pt-2">
              <Markdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
                {streamingText}
              </Markdown>
            </div>
          ) : null}
        </div>
      ) : status ? (
        <p role="status" className="rounded-lg border border-border-subtle bg-surface-rail/60 px-3 py-2 text-xs text-text-secondary">
          {status}
        </p>
      ) : null}

      {current && !session.awaiting_auth ? (
        <article
          key={current.node_id}
          data-testid="bonko-guided-step-card"
          className="rounded-xl border border-border-subtle bg-surface-card p-5 space-y-4 shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-text-primary">
              {session.active_step_title || current.title}
            </h3>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="toggle-attach-doc-btn"
              onClick={() => setAttachOpen((prev) => !prev)}
            >
              <Paperclip size={15} weight="bold" aria-hidden="true" />
              <span>{showUploadCard ? t('advisor.panel.hideUpload') : t('advisor.panel.attachDocument')}</span>
            </Button>
          </div>

          <div className="text-sm text-text-primary">
            <Markdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
              {current.say}
            </Markdown>
          </div>

          {showUploadCard ? (
            <DocumentUploadCard
              requestedDocuments={requestedDocuments}
              disabled={isRunning || busy}
            />
          ) : null}

          {current.confirm ? (
            <div
              data-testid="bonko-confirm-bar"
              className="rounded-xl border border-accent-primary/40 bg-surface-rail px-4 py-3 space-y-2.5"
            >
              <div className="flex items-start gap-2 text-xs text-text-primary">
                <ShieldCheck size={16} weight="duotone" className="text-accent-primary shrink-0 mt-0.5" aria-hidden="true" />
                <span>{t('advisor.panel.confirmHint')}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  disabled={isRunning || busy}
                  data-testid="bonko-approve-btn"
                  onClick={() => void handleApprove()}
                >
                  {t('advisor.panel.approve')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isRunning || busy}
                  data-testid="bonko-decline-btn"
                  onClick={() => answerInputRef.current?.focus()}
                >
                  {t('advisor.panel.decline')}
                </Button>
              </div>
            </div>
          ) : null}

          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-2 sm:flex-row">
            <Input
              ref={answerInputRef}
              aria-label={session.active_step_title || current.title}
              data-testid="bonko-answer-input"
              placeholder={
                current.confirm
                  ? t('advisor.panel.confirmPlaceholder')
                  : pendingUploads.length > 0
                    ? t('advisor.panel.notePlaceholder')
                    : t('advisor.panel.answerPlaceholder')
              }
              value={answer}
              disabled={isRunning || busy}
              onChange={(e) => setAnswer(e.target.value)}
            />
            <Button
              type="submit"
              variant="primary"
              data-testid="bonko-answer-submit"
              disabled={isRunning || busy || (!answer.trim() && pendingUploads.length === 0)}
              className="shrink-0"
            >
              {pendingUploads.length > 0
                ? t('advisor.panel.sendWithFiles', { count: pendingUploads.length })
                : t('advisor.panel.answer')}
            </Button>
          </form>
        </article>
      ) : null}

      {session.done ? (
        <article
          data-testid="bonko-result-card"
          className="rounded-xl border border-border-subtle bg-surface-card p-5 space-y-4 shadow-sm"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle size={20} weight="duotone" className="text-status-allowed-fg" aria-hidden="true" />
              <h3 className="text-base font-semibold text-text-primary">
                {session.documents[0]?.title ?? t('advisor.status.resultTitle')}
              </h3>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setAttachOpen((prev) => !prev)}
            >
              <Paperclip size={15} weight="bold" aria-hidden="true" />
              <span>{t('advisor.panel.attachDocument')}</span>
            </Button>
          </div>

          <div className="text-sm text-text-primary">
            <Markdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
              {session.documents[0]?.summary ?? session.last_answer ?? ''}
            </Markdown>
          </div>

          {showUploadCard ? (
            <DocumentUploadCard disabled={isRunning || busy} />
          ) : null}

          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-2 pt-2 border-t border-border-subtle sm:flex-row">
            <Input
              aria-label={t('advisor.panel.followUpLabel')}
              data-testid="bonko-followup-input"
              placeholder={t('advisor.panel.followUpPlaceholder')}
              value={answer}
              disabled={isRunning || busy}
              onChange={(e) => setAnswer(e.target.value)}
            />
            <Button
              type="submit"
              variant="primary"
              disabled={isRunning || busy || (!answer.trim() && pendingUploads.length === 0)}
              className="shrink-0"
            >
              {t('advisor.panel.sendFollowUp')}
            </Button>
          </form>
        </article>
      ) : null}

      {error || sessionError ? (
        <Alert variant="blocked" role="alert" data-testid="bonko-session-error">
          <AlertDescription>{error ?? sessionError}</AlertDescription>
        </Alert>
      ) : null}

      {visibleCompanyFacts.length > 0 ? (
        <section
          data-testid="bonko-company-facts"
          className="rounded-xl border border-border-subtle bg-surface-rail/60 p-4 space-y-2.5"
        >
          <h3 className="text-sm font-semibold text-text-primary">{t('advisor.panel.savedFacts')}</h3>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2 text-xs">
            {visibleCompanyFacts.map((key) => {
              const raw = companyData[key];
              const formatted =
                typeof raw === 'boolean'
                  ? raw
                    ? t('advisor.panel.yes')
                    : t('advisor.panel.no')
                  : String(raw);
              return (
                <div key={key} className="flex justify-between gap-2 border-b border-border-subtle/60 pb-1">
                  <dt className="text-text-secondary">{t(`advisor.fields.${key}`)}</dt>
                  <dd className="text-right font-medium text-text-primary">{formatted}</dd>
                </div>
              );
            })}
          </dl>
        </section>
      ) : null}

      {turns.length > 1 ? (
        <details className="rounded-xl border border-border-subtle bg-surface-rail/40 p-4">
          <summary className="cursor-pointer text-xs font-semibold text-text-secondary">
            {t('advisor.panel.previousTurns', { count: turns.length })}
          </summary>
          <div className="mt-3 space-y-3">
            {turns.map((turn) => (
              <div
                key={turn.id}
                className={cn(
                  'rounded-lg border p-3 text-xs space-y-1',
                  turn.role === 'user'
                    ? 'border-border-subtle bg-surface-card'
                    : 'border-border-subtle bg-surface-rail',
                )}
              >
                <div className="flex items-center justify-between gap-2 font-semibold text-text-secondary">
                  <span>
                    {turn.role === 'user'
                      ? t('advisor.panel.you')
                      : turn.stepTitle || t('advisor.status.advisor')}
                  </span>
                </div>
                {turn.documents && turn.documents.length > 0 ? (
                  <div className="flex flex-wrap gap-1 pb-1">
                    {turn.documents.map((name) => (
                      <Badge key={name} variant="neutral">
                        {name}
                      </Badge>
                    ))}
                  </div>
                ) : null}
                <div className="text-text-primary">
                  <Markdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
                    {turn.text}
                  </Markdown>
                </div>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </section>
  );
}

export function FoundingSessionPanel() {
  const { t } = useTranslation('workflow');
  const session = useFoundingStore((s) => s.session);
  const email = useFoundingStore((s) => s.email);
  const status = useFoundingStore((s) => s.status);
  const sendCommand = useFoundingStore((s) => s.sendCommand);

  const serverReachable = useBonkoStore((s) => s.serverReachable);
  const authStatus = useBonkoStore((s) => s.authStatus);
  const user = useBonkoStore((s) => s.user);
  const graphs = useBonkoStore((s) => s.graphs);
  const selectedGraphId = useBonkoStore((s) => s.selectedGraphId);
  const setSelectedGraphId = useBonkoStore((s) => s.setSelectedGraphId);
  const setAuthModalOpen = useBonkoStore((s) => s.setAuthModalOpen);
  const startDirectSession = useBonkoStore((s) => s.startDirectSession);
  const sessionError = useBonkoStore((s) => s.sessionError);

  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (session?.engine === 'bonko') {
    return <BonkoGuidedSessionPanel />;
  }

  const current = session?.current;
  async function send(command: FoundingCommand) {
    if (!sendCommand || busy) return;
    setBusy(true); setError(null);
    try { await sendCommand(command); setAnswer(''); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not send answer.'); }
    finally { setBusy(false); }
  }

  /** Option buttons stay for graph choices; free text is for chat (e.g. email send). */
  async function sendFreeText() {
    const trimmed = answer.trim();
    if (!trimmed || !sendCommand || busy) return;
    const options = current?.options ?? [];
    const matched = options.find(
      (option) =>
        option.id === trimmed || option.label.toLowerCase() === trimmed.toLowerCase(),
    );
    if (matched && current?.fact) {
      await send({ type: 'answer', fact: current.fact, value: matched.id });
      return;
    }
    await send({ type: 'message', text: trimmed });
  }

  const handleStartDirect = async () => {
    setBusy(true);
    setError(null);
    try {
      const topic =
        selectedGraphId && selectedGraphId !== 'auto'
          ? selectedGraphId
          : graphs[0]?.id ?? 'auto';
      await startDirectSession(topic);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('advisor.panel.startFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="h-full overflow-y-auto p-5 space-y-5" aria-label={t('advisor.panel.sessionLabel')}>
      <header><h2 className="text-xl font-semibold">{t('advisor.panel.sessionTitle')}</h2>
        <p className="text-sm text-text-secondary">{t('advisor.panel.sessionSubtitle')}</p></header>
      {status && <p role="status" className="rounded border p-3 text-sm">{status}</p>}
      {email?.type === 'draft' && <article className="rounded border p-4 space-y-3 break-words">
        <h3 className="font-semibold">{t('advisor.panel.emailDraftTitle')}</h3>
        <p>{t('advisor.panel.emailTo', { to: email.to })}</p><strong>{email.subject}</strong>
        <p className="whitespace-pre-wrap">{email.body}</p>
        <p className="text-sm text-text-secondary">{t('advisor.panel.emailConfirmHint')}</p>
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); void sendFreeText(); }}>
          <Input
            aria-label="Free message about this email draft"
            data-testid="founding-free-text-email"
            placeholder='e.g. “Send it” or “Change the subject…”'
            value={answer}
            disabled={!sendCommand || busy}
            onChange={(event) => setAnswer(event.target.value)}
          />
          <Button type="submit" disabled={!sendCommand || busy || !answer.trim()} className="shrink-0">
            Send message
          </Button>
        </form>
      </article>}
      {email?.type === 'sent' && <p role="status">{t('advisor.panel.emailSent', { to: email.to })}</p>}

      {!session && authStatus === 'authenticated' && (
        <article
          data-testid="bonko-start-card"
          className="rounded-xl border border-border-subtle bg-surface-card p-5 space-y-4"
        >
          <div>
            <h3 className="text-base font-semibold text-text-primary">
              {user
                ? t('advisor.panel.readyTitleUser', { username: user.username })
                : t('advisor.panel.readyTitle')}
            </h3>
            <p className="text-sm text-text-secondary mt-1">
              {t('advisor.panel.readyBody')}
            </p>
          </div>
          {graphs.length > 0 && (
            <div className="space-y-1.5">
              <label htmlFor="bonko-start-graph" className="block text-xs font-semibold text-text-primary">
                Topic
              </label>
              <select
                id="bonko-start-graph"
                data-testid="bonko-start-graph-select"
                value={selectedGraphId === 'auto' ? graphs[0]?.id : selectedGraphId}
                onChange={(e) => setSelectedGraphId(e.target.value)}
                disabled={busy}
                className="w-full rounded-lg border border-border-control bg-surface-card px-3 py-2 text-sm text-text-primary"
              >
                {graphs.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="primary"
              disabled={busy}
              data-testid="bonko-start-session-btn"
              onClick={() => void handleStartDirect()}
            >
              <Play size={16} weight="fill" aria-hidden="true" />
              {busy ? t('advisor.panel.starting') : t('advisor.panel.startAdvisor')}
            </Button>
          </div>
        </article>
      )}

      {!session && authStatus !== 'authenticated' && serverReachable && (
        <article
          data-testid="bonko-signin-card"
          className="rounded-xl border border-border-subtle bg-surface-card p-5 space-y-3"
        >
          <h3 className="text-base font-semibold text-text-primary">{t('advisor.panel.signInTitle')}</h3>
          <p className="text-sm text-text-secondary">{t('advisor.panel.signInBody')}</p>
          <Button
            type="button"
            variant="primary"
            data-testid="bonko-open-auth-btn"
            onClick={() => setAuthModalOpen(true)}
          >
            <SignIn size={16} weight="bold" aria-hidden="true" />
            {t('advisor.panel.signInButton')}
          </Button>
        </article>
      )}

      {!session && authStatus !== 'authenticated' && !serverReachable && (
        <div className="space-y-2">
          <p className="text-text-secondary">{t('advisor.panel.offlineHint')}</p>
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            className="text-xs font-medium text-accent-primary underline underline-offset-2"
          >
            {t('advisor.panel.offlineSignIn')}
          </button>
        </div>
      )}

      {current && !session.done && <article className="rounded-lg border p-4 space-y-3" key={current.node_id}>
        <h3 className="font-semibold">{current.title}</h3><p>{current.fact === 'activity' ? 'What will your business do? For example, “I design websites for local shops.”' : current.say}</p>
        {current.help && <p className="text-sm text-text-secondary">{current.help}</p>}
        {current.fact && (session.voice_review && sendCommand ? (
          <VoiceAnswerReview key={session.voice_review.id} current={current} review={session.voice_review} sendCommand={sendCommand} />
        ) : current.options?.length ? (
          <div className="space-y-3" data-testid="founding-options-with-free-text">
            <div className="flex flex-wrap gap-2">
              {current.options.map((option) => (
                <Button
                  key={option.id}
                  disabled={!sendCommand || busy}
                  onClick={() => void send({ type: 'answer', fact: current.fact!, value: option.id })}
                >
                  {option.label}
                </Button>
              ))}
            </div>
            <form
              className="flex flex-col gap-2 border-t border-border-subtle pt-3 sm:flex-row"
              onSubmit={(event) => { event.preventDefault(); void sendFreeText(); }}
            >
              <Input
                aria-label="Free message to Bonkoai"
                data-testid="founding-free-text"
                placeholder="Or type freely — e.g. ask a question or say “send the email”…"
                value={answer}
                disabled={!sendCommand || busy}
                onChange={(event) => setAnswer(event.target.value)}
              />
              <Button type="submit" disabled={!sendCommand || busy || !answer.trim()} className="shrink-0">
                Send message
              </Button>
            </form>
          </div>
        ) : (
          <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); if (answer.trim()) void send({ type: 'answer', fact: current.fact!, value: answer.trim() }); }}>
            <Input aria-label={current.title} type={current.value_type === 'number' ? 'number' : 'text'} value={answer} onChange={(event) => setAnswer(event.target.value)} disabled={!sendCommand || busy} />
            <Button type="submit" disabled={!sendCommand || busy || !answer.trim()}>Answer</Button>
          </form>
        ))}
      </article>}
      {(error || sessionError) && <p role="alert" className="text-red-600">{error ?? sessionError}</p>}
      {session?.done && !session.documents.length && <div className="space-y-2">
        <h3 className="font-semibold">Your founding path is complete.</h3>
        <p>Say “Yes, please” or use the button to prepare your founding checklist.</p>
        <Button disabled={!sendCommand || busy} onClick={() => void send({ type: 'documents' })}>Prepare checklist</Button>
      </div>}
      {session?.documents.map(doc => {
        const summary = doc.summary.replace(/ (\d+\) |Draft only\.)/g, '\n\n$1');
        return <article key={doc.id} className="rounded border p-4 space-y-3" aria-live="polite">
          <h3 className="font-semibold">{doc.title}</h3>
          <a className="inline-block text-sm underline" download="founding-checklist.txt"
            href={'data:text/plain;charset=utf-8,' + encodeURIComponent(doc.title + '\n\n' + summary)}>
            Download checklist
          </a>
          <p className="whitespace-pre-wrap break-words text-sm">{summary}</p>
        </article>;
      })}
      {session && Object.keys(session.facts).length > 0 && <section><h3 className="font-semibold mb-2">Collected facts</h3><dl className="space-y-2">{Object.entries(session.facts).map(([key, value]) => <div key={key} className="flex justify-between gap-4 text-sm"><dt>{key.replaceAll('_', ' ')}</dt><dd className="text-right">{typeof value === 'string' ? value : JSON.stringify(value)}</dd></div>)}</dl></section>}
    </section>
  );
}

export function FoundingPathRail() {
  const { t } = useTranslation('workflow');
  const session = useFoundingStore((s) => s.session);
  const sendCommand = useFoundingStore((s) => s.sendCommand);
  const [error, setError] = useState<string | null>(null);

  if (session?.engine === 'bonko') {
    return (
      <section className="p-4 space-y-4 overflow-y-auto h-full" aria-label={t('advisor.rail.phasesLabel')} data-testid="bonko-phase-rail">
        <div>
          <h2 className="font-semibold text-text-primary">{t('advisor.rail.phasesTitle')}</h2>
          <p className="text-xs text-text-secondary mt-0.5">{t('advisor.rail.phasesSubtitle')}</p>
        </div>
        <ol className="space-y-2.5">
          {session.nodes.map((node, index) => {
            const isCurrent = node.status === 'current';
            const isCompleted = node.status === 'answered';
            const phaseKey = FOUNDING_PHASE_KEYS[index];
            const title =
              session.graph_id === FOUNDING_GRAPH_ID && phaseKey && session.nodes.length === FOUNDING_PHASE_KEYS.length
                ? t(`phases.${phaseKey}.title`)
                : node.title;
            return (
              <li
                key={node.id}
                className={cn(
                  'rounded-xl border p-3 text-sm transition-colors',
                  isCurrent
                    ? 'border-accent-primary bg-surface-card'
                    : 'border-border-subtle bg-surface-canvas/70',
                  !isCurrent && !isCompleted && 'opacity-70',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-text-secondary">
                    {String(index).padStart(2, '0')}
                  </span>
                  <Badge variant={isCompleted ? 'allowed' : isCurrent ? 'accent' : 'neutral'}>
                    {isCompleted
                      ? t('advisor.rail.done')
                      : isCurrent
                        ? t('advisor.rail.inProgress')
                        : t('advisor.rail.upcoming')}
                  </Badge>
                </div>
                <span className="block font-semibold text-text-primary mt-1">{title}</span>
                {typeof node.value === 'string' && node.value ? (
                  <span className="block text-xs text-text-secondary mt-1">{node.value}</span>
                ) : null}
              </li>
            );
          })}
        </ol>
      </section>
    );
  }

  return <section className="p-4 space-y-4 overflow-y-auto h-full" aria-label={t('advisor.rail.pathTitle')}><h2 className="font-semibold">{t('advisor.rail.pathTitle')}</h2>
    {!session && <p className="text-sm text-text-secondary">{t('advisor.rail.pathEmpty')}</p>}
    <ol className="space-y-2">{session?.nodes.map((node) => <li key={node.id} className="rounded border p-3 text-sm"><button className="text-left w-full disabled:cursor-default" disabled={!sendCommand || node.status !== 'answered'} onClick={() => { setError(null);
        if (session.voice_review) useFoundingStore.setState({ session: { ...session, voice_review: undefined } });
        void sendCommand?.({ type: 'back', node_id: node.id }).catch((err) => setError(String(err))); }}><span className="block font-medium">{node.title}</span><span className="text-text-secondary">{node.status}{node.value != null ? ` · ${String(node.value)}` : ''}</span>{node.status === 'answered' && <span className="block text-xs mt-1">Return to this step</span>}</button></li>)}</ol>
    {!!session?.dormant.length && <section className="opacity-50"><h3 className="text-sm font-semibold mb-2">Dormant branches</h3>{session.dormant.map((node) => <div key={node.id} className="border rounded p-2 text-sm mb-2">{node.title}</div>)}</section>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
