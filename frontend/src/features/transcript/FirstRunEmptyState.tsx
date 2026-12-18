import { ChatText, Microphone, SlidersHorizontal, Sparkle } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { useUiStore } from '@/stores/uiStore';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, cn } from '@/components/ui';

export interface FirstRunEmptyStateProps {
  readonly onStartVoiceSession?: () => void;
  readonly onFocusComposer?: () => void;
  readonly onSendStarterPrompt?: (promptText: string) => void;
  readonly onOpenCaseProfile?: () => void;
  readonly className?: string;
}

export function FirstRunEmptyState({
  onStartVoiceSession,
  onFocusComposer,
  onSendStarterPrompt,
  onOpenCaseProfile,
  className,
}: FirstRunEmptyStateProps) {
  const { t } = useTranslation(['workspace', 'workflow']);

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

  const handleOpenProfile = () => {
    if (onOpenCaseProfile) {
      onOpenCaseProfile();
      return;
    }
    useUiStore.getState().setCaseProfileOpen(true);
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
    <Card
      data-testid="first-run-empty"
      className={cn('mx-auto w-full max-w-[68ch] border-border-subtle bg-surface-card', className)}
    >
      <CardHeader className="gap-2">
        <CardTitle className="text-lg font-semibold leading-snug text-text-primary de-compound-wrap">
          {t('workspace:transcript.emptyTitle')}
        </CardTitle>
        <CardDescription className="max-w-[65ch] text-sm leading-relaxed text-text-secondary de-compound-wrap">
          {t('workspace:transcript.emptyDescription')}
        </CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="primary"
            size="md"
            data-testid="empty-start-voice-btn"
            onClick={() => onStartVoiceSession?.()}
          >
            <Microphone size={16} weight="bold" aria-hidden="true" />
            <span>{t('workspace:transcript.emptyActionSpeak')}</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="md"
            data-testid="empty-type-activity-btn"
            onClick={handleFocusComposer}
          >
            <ChatText size={16} weight="regular" aria-hidden="true" />
            <span>{t('workspace:transcript.emptyActionType')}</span>
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="md"
            data-testid="empty-open-profile-btn"
            onClick={handleOpenProfile}
          >
            <SlidersHorizontal size={16} weight="regular" aria-hidden="true" />
            <span>{t('workspace:transcript.emptyActionProfile')}</span>
          </Button>
        </div>

        <div className="border-t border-border-subtle pt-3">
          <div className="mb-2 flex items-center gap-2 text-xs text-text-secondary">
            <Badge variant="accent" className="font-mono">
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
                className="h-auto whitespace-normal py-1.5 text-left"
              >
                <Sparkle size={14} weight="regular" className="shrink-0 text-accent-primary" aria-hidden="true" />
                <span className="de-compound-wrap">{topic.label}</span>
              </Button>
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
