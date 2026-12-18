import { ArrowRight, Buildings, ChatText, Microphone, SlidersHorizontal } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useUiStore } from '@/stores/uiStore';
import { Badge, Button, cn } from '@/components/ui';

export interface FirstRunEmptyStateProps {
  readonly onStartVoiceSession?: () => void;
  readonly onFocusComposer?: () => void;
  readonly onSendStarterPrompt?: (promptText: string) => void;
  readonly onOpenCaseProfile?: () => void;
  readonly onOpenImportCompany?: () => void;
  readonly className?: string;
}

export function FirstRunEmptyState({
  onStartVoiceSession,
  onFocusComposer,
  onSendStarterPrompt,
  onOpenCaseProfile,
  onOpenImportCompany,
  className,
}: FirstRunEmptyStateProps) {
  const { t } = useTranslation(['workspace', 'workflow']);

  const handleOpenProfile = () => {
    if (onOpenCaseProfile) {
      onOpenCaseProfile();
      return;
    }
    useUiStore.getState().setCaseProfileOpen(true);
  };

  const handleFocusComposer = () => {
    if (onFocusComposer) {
      onFocusComposer();
      return;
    }
    if (typeof document !== 'undefined') {
      const input = document.querySelector<HTMLTextAreaElement>(
        '[data-testid="text-composer-input"]',
      );
      input?.focus();
    }
  };

  const handleStarterPrompt = (promptText: string) => {
    if (onSendStarterPrompt) {
      onSendStarterPrompt(promptText);
      return;
    }
    useUiStore.getState().setComposerDraft(promptText);
    handleFocusComposer();
  };

  const starterTopics = [
    {
      id: 'id-austria',
      label: t('workflow:steps.id_austria_setup.title'),
      prompt: `${t('workflow:steps.id_austria_setup.title')}: ${t('workflow:steps.id_austria_setup.summary')}`,
    },
    {
      id: 'classification',
      label: t('workflow:steps.activity_classification.title'),
      prompt: `${t('workflow:steps.activity_classification.title')}: ${t('workflow:steps.activity_classification.summary')}`,
    },
    {
      id: 'svs',
      label: t('workflow:steps.svs_registration.title'),
      prompt: `${t('workflow:steps.svs_registration.title')}: ${t('workflow:steps.svs_registration.summary')}`,
    },
  ] as const;

  return (
    <section
      data-testid="first-run-empty"
      className={cn('mx-auto flex w-full max-w-[60ch] flex-col gap-6 py-6 sm:py-10', className)}
    >
      <div className="space-y-2">
        <h2 className="text-xl font-semibold leading-snug tracking-tight text-text-primary sm:text-2xl de-compound-wrap">
          {t('workspace:transcript.emptyTitle')}
        </h2>
        <p className="max-w-[58ch] text-sm leading-relaxed text-text-secondary sm:text-[15px] de-compound-wrap">
          {t('workspace:transcript.emptyDescription')}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="primary"
          size="sm"
          data-testid="empty-start-voice-btn"
          onClick={() => onStartVoiceSession?.()}
          className="min-h-11 rounded-lg px-3 sm:min-h-9"
        >
          <Microphone size={15} weight="bold" aria-hidden="true" />
          <span>{t('workspace:transcript.emptyActionSpeak')}</span>
        </Button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="empty-type-activity-btn"
          onClick={handleFocusComposer}
          className="min-h-11 rounded-lg border-border-subtle bg-surface-canvas px-3 sm:min-h-9"
        >
          <ChatText size={15} weight="regular" aria-hidden="true" />
          <span>{t('workspace:transcript.emptyActionType')}</span>
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="empty-open-profile-btn"
          onClick={handleOpenProfile}
          className="min-h-11 rounded-lg px-2.5 text-text-secondary hover:text-text-primary sm:min-h-9"
        >
          <SlidersHorizontal size={15} weight="regular" aria-hidden="true" />
          <span>{t('workspace:transcript.emptyActionProfile')}</span>
        </Button>

        {onOpenImportCompany ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="empty-open-import-btn"
            onClick={onOpenImportCompany}
            className="min-h-11 rounded-lg px-2.5 text-text-secondary hover:text-text-primary sm:min-h-9"
          >
            <Buildings size={15} weight="regular" aria-hidden="true" />
            <span>{t('workspace:companies.importCompany')}</span>
          </Button>
        ) : null}
      </div>

      <div className="border-t border-border-subtle pt-5">
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-text-secondary">
          <Badge variant="neutral" className="font-mono tabular-nums">
            {t('workflow:phases.0.index')}
          </Badge>
          <span className="font-medium text-text-primary">{t('workflow:phases.0.title')}</span>
          <span className="de-compound-wrap">{t('workflow:phases.0.summary')}</span>
        </div>

        <div className="flex flex-wrap gap-2">
          {starterTopics.map((topic) => (
            <Button
              key={topic.id}
              type="button"
              variant="outline"
              size="sm"
              data-testid={`starter-prompt-${topic.id}`}
              onClick={() => handleStarterPrompt(topic.prompt)}
              className="h-auto whitespace-normal rounded-full border-border-subtle bg-surface-canvas px-3.5 py-1.5 text-left text-xs font-medium text-text-primary hover:border-border-control hover:bg-surface-rail"
            >
              <ArrowRight size={13} weight="regular" className="shrink-0 text-text-secondary" aria-hidden="true" />
              <span className="de-compound-wrap">{topic.label}</span>
            </Button>
          ))}
        </div>
      </div>
    </section>
  );
}
