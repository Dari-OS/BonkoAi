import { ArrowsClockwise, SignOut, WifiSlash } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, cn } from '@/components/ui';

export interface ReconnectBannerProps {
  readonly open: boolean;
  readonly attempt: number;
  readonly maxAttempts?: number;
  readonly isAttemptInFlight?: boolean;
  readonly onRetryNow: () => void;
  readonly onEndSession: () => void;
  readonly className?: string;
}

export function ReconnectBanner({
  open,
  attempt,
  maxAttempts,
  isAttemptInFlight = false,
  onRetryNow,
  onEndSession,
  className,
}: ReconnectBannerProps) {
  const { t } = useTranslation(['modals', 'common']);

  if (!open) {
    return null;
  }

  const safeAttempt = Math.max(1, attempt);

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="reconnect-banner"
      className={cn(
        'flex flex-col gap-3 rounded-[10px] border border-status-async-wait-fg/40 bg-status-async-wait-bg px-4 py-3 text-status-async-wait-fg sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <WifiSlash size={20} weight="bold" className="mt-0.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold leading-snug de-compound-wrap">
              {t('modals:reconnect.title')}
            </p>
            <Badge
              variant="async"
              className="font-mono tabular-nums"
              data-testid="reconnect-attempt-badge"
            >
              {maxAttempts !== undefined
                ? `${safeAttempt}/${maxAttempts}`
                : t('common:connection.reconnectAttempt', { attempt: safeAttempt })}
            </Badge>
          </div>
          <p className="text-sm leading-relaxed de-compound-wrap">
            {t('modals:reconnect.description', { attempt: safeAttempt })}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="primary"
          onClick={onRetryNow}
          disabled={isAttemptInFlight}
          data-testid="reconnect-retry-btn"
        >
          <ArrowsClockwise size={15} weight="bold" aria-hidden="true" />
          {t('modals:reconnect.retryNow')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={onEndSession}
          data-testid="reconnect-end-btn"
        >
          <SignOut size={15} weight="bold" aria-hidden="true" />
          {t('modals:reconnect.endSession')}
        </Button>
      </div>
    </div>
  );
}
