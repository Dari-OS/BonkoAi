import * as React from 'react';
import {
  ArrowClockwise,
  Check,
  CheckCircle,
  Copy,
  EnvelopeSimple,
  FileText,
  ShieldCheck,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui';
import { useBonkoStore, type BonkoConversationTurn } from '@/stores/bonkoStore';
import { useFoundingStore } from '@/stores/foundingStore';
import {
  imagePreviewFor,
  sendAdvisorMessage,
  useAdvisorPhase,
  type AdvisorPhase,
} from './advisor-state';
import { AdvisorAvatar, AdvisorMarkdown } from './AdvisorMarkdown';
import { useActivityLabel } from './useActivityLabel';
import { AdvisorTrace } from './AdvisorTrace';

export const ADVISOR_RESULT_ANCHOR = 'advisor-result';

function focusComposer(): void {
  document.querySelector<HTMLTextAreaElement>('[data-testid="bonko-answer-input"]')?.focus();
}

function CopyButton({ text }: { readonly text: string }) {
  const { t } = useTranslation('workspace');
  const [copied, setCopied] = React.useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be blocked (insecure origin, permissions); nothing to do.
    }
  };
  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={copied ? t('advisor.message.copied') : t('advisor.message.copy')}
      title={copied ? t('advisor.message.copied') : t('advisor.message.copy')}
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-secondary transition-colors duration-150 hover:bg-surface-rail hover:text-text-primary"
    >
      {copied ? <Check size={15} weight="bold" aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
    </button>
  );
}

