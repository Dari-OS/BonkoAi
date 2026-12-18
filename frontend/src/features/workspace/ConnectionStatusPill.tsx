import {
  ArrowsClockwise,
  CheckCircle,
  Microphone,
  Plug,
  SpinnerGap,
  WarningOctagon,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Badge, type BadgeVariant, cn } from '@/components/ui';
import {
  useConnectionContext,
  useConnectionStatus,
  type ConnectionTopLevelState,
} from '@/machines';

export interface ConnectionStatusPillProps {
  readonly className?: string;
}

interface StatusPresentation {
  readonly variant: BadgeVariant;
  readonly label: string;
  readonly icon: React.ReactNode;
}

export function ConnectionStatusPill({ className }: ConnectionStatusPillProps) {
  const { t } = useTranslation('common');
  const status = useConnectionStatus();
  const { reconnectAttempt, sdkReconnecting, lastError } = useConnectionContext();

  const presentation = resolveStatusPresentation(status, {
    reconnectAttempt,
    sdkReconnecting,
    isSessionExpired: lastError?.code === 'SESSION_EXPIRED',
    t,
  });

  return (
    <Badge
      data-testid="connection-status-pill"
      data-connection-state={status}
      variant={presentation.variant}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={cn('whitespace-nowrap rounded-full px-2.5 py-1 font-medium leading-none', className)}
    >
      {presentation.icon}
      <span>{presentation.label}</span>
    </Badge>
  );
}

function resolveStatusPresentation(
  status: ConnectionTopLevelState,
  opts: {
    readonly reconnectAttempt: number;
    readonly sdkReconnecting: boolean;
    readonly isSessionExpired: boolean;
    readonly t: ReturnType<typeof useTranslation<'common'>>['t'];
  },
): StatusPresentation {
  const { reconnectAttempt, sdkReconnecting, isSessionExpired, t } = opts;

  if (status === 'connected') {
    if (sdkReconnecting) {
      return {
        variant: 'async',
        label: t('connection.reconnecting'),
        icon: (
          <ArrowsClockwise
            size={14}
            weight="bold"
            className="shrink-0 motion-safe:animate-spin"
            aria-hidden="true"
          />
        ),
      };
    }
    return {
      variant: 'allowed',
      label: t('connection.connected'),
      icon: <CheckCircle size={14} weight="fill" className="shrink-0" aria-hidden="true" />,
    };
  }

  switch (status) {
    case 'requestingPermissions':
      return {
        variant: 'async',
        label: t('connection.requestingPermissions'),
        icon: <Microphone size={14} weight="bold" className="shrink-0" aria-hidden="true" />,
      };

    case 'fetchingToken':
      return {
        variant: 'async',
        label: t('connection.fetchingToken'),
        icon: (
          <SpinnerGap
            size={14}
            weight="bold"
            className="shrink-0 motion-safe:animate-spin"
            aria-hidden="true"
          />
        ),
      };

    case 'connecting':
      return {
        variant: 'async',
        label: t('connection.connecting'),
        icon: (
          <SpinnerGap
            size={14}
            weight="bold"
            className="shrink-0 motion-safe:animate-spin"
            aria-hidden="true"
          />
        ),
      };

    case 'reconnecting': {
      const baseLabel = t('connection.reconnecting');
      const label =
        reconnectAttempt > 0
          ? `${baseLabel} (${t('connection.reconnectAttempt', { attempt: reconnectAttempt })})`
          : baseLabel;
      return {
        variant: 'async',
        label,
        icon: (
          <ArrowsClockwise
            size={14}
            weight="bold"
            className="shrink-0 motion-safe:animate-spin"
            aria-hidden="true"
          />
        ),
      };
    }

    case 'error':
      return {
        variant: 'blocked',
        label: isSessionExpired ? t('connection.sessionExpired') : t('connection.error'),
        icon: <WarningOctagon size={14} weight="fill" className="shrink-0" aria-hidden="true" />,
      };

    case 'disconnected':
    default:
      return {
        variant: 'neutral',
        label: t('connection.disconnected'),
        icon: <Plug size={14} weight="regular" className="shrink-0" aria-hidden="true" />,
      };
  }
}
