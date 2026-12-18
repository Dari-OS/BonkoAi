import { SpeakerHigh, SpeakerSlash } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription, AlertTitle, Button, cn } from '@/components/ui';
import { useAudioPlaybackState, useSessionActorRef } from '@/machines';

export interface AudioUnlockBannerProps {
  readonly onUnlock?: () => void;
  readonly className?: string;
}

export function AudioUnlockBanner({ onUnlock, className }: AudioUnlockBannerProps) {
  const { t } = useTranslation('workspace');
  const audioPlaybackState = useAudioPlaybackState();
  const sessionActor = useSessionActorRef();

  if (audioPlaybackState !== 'audioLocked' && audioPlaybackState !== 'unlocking') {
    return null;
  }

  const isUnlocking = audioPlaybackState === 'unlocking';

  const handleUnlock = () => {
    if (onUnlock) {
      onUnlock();
      return;
    }
    sessionActor.send({ type: 'UNLOCK_AUDIO' });
  };

  return (
    <Alert
      data-testid="audio-unlock-banner"
      variant="async"
      role="region"
      aria-label={t('banners.audioUnlockTitle')}
      className={cn(
        'flex-wrap items-center justify-between gap-3 rounded-none border-x-0 border-t-0 border-b px-4 py-2.5',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <SpeakerSlash
          size={20}
          weight="bold"
          className="mt-0.5 shrink-0"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <AlertTitle>{t('banners.audioUnlockTitle')}</AlertTitle>
          <AlertDescription className="text-status-async-wait-fg">
            {t('banners.audioUnlockBody')}
          </AlertDescription>
        </div>
      </div>

      <Button
        data-testid="audio-unlock-btn"
        variant="primary"
        size="sm"
        disabled={isUnlocking}
        onClick={handleUnlock}
        className="shrink-0"
      >
        <SpeakerHigh size={16} weight="bold" aria-hidden="true" />
        <span>{t('banners.audioUnlockAction')}</span>
      </Button>
    </Alert>
  );
}