function AssistantMessage({
  turn,
  isResult,
  showActions,
}: {
  readonly turn: BonkoConversationTurn;
  readonly isResult: boolean;
  readonly showActions: boolean;
}) {
  const { t } = useTranslation('workspace');
  return (
    <div
      id={isResult ? ADVISOR_RESULT_ANCHOR : undefined}
      data-testid="advisor-assistant-message"
      className="advisor-enter group flex gap-4"
    >
      <AdvisorAvatar className="mt-0.5" />
      <div className="min-w-0 flex-1">
        {isResult ? (
          <p
            data-testid="bonko-result-card"
            className="mb-2 inline-flex items-center gap-1.5 rounded-md bg-status-allowed-bg px-2 py-0.5 text-xs font-medium text-status-allowed-fg"
          >
            <CheckCircle size={13} weight="bold" aria-hidden="true" />
            {t('advisor.panel.checklist')}
          </p>
        ) : null}
        {turn.trace && turn.trace.length > 0 ? (
          <AdvisorTrace events={turn.trace} durationMs={turn.durationMs} />
        ) : null}
        <div className="text-[15px] leading-7 text-text-primary">
          <AdvisorMarkdown>{turn.text}</AdvisorMarkdown>
        </div>
        {showActions ? (
          <div className="mt-1 flex h-7 items-center transition-opacity duration-150 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
            <CopyButton text={turn.text} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function UserMessage({ turn }: { readonly turn: BonkoConversationTurn }) {
  const files = turn.documents ?? [];
  return (
    <div className="advisor-enter flex flex-col items-end gap-1.5" data-testid="advisor-user-message">
      {files.length > 0 ? (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
          {files.map((name) => {
            const preview = imagePreviewFor({ name });
            return preview ? (
              <img
                key={name}
                src={preview}
                alt={name}
                className="h-24 w-24 rounded-xl border border-border-subtle object-cover"
              />
            ) : (
              <span
                key={name}
                className="inline-flex max-w-60 items-center gap-2 rounded-xl border border-border-subtle bg-surface-card px-3 py-2 text-sm text-text-primary"
              >
                <FileText size={18} weight="duotone" className="shrink-0 text-accent-primary" aria-hidden="true" />
                <span className="truncate">{name}</span>
              </span>
            );
          })}
        </div>
      ) : null}
      <div className="max-w-[85%] rounded-3xl bg-surface-rail px-4 py-2.5 text-[15px] leading-7 text-text-primary">
        <p className="whitespace-pre-wrap de-compound-wrap">{turn.text}</p>
      </div>
    </div>
  );
}

function TypingDots() {
  return (
    <span className="inline-flex items-center gap-1" aria-hidden="true">
      <span className="advisor-dot h-1.5 w-1.5 rounded-full bg-text-secondary" />
      <span className="advisor-dot h-1.5 w-1.5 rounded-full bg-text-secondary [animation-delay:150ms]" />
      <span className="advisor-dot h-1.5 w-1.5 rounded-full bg-text-secondary [animation-delay:300ms]" />
    </span>
  );
}

/** What the agent is doing right now: its live thinking process, then the reply as it streams. */
function LiveActivity({ phase }: { readonly phase: AdvisorPhase }) {
  const { t } = useTranslation('workspace');
  const streamingText = useBonkoStore((s) => s.streamingText);
  const trace = useBonkoStore((s) => s.trace);
  const label = useActivityLabel();

  return (
    <div className="advisor-enter flex gap-4">
      <AdvisorAvatar className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div role="status" data-testid="bonko-running-banner">
          <AdvisorTrace
            events={trace}
            live
            liveLabel={phase === 'starting' ? t('advisor.activity.starting') : label}
          />
        </div>
        {streamingText ? (
          <div className="text-[15px] leading-7 text-text-primary">
            <AdvisorMarkdown>{streamingText}</AdvisorMarkdown>
          </div>
        ) : (
          <TypingDots />
        )}
      </div>
    </div>
  );
}

function ApprovalCard() {
  const { t } = useTranslation('workspace');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const approve = async () => {
    setBusy(true);
    setError(null);
    try {
      await sendAdvisorMessage(t('advisor.approval.message'), { approve: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="bonko-confirm-bar"
      className="advisor-enter ml-11 rounded-2xl border border-border-subtle bg-surface-card p-4 shadow-[var(--shadow-elevated)]"
    >
      <div className="flex items-start gap-3">
        <ShieldCheck size={20} weight="duotone" className="mt-0.5 shrink-0 text-accent-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-text-primary">{t('advisor.approval.title')}</p>
          <p className="mt-0.5 text-sm text-text-secondary">{t('advisor.approval.body')}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={busy}
              data-testid="bonko-approve-btn"
              onClick={() => void approve()}
              className="rounded-full px-4"
            >
              {t('advisor.approval.approve')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              data-testid="bonko-decline-btn"
              onClick={focusComposer}
              className="rounded-full border-border-subtle px-4"
            >
              {t('advisor.approval.change')}
            </Button>
          </div>
          {error ? (
            <p role="alert" className="mt-2 text-sm text-status-blocked-fg">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function EmailCard() {
  const { t } = useTranslation('workspace');
  const email = useFoundingStore((s) => s.email);
  if (!email) return null;
  if (email.type === 'sent') {
    return (
      <p role="status" className="ml-11 flex items-center gap-2 text-sm text-status-allowed-fg">
        <CheckCircle size={16} weight="bold" aria-hidden="true" />
        {t('advisor.emailDraft.sent', { to: email.to })}
      </p>
    );
  }
  return (
    <article className="advisor-enter ml-11 rounded-2xl border border-border-subtle bg-surface-card p-4">
      <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-text-secondary">
        <EnvelopeSimple size={14} weight="bold" aria-hidden="true" />
        {t('advisor.emailDraft.title')}
      </p>
      <p className="mt-2 text-sm text-text-secondary">{t('advisor.emailDraft.to', { to: email.to })}</p>
      <p className="mt-1 font-semibold text-text-primary">{email.subject}</p>
      <p className="mt-2 whitespace-pre-wrap text-sm text-text-primary">{email.body}</p>
      <p className="mt-3 text-xs text-text-secondary">{t('advisor.emailDraft.hint')}</p>
    </article>
  );
}

function StartingHero() {
  const { t } = useTranslation('workspace');
  return (
    <div className="advisor-enter flex flex-1 flex-col items-center justify-center py-16 text-center">
      <AdvisorAvatar className="h-12 w-12 rounded-2xl text-lg" />
      <h1 className="mt-5 text-2xl font-semibold tracking-tight text-text-primary">{t('advisor.hero.title')}</h1>
      <p className="mt-2 text-[15px] text-text-secondary">{t('advisor.hero.body')}</p>
      <div
        role="status"
        data-testid="bonko-running-banner"
        className="mt-5 flex items-center gap-2.5 text-sm text-text-secondary"
      >
        <TypingDots />
        <span>{t('advisor.activity.starting')}</span>
      </div>
    </div>
  );
}

export interface AdvisorConversationProps {
  readonly startError: string | null;
  readonly onRestart: () => void;
  /** Shows these turns read-only (an archived chat) instead of the live conversation. */
  readonly archivedTurns?: readonly BonkoConversationTurn[];
}

export function AdvisorConversation({ startError, onRestart, archivedTurns }: AdvisorConversationProps) {
  const { t } = useTranslation('workspace');
  const livePhase = useAdvisorPhase();
  const liveTurns = useBonkoStore((s) => s.turns);
  const streamingText = useBonkoStore((s) => s.streamingText);
  const sessionError = useBonkoStore((s) => s.sessionError);

  const archived = archivedTurns !== undefined;
  const turns = archivedTurns ?? liveTurns;
  const phase: AdvisorPhase = archived ? 'done' : livePhase;

  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = React.useRef(true);

  const lastAssistantIndex = React.useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i].role === 'assistant') return i;
    }
    return -1;
  }, [turns]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  React.useEffect(() => {
    if (turns.length > 0 && turns[turns.length - 1].role === 'user') {
      stickToBottomRef.current = true;
    }
  }, [turns]);

  React.useEffect(() => {
    stickToBottomRef.current = true;
  }, [archivedTurns]);

  React.useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turns, streamingText, phase, sessionError, startError]);

  const error = archived ? null : (startError ?? sessionError);
  const working = !archived && (phase === 'working' || phase === 'starting');
  const showHero = working && turns.length === 0 && !streamingText && !error;

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      data-testid="bonko-guided-session"
    >
      <div
        role="log"
        aria-live="polite"
        aria-label={t('advisor.conversationAria')}
        className="mx-auto flex w-full max-w-[48rem] flex-1 flex-col gap-7 px-4 pb-8 pt-8 sm:px-6"
      >
        {showHero ? <StartingHero /> : null}

        {turns.map((turn, index) =>
          turn.role === 'user' ? (
            <UserMessage key={turn.id} turn={turn} />
          ) : (
            <AssistantMessage
              key={turn.id}
              turn={turn}
              isResult={phase === 'done' && index === lastAssistantIndex}
              showActions={!(working && index === lastAssistantIndex)}
            />
          ),
        )}

        {working && !showHero && !error ? <LiveActivity phase={phase} /> : null}
        {!archived && phase === 'approval' ? <ApprovalCard /> : null}
        {!archived ? <EmailCard /> : null}

        {error ? (
          <div
            role="alert"
            data-testid="bonko-session-error"
            className="ml-11 rounded-2xl border border-status-blocked-fg/30 bg-status-blocked-bg p-4"
          >
            <p className="text-sm font-semibold text-status-blocked-fg">{t('advisor.error.title')}</p>
            <p className="mt-1 text-sm text-text-primary">{error}</p>
            <Button type="button" size="sm" variant="outline" className="mt-3 rounded-full" onClick={onRestart}>
              <ArrowClockwise size={15} weight="bold" aria-hidden="true" />
              {t('advisor.error.restart')}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
